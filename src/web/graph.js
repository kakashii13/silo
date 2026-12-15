// Silo · Mapa / grafo de conocimiento. ES module sin dependencias.
// Canvas 2D escalado por devicePixelRatio + simulación de fuerzas liviana que se detiene sola
// cuando converge (0% CPU en reposo). Todo el DOM se construye por nodos (sin innerHTML).

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') el[k] = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const truncate = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const KIND_LABELS = { task: '📌 Tarea', reminder: '⏰ Recordatorio', idea: '💡 Idea', note: '📝 Nota', doc: '📄 Doc' };
const SCOPE_LABELS = { work: '💼 Trabajo', personal: '🏠 Personal' };
const EDGE_GROUPS = [
  ['manual', 'Manuales', ['manual']],
  ['semantic', 'Semánticos', ['semantic']],
  ['entity', 'Tags/Personas', ['tag', 'person']],
  ['project', 'Proyecto', ['project']],
];

// Preferencias que sobreviven a cambiar de vista (no a recargar).
const prefs = {
  projectId: '',
  includeDone: false,
  groups: { manual: true, semantic: true, entity: true, project: true },
};

// ---------------------------------------------------------------------------
// Montaje
// ---------------------------------------------------------------------------

/**
 * Monta el mapa dentro de `root`.
 * @param {HTMLElement} root
 * @param {{ load: (params: object) => Promise<any>, openItem: (id: string) => void, onError?: (err: Error) => void, scope?: string }} opts
 * @returns {{ destroy: () => void }}
 */
export function mountGraph(root, opts) {
  let destroyed = false;
  let loadToken = 0;
  let graph = { nodes: [], edges: [], projects: [] };
  const sim = createSimulation();
  const cleanups = [];

  // ---------------- DOM
  const projectSel = h('select', { class: 'graph-select', 'aria-label': 'Proyecto' });
  const searchInput = h('input', { type: 'search', class: 'graph-search', placeholder: 'Resaltar…', 'aria-label': 'Buscar en el mapa', autocomplete: 'off' });
  const doneBtn = h('button', { type: 'button', class: 'pill', 'aria-pressed': String(prefs.includeDone), text: 'Hechos' });
  const groupBtns = EDGE_GROUPS.map(([key, label]) =>
    h('button', { type: 'button', class: `pill graph-pill graph-pill-${key}`, 'aria-pressed': String(prefs.groups[key]), text: label }),
  );
  const canvas = h('canvas', { class: 'graph-canvas', role: 'img', 'aria-label': 'Mapa de ítems y sus conexiones' });
  const status = h('div', { class: 'graph-status muted small', 'aria-live': 'polite' });
  const bar = h('div', { class: 'graph-bar', hidden: true });
  const zoomIn = h('button', { type: 'button', class: 'icon-btn', title: 'Acercar', 'aria-label': 'Acercar', text: '+' });
  const zoomOut = h('button', { type: 'button', class: 'icon-btn', title: 'Alejar', 'aria-label': 'Alejar', text: '−' });
  const fitBtn = h('button', { type: 'button', class: 'btn btn-sm', title: 'Centrar', text: 'Centrar' });
  const empty = h('div', { class: 'graph-empty', hidden: true });
  const stage = h(
    'div',
    { class: 'graph-stage' },
    canvas,
    h('div', { class: 'graph-zoom' }, zoomIn, zoomOut, fitBtn),
    h(
      'div',
      { class: 'graph-legend', 'aria-label': 'Leyenda' },
      h('span', {}, h('i', { class: 'dot dot-work' }), 'Trabajo'),
      h('span', {}, h('i', { class: 'dot dot-personal' }), 'Personal'),
      h('span', {}, h('i', { class: 'line line-manual' }), 'Manual'),
      h('span', {}, h('i', { class: 'line line-semantic' }), 'Semántico'),
      h('span', {}, h('i', { class: 'line line-entity' }), 'Tag/Persona'),
    ),
    bar,
    empty,
  );
  const wrap = h(
    'div',
    { class: 'graph-wrap' },
    h('div', { class: 'graph-toolbar' }, projectSel, h('div', { class: 'graph-pills' }, groupBtns, doneBtn), searchInput),
    stage,
    status,
  );
  root.append(wrap);

  // ---------------- Estado de vista
  const view = { k: 1, tx: 0, ty: 0, w: 0, h: 0, dpr: 1 };
  let colors = readColors();
  let hoverId = null;
  let selectedId = null;
  let focusId = null;
  let query = '';
  let userMoved = false;
  let drawQueued = false;
  let raf = 0;
  const pointers = new Map();
  let dragging = null; // { node, last } | { pan: true, last }
  let downAt = null;
  let moved = 0;
  let pinch = null;

  const ctx = canvas.getContext('2d');

  // ---------------- Datos derivados
  let nodeById = new Map();
  let visibleEdges = [];
  let visibleIds = new Set();
  let neighbors = new Map();

  function edgeVisible(e) {
    for (const [key, , kinds] of EDGE_GROUPS) if (kinds.includes(e.kind)) return prefs.groups[key];
    return true;
  }

  function recompute() {
    const shownEdges = graph.edges.filter(edgeVisible);
    neighbors = new Map(graph.nodes.map((n) => [n.id, new Set()]));
    for (const e of shownEdges) {
      neighbors.get(e.source)?.add(e.target);
      neighbors.get(e.target)?.add(e.source);
    }
    if (focusId && nodeById.has(focusId)) {
      visibleIds = new Set([focusId, ...(neighbors.get(focusId) ?? [])]);
    } else {
      focusId = null;
      visibleIds = new Set(graph.nodes.map((n) => n.id));
    }
    visibleEdges = shownEdges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target));
    sim.setGraph(sim.nodes.filter((n) => visibleIds.has(n.id)), visibleEdges);
  }

  // ---------------- Carga
  async function load() {
    const token = ++loadToken;
    status.textContent = 'Cargando mapa…';
    try {
      const data = await opts.load({
        scope: opts.scope || '',
        projectId: prefs.projectId,
        includeDone: prefs.includeDone ? 'true' : '',
        limit: 150,
      });
      if (destroyed || token !== loadToken) return;
      graph = data;
      paintProjects();
      setGraph();
    } catch (err) {
      if (destroyed || token !== loadToken) return;
      status.textContent = '';
      opts.onError?.(err);
      showEmpty('⚠️', err.message || 'No se pudo cargar el mapa');
    }
  }

  function paintProjects() {
    while (projectSel.firstChild) projectSel.firstChild.remove();
    projectSel.append(h('option', { value: '', text: 'Todos los proyectos' }));
    for (const p of graph.projects ?? []) {
      projectSel.append(h('option', { value: p.id, text: `${p.scope === 'work' ? '💼' : '🏠'} ${p.name}`, selected: p.id === prefs.projectId }));
    }
    if (prefs.projectId && !(graph.projects ?? []).some((p) => p.id === prefs.projectId)) prefs.projectId = '';
    projectSel.value = prefs.projectId;
  }

  function showEmpty(emoji, text) {
    while (empty.firstChild) empty.firstChild.remove();
    empty.append(h('span', { class: 'big', text: emoji }), h('span', { text }));
    empty.hidden = false;
    canvas.hidden = true;
    bar.hidden = true;
  }

  function setGraph() {
    const prev = new Map(sim.nodes.map((n) => [n.id, n]));
    nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    if (selectedId && !nodeById.has(selectedId)) selectedId = null;
    if (focusId && !nodeById.has(focusId)) focusId = null;
    sim.nodes = graph.nodes.map((n, i) => {
      const old = prev.get(n.id);
      const angle = i * 2.399963; // ángulo áureo: distribución estable y determinista
      const rad = 18 * Math.sqrt(i + 1);
      return {
        id: n.id,
        data: n,
        x: old?.x ?? Math.cos(angle) * rad,
        y: old?.y ?? Math.sin(angle) * rad,
        vx: 0,
        vy: 0,
        r: clamp(5 + Math.sqrt(n.degree) * 2.2, 5, 16),
        fixed: false,
      };
    });
    const linked = graph.edges.length;
    status.textContent = `${graph.nodes.length} ítems · ${linked} conexiones`;
    if (graph.nodes.length < 2) {
      showEmpty('🕸️', graph.nodes.length ? 'Sólo hay un ítem con estos filtros. Capturá más cosas para ver conexiones.' : 'No hay ítems para mostrar con estos filtros.');
      return;
    }
    empty.hidden = true;
    canvas.hidden = false;
    recompute();
    resize();
    sim.ticks = 0;
    sim.reheat(1);
    sim.warmup(prev.size ? 40 : 160);
    if (!userMoved) fit();
    paintBar();
    start();
  }

  // ---------------- Loop
  function start() {
    if (raf || destroyed) return;
    raf = requestAnimationFrame(frame);
  }

  function frame() {
    raf = 0;
    if (destroyed) return;
    const moving = sim.step();
    if (moving && !userMoved && sim.ticks < 260 && sim.ticks % 20 === 0) fit();
    draw();
    if (moving || dragging) raf = requestAnimationFrame(frame);
  }

  function requestDraw() {
    if (raf || drawQueued || destroyed) return;
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      if (!destroyed && !raf) draw();
    });
  }

  // ---------------- Dibujo
  function toScreen(n) {
    return [n.x * view.k + view.tx, n.y * view.k + view.ty];
  }

  function matches(n) {
    if (!query) return false;
    const d = n.data;
    return (
      d.title.toLowerCase().includes(query) ||
      d.tags.some((t) => t.toLowerCase().includes(query)) ||
      d.people.some((p) => p.toLowerCase().includes(query))
    );
  }

  function draw() {
    if (canvas.hidden) return;
    const { w, h: hh, dpr, k } = view;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hh);

    const active = selectedId ?? hoverId;
    const hi = active ? new Set([active, ...(neighbors.get(active) ?? [])]) : null;
    const anyMatch = query ? sim.nodes.some(matches) : false;

    // Aristas
    ctx.lineCap = 'round';
    for (const e of visibleEdges) {
      const a = sim.byId.get(e.source);
      const b = sim.byId.get(e.target);
      if (!a || !b) continue;
      const lit = hi ? (e.source === active || e.target === active) : true;
      const st = edgeStyle(e.kind);
      ctx.globalAlpha = hi ? (lit ? 0.95 : 0.06) : anyMatch ? 0.18 : st.alpha;
      ctx.strokeStyle = st.color;
      ctx.lineWidth = Math.max(0.6, st.width * (lit && hi ? 1.5 : 1) * Math.sqrt(k));
      ctx.setLineDash(st.dash ? st.dash.map((d) => d * Math.sqrt(k)) : []);
      const [ax, ay] = toScreen(a);
      const [bx, by] = toScreen(b);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      if (e.kind === 'manual' && e.relation && e.relation !== 'related') drawArrow(ax, ay, bx, by, b.r * k, st.color);
      if (hi && lit && e.label && k > 0.55) {
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.9;
        drawPillLabel(truncate(e.label, 28), (ax + bx) / 2, (ay + by) / 2, 10.5, colors.text2);
      }
    }
    ctx.setLineDash([]);

    // Nodos
    const labelAll = k >= 1.15;
    for (const n of sim.nodes) {
      if (!visibleIds.has(n.id)) continue;
      const [x, y] = toScreen(n);
      const r = n.r * Math.max(0.6, Math.sqrt(k));
      if (x < -40 || y < -40 || x > w + 40 || y > hh + 40) continue;
      const d = n.data;
      const isMatch = anyMatch && matches(n);
      const dim = hi ? !hi.has(n.id) : anyMatch && !isMatch;
      ctx.globalAlpha = dim ? 0.15 : d.status === 'done' ? 0.5 : 1;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = d.scope === 'work' ? colors.work : colors.personal;
      ctx.fill();
      ctx.lineWidth = n.id === active ? 3 : 1.5;
      ctx.strokeStyle = n.id === active ? colors.text : d.priority === 'high' ? colors.danger : colors.bg;
      ctx.stroke();
      if (isMatch || n.id === focusId) {
        ctx.beginPath();
        ctx.arc(x, y, r + 4, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = isMatch ? colors.warn : colors.accent;
        ctx.stroke();
      }
      const showLabel = !dim && (labelAll || (hi && hi.has(n.id)) || isMatch || (k >= 0.8 && d.degree >= 4));
      if (showLabel) {
        ctx.globalAlpha = dim ? 0.2 : 1;
        drawText(truncate(d.title, n.id === active ? 60 : 30), x, y + r + 12, n.id === active ? 12.5 : 11.5, n.id === active);
      }
    }
    ctx.globalAlpha = 1;
  }

  function edgeStyle(kind) {
    switch (kind) {
      case 'manual':
        return { color: colors.warn, width: 2.2, alpha: 0.9 };
      case 'semantic':
        return { color: colors.accent, width: 1.4, alpha: 0.65 };
      case 'person':
      case 'tag':
        return { color: colors.text3, width: 1, alpha: 0.45, dash: [3, 4] };
      default:
        return { color: colors.border, width: 1, alpha: 0.7, dash: [1, 4] };
    }
  }

  function drawArrow(ax, ay, bx, by, offset, color) {
    const ang = Math.atan2(by - ay, bx - ax);
    const tipX = bx - Math.cos(ang) * (offset + 3);
    const tipY = by - Math.sin(ang) * (offset + 3);
    const s = 7;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - Math.cos(ang - 0.45) * s, tipY - Math.sin(ang - 0.45) * s);
    ctx.lineTo(tipX - Math.cos(ang + 0.45) * s, tipY - Math.sin(ang + 0.45) * s);
    ctx.closePath();
    ctx.fill();
  }

  function drawText(text, x, y, size, bold) {
    ctx.font = `${bold ? 650 : 520} ${size}px ${colors.font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = colors.bg;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = colors.text;
    ctx.fillText(text, x, y);
  }

  function drawPillLabel(text, x, y, size, color) {
    ctx.font = `560 ${size}px ${colors.font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = colors.bgElev;
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    roundRect(x - tw / 2 - 6, y - size / 2 - 4, tw + 12, size + 8, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fillText(text, x, y + 0.5);
  }

  function roundRect(x, y, w, hh, r) {
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + hh, r);
    ctx.arcTo(x + w, y + hh, x, y + hh, r);
    ctx.arcTo(x, y + hh, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ---------------- Tamaño, zoom y encuadre
  function resize() {
    const rect = stage.getBoundingClientRect();
    const w = Math.max(200, Math.round(rect.width));
    const hh = Math.max(240, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (w === view.w && hh === view.h && dpr === view.dpr) return;
    const firstSize = view.w === 0;
    // Mantener el centro de la vista al redimensionar.
    if (!firstSize) {
      view.tx += (w - view.w) / 2;
      view.ty += (hh - view.h) / 2;
    } else {
      view.tx = w / 2;
      view.ty = hh / 2;
    }
    Object.assign(view, { w, h: hh, dpr });
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(hh * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${hh}px`;
    requestDraw();
  }

  function fit() {
    const nodes = sim.nodes.filter((n) => visibleIds.has(n.id));
    if (!nodes.length || !view.w) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x - n.r);
      minY = Math.min(minY, n.y - n.r);
      maxX = Math.max(maxX, n.x + n.r);
      maxY = Math.max(maxY, n.y + n.r);
    }
    const pad = 48;
    const k = clamp(Math.min((view.w - pad * 2) / Math.max(1, maxX - minX), (view.h - pad * 2) / Math.max(1, maxY - minY)), 0.25, 2.2);
    view.k = k;
    view.tx = view.w / 2 - ((minX + maxX) / 2) * k;
    view.ty = view.h / 2 - ((minY + maxY) / 2) * k;
    requestDraw();
  }

  function zoomAt(factor, sx = view.w / 2, sy = view.h / 2) {
    const k = clamp(view.k * factor, 0.15, 5);
    const f = k / view.k;
    view.tx = sx - (sx - view.tx) * f;
    view.ty = sy - (sy - view.ty) * f;
    view.k = k;
    userMoved = true;
    requestDraw();
  }

  // ---------------- Hit-test e interacción
  function localPoint(e) {
    const rect = canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  function nodeAt(sx, sy) {
    const wx = (sx - view.tx) / view.k;
    const wy = (sy - view.ty) / view.k;
    let best = null;
    let bestD = Infinity;
    const slop = 6 / view.k;
    for (const n of sim.nodes) {
      if (!visibleIds.has(n.id)) continue;
      const d = Math.hypot(n.x - wx, n.y - wy);
      const radius = (n.r * Math.max(0.6, Math.sqrt(view.k))) / view.k;
      if (d <= radius + slop && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  function onPointerDown(e) {
    canvas.setPointerCapture?.(e.pointerId);
    const p = localPoint(e);
    pointers.set(e.pointerId, p);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.hypot(a[0] - b[0], a[1] - b[1]), k: view.k };
      if (dragging?.node) dragging.node.fixed = false;
      dragging = null;
      return;
    }
    downAt = p;
    moved = 0;
    const n = nodeAt(p[0], p[1]);
    dragging = n ? { node: n, last: p } : { pan: true, last: p };
    if (n) n.fixed = true;
    canvas.classList.add('grabbing');
  }

  function onPointerMove(e) {
    const p = localPoint(e);
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const target = clamp(pinch.k * (dist / Math.max(1, pinch.dist)), 0.15, 5);
      zoomAt(target / view.k, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      return;
    }
    if (!dragging) {
      if (e.pointerType === 'mouse') {
        const n = nodeAt(p[0], p[1]);
        const id = n?.id ?? null;
        canvas.style.cursor = n ? 'pointer' : 'grab';
        if (id !== hoverId) {
          hoverId = id;
          requestDraw();
        }
      }
      return;
    }
    const dx = p[0] - dragging.last[0];
    const dy = p[1] - dragging.last[1];
    dragging.last = p;
    moved += Math.abs(dx) + Math.abs(dy);
    if (dragging.node) {
      if (moved < 3) return;
      dragging.node.x = (p[0] - view.tx) / view.k;
      dragging.node.y = (p[1] - view.ty) / view.k;
      dragging.node.vx = 0;
      dragging.node.vy = 0;
      sim.reheat(0.25);
      start();
    } else {
      view.tx += dx;
      view.ty += dy;
      userMoved = true;
      requestDraw();
    }
  }

  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    if (pinch) {
      if (pointers.size < 2) pinch = null;
      dragging = null;
      canvas.classList.remove('grabbing');
      return;
    }
    const d = dragging;
    dragging = null;
    canvas.classList.remove('grabbing');
    if (!d) return;
    if (d.node) {
      d.node.fixed = false;
      if (moved < 6) select(d.node.id);
      else {
        userMoved = true;
        sim.reheat(0.15);
        start();
      }
    } else if (moved < 6 && downAt) {
      select(null);
    }
  }

  function onWheel(e) {
    e.preventDefault();
    const [sx, sy] = localPoint(e);
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomAt(Math.exp(-delta * 0.0015), sx, sy);
  }

  function onLeave() {
    if (hoverId) {
      hoverId = null;
      requestDraw();
    }
  }

  function select(id) {
    selectedId = id;
    paintBar();
    requestDraw();
  }

  // ---------------- Barra flotante del nodo seleccionado
  function paintBar() {
    while (bar.firstChild) bar.firstChild.remove();
    const n = selectedId ? nodeById.get(selectedId) : null;
    if (!n) {
      bar.hidden = true;
      return;
    }
    const project = n.project_id ? (graph.projects ?? []).find((p) => p.id === n.project_id) : null;
    const conn = neighbors.get(n.id)?.size ?? 0;
    const focused = focusId === n.id;
    bar.append(
      h(
        'div',
        { class: 'graph-bar-main' },
        h('strong', { class: 'graph-bar-title', text: n.title }),
        h(
          'div',
          { class: 'graph-bar-badges' },
          h('span', { class: 'graph-badge', text: KIND_LABELS[n.kind] ?? n.kind }),
          h('span', { class: `graph-badge scope-${n.scope}`, text: SCOPE_LABELS[n.scope] ?? n.scope }),
          project ? h('span', { class: 'graph-badge', text: `🗂 ${project.name}` }) : null,
          n.status === 'done' ? h('span', { class: 'graph-badge', text: '✅ Hecho' }) : null,
          h('span', { class: 'graph-badge muted', text: `${conn} ${conn === 1 ? 'conexión' : 'conexiones'}` }),
        ),
      ),
      h(
        'div',
        { class: 'graph-bar-actions' },
        h('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Abrir detalle', onclick: () => opts.openItem(n.id) }),
        h('button', {
          type: 'button',
          class: 'btn btn-sm',
          'aria-pressed': String(focused),
          text: focused ? 'Ver todo' : 'Enfocar',
          onclick: () => {
            focusId = focused ? null : n.id;
            recompute();
            sim.reheat(0.6);
            userMoved = false;
            fit();
            paintBar();
            start();
          },
        }),
        h('button', { type: 'button', class: 'icon-btn', title: 'Cerrar', 'aria-label': 'Cerrar', text: '✕', onclick: () => select(null) }),
      ),
    );
    bar.hidden = false;
  }

  // ---------------- Toolbar
  projectSel.addEventListener('change', () => {
    prefs.projectId = projectSel.value;
    focusId = null;
    selectedId = null;
    userMoved = false;
    load();
  });
  doneBtn.addEventListener('click', () => {
    prefs.includeDone = !prefs.includeDone;
    doneBtn.setAttribute('aria-pressed', String(prefs.includeDone));
    load();
  });
  EDGE_GROUPS.forEach(([key], i) => {
    groupBtns[i].addEventListener('click', () => {
      prefs.groups[key] = !prefs.groups[key];
      groupBtns[i].setAttribute('aria-pressed', String(prefs.groups[key]));
      recompute();
      paintBar();
      sim.reheat(0.5);
      start();
    });
  });
  searchInput.addEventListener('input', () => {
    query = searchInput.value.trim().toLowerCase();
    requestDraw();
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const hit = sim.nodes.find((n) => visibleIds.has(n.id) && matches(n));
    if (hit) {
      select(hit.id);
      view.tx = view.w / 2 - hit.x * view.k;
      view.ty = view.h / 2 - hit.y * view.k;
      userMoved = true;
      requestDraw();
    }
  });
  zoomIn.addEventListener('click', () => zoomAt(1.3));
  zoomOut.addEventListener('click', () => zoomAt(1 / 1.3));
  fitBtn.addEventListener('click', () => {
    userMoved = false;
    fit();
  });

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('pointerleave', onLeave);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  // ---------------- Observadores (tamaño y tema)
  const ro = new ResizeObserver(() => resize());
  ro.observe(stage);
  cleanups.push(() => ro.disconnect());

  const refreshColors = () => {
    colors = readColors();
    requestDraw();
  };
  const mo = new MutationObserver(refreshColors);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  cleanups.push(() => mo.disconnect());
  const mq = matchMedia('(prefers-color-scheme: light)');
  mq.addEventListener('change', refreshColors);
  cleanups.push(() => mq.removeEventListener('change', refreshColors));

  load();

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      loadToken++;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      for (const fn of cleanups) fn();
      canvas.removeEventListener('wheel', onWheel);
      wrap.remove();
    },
  };
}

// ---------------------------------------------------------------------------
// Colores desde los tokens CSS (siguen al tema claro/oscuro)
// ---------------------------------------------------------------------------

function readColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
  return {
    bg: v('--bg', '#0f1115'),
    bgElev: v('--bg-elev', '#161920'),
    border: v('--border-strong', '#353b48'),
    text: v('--text', '#e6e8ee'),
    text2: v('--text-2', '#a3a9b7'),
    text3: v('--text-3', '#6f7685'),
    accent: v('--accent', '#8b9cff'),
    warn: v('--warn', '#f5c451'),
    danger: v('--danger', '#ff6b6b'),
    work: v('--work', '#7cb4ff'),
    personal: v('--personal', '#f0a6ca'),
    font: v('--font', 'system-ui, sans-serif'),
  };
}

// ---------------------------------------------------------------------------
// Simulación de fuerzas (Coulomb + Hooke + gravedad + amortiguación)
// ---------------------------------------------------------------------------

function createSimulation() {
  const sim = {
    nodes: [],
    active: [],
    edges: [],
    byId: new Map(),
    alpha: 0,
    ticks: 0,
    setGraph(active, edges) {
      this.active = active;
      this.edges = edges;
      this.byId = new Map(this.nodes.map((n) => [n.id, n]));
    },
    reheat(a) {
      this.alpha = Math.max(this.alpha, a);
    },
    warmup(n) {
      for (let i = 0; i < n && this.alpha > 0.02; i++) this.step();
    },
    /** Un paso; devuelve false cuando convergió (el loop se detiene). */
    step() {
      const nodes = this.active;
      if (!nodes.length || this.alpha < 0.005) {
        this.alpha = 0;
        return false;
      }
      const alpha = this.alpha;
      const REPULSE = 1400;
      const GRAVITY = 0.012;
      const DAMPING = 0.82;
      const MAXV = 40;

      // Repulsión O(n²): n ≤ 200 ⇒ ≤ 20k pares/tick.
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) {
            dx = (Math.random() - 0.5) * 0.5;
            dy = (Math.random() - 0.5) * 0.5;
            d2 = dx * dx + dy * dy + 0.01;
          }
          if (d2 > 250_000) continue; // > 500px: despreciable
          const d = Math.sqrt(d2);
          const f = (REPULSE * alpha) / d2;
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;
          a.vx += fx;
          a.vy += fy;
          b.vx -= fx;
          b.vy -= fy;
        }
      }
      // Resortes en las aristas visibles: más peso ⇒ más corto y más rígido.
      for (const e of this.edges) {
        const a = this.byId.get(e.source);
        const b = this.byId.get(e.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
        const rest = 55 + (1 - e.weight) * 90;
        const k = 0.03 + 0.05 * e.weight;
        const f = (d - rest) * k * alpha;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        a.vx += fx;
        a.vy += fy;
        b.vx -= fx;
        b.vy -= fy;
      }
      let energy = 0;
      for (const n of nodes) {
        n.vx -= n.x * GRAVITY * alpha;
        n.vy -= n.y * GRAVITY * alpha;
        if (n.fixed) {
          n.vx = 0;
          n.vy = 0;
          continue;
        }
        n.vx = clamp(n.vx * DAMPING, -MAXV, MAXV);
        n.vy = clamp(n.vy * DAMPING, -MAXV, MAXV);
        n.x += n.vx;
        n.y += n.vy;
        energy += n.vx * n.vx + n.vy * n.vy;
      }
      this.ticks++;
      this.alpha *= 0.985;
      // Convergencia: energía cinética media mínima o enfriamiento completo.
      if (energy / nodes.length < 0.002 || this.alpha < 0.005) {
        this.alpha = 0;
        return false;
      }
      return true;
    },
  };
  return sim;
}
