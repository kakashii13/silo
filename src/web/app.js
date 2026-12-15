// Silo · PWA. ES module sin dependencias. Todo el DOM se construye por nodos (sin innerHTML).

// ---------------------------------------------------------------------------
// Utilidades DOM seguras
// ---------------------------------------------------------------------------

/** Crea un elemento. `attrs`: class, text, dataset, on*, aria-*, etc. Children: nodos o strings (como texto). */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') el[k] = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

/** Sólo permite URLs http(s) como href. */
function safeHref(url) {
  try {
    const u = new URL(url, location.origin);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Estado y API
// ---------------------------------------------------------------------------

const VIEWS = {
  hoy: { title: 'Hoy', render: renderHoy },
  pendientes: { title: 'Pendientes', render: renderPendientes },
  buscar: { title: 'Buscar', render: renderBuscar },
  revisar: { title: 'Revisar', render: renderRevisar },
  mapa: { title: 'Mapa', render: renderMapa },
};
const VIEW_KEYS = ['hoy', 'pendientes', 'buscar', 'revisar', 'mapa'];

const KIND_LABELS = { task: '📌 Tarea', reminder: '⏰ Recordatorio', idea: '💡 Idea', note: '📝 Nota', doc: '📄 Doc' };
const KIND_EMOJI = { task: '📌', reminder: '⏰', idea: '💡', note: '📝', doc: '📄' };
const SCOPE_LABELS = { work: '💼 Trabajo', personal: '🏠 Personal' };
const STATUS_LABELS = { open: 'Abierto', needs_review: 'Para revisar', done: 'Hecho', archived: 'Archivado' };
const PRIORITY_LABELS = { low: 'Baja', normal: 'Normal', high: '🔥 Alta' };
const RELATION_LABELS = { related: 'Relacionado', blocks: 'Bloquea', derived_from: 'Deriva de', part_of: 'Parte de' };
/** Etiqueta vista desde el otro extremo de un vínculo dirigido. */
const RELATION_LABELS_IN = { related: 'Relacionado', blocks: 'Bloqueado por', derived_from: 'Origen de', part_of: 'Contiene' };
const SNOOZE_OPTIONS = [
  ['p2h', '+2h'],
  ['tom9', 'Mañana 9h'],
  ['mon9', 'Lunes 9h'],
  ['p1w', '+1 sem'],
];
const REVIEW_DATES = [
  ['today18', 'Hoy 18h'],
  ['tom9', 'Mañana 9h'],
  ['mon9', 'Lunes 9h'],
  ['none', 'Sin fecha'],
];

const store = {
  get(key, fallback) {
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      /* almacenamiento no disponible */
    }
  },
};

const state = {
  auth: null,
  view: 'hoy',
  scope: store.get('silo.scope', 'all'),
  timezone: 'America/Argentina/Buenos_Aires',
  projects: [],
  mutedUntil: null,
  renderToken: 0,
  pendientes: { projectId: '', done: false, showForm: false },
  buscar: { q: '', ask: false, kind: '', answer: null },
};

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'X-Requested-With': 'fetch', Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Sin conexión con Silo', 0);
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* sin cuerpo JSON */
  }
  if (res.status === 401 && !path.startsWith('/auth/')) {
    showLogin();
    throw new ApiError('Sesión vencida', 401);
  }
  if (!res.ok) throw new ApiError(data.error || `Error ${res.status}`, res.status);
  return data;
}

const scopeQuery = () => (state.scope === 'all' ? '' : state.scope);

function qs(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
}

// ---------------------------------------------------------------------------
// Fechas (en la zona horaria del servidor)
// ---------------------------------------------------------------------------

const fmtCache = new Map();
function fmt(opts) {
  const key = JSON.stringify(opts) + state.timezone;
  if (!fmtCache.has(key)) fmtCache.set(key, new Intl.DateTimeFormat('es-AR', { timeZone: state.timezone, ...opts }));
  return fmtCache.get(key);
}

function partsOf(date) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-CA', {
    timeZone: state.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)) {
    parts[p.type] = p.value;
  }
  return parts;
}

function dayKey(date) {
  const p = partsOf(date);
  return `${p.year}-${p.month}-${p.day}`;
}

function dayDiff(date, now = new Date()) {
  const a = Date.parse(`${dayKey(date)}T00:00:00Z`);
  const b = Date.parse(`${dayKey(now)}T00:00:00Z`);
  return Math.round((a - b) / 86_400_000);
}

/** "hoy 18:00", "mañana 09:00", "ayer 10:00", "vie 19/12 10:00". */
function formatWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = partsOf(d);
  const hm = `${p.hour}:${p.minute}`;
  const diff = dayDiff(d);
  if (diff === 0) return `hoy ${hm}`;
  if (diff === 1) return `mañana ${hm}`;
  if (diff === -1) return `ayer ${hm}`;
  const wd = fmt({ weekday: 'short' }).format(d).replace('.', '');
  const sameYear = p.year === partsOf(new Date()).year;
  return `${wd} ${p.day}/${p.month}${sameYear ? '' : `/${p.year}`} ${hm}`;
}

/** Valor para <input type="datetime-local"> en la zona del servidor. */
function toLocalInput(iso) {
  if (!iso) return '';
  const p = partsOf(new Date(iso));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

const itemDate = (item) => item.due_at || item.remind_at || null;

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------

let toastTimer = null;
function toast(message, action) {
  const el = $('#toast');
  $('#toast-msg').textContent = message;
  const btn = $('#toast-action');
  btn.hidden = !action;
  btn.onclick = null;
  if (action) {
    btn.textContent = action.label;
    btn.onclick = () => {
      el.hidden = true;
      action.run();
    };
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), action ? 6000 : 3200);
}

function toastError(err) {
  if (err instanceof ApiError && err.status === 401) return;
  toast(`⚠️ ${err.message || 'Algo salió mal'}`);
}

// ---------------------------------------------------------------------------
// Componentes de ítem
// ---------------------------------------------------------------------------

function projectName(id) {
  return state.projects.find((p) => p.id === id)?.name ?? null;
}

function itemMeta(item, { showScope = true } = {}) {
  const date = itemDate(item);
  const now = Date.now();
  const bits = [];
  bits.push(h('span', { text: KIND_LABELS[item.kind] ?? item.kind }));
  if (showScope) bits.push(h('span', { class: `scope-${item.scope}`, text: SCOPE_LABELS[item.scope] }));
  const pname = projectName(item.project_id);
  if (pname) bits.push(h('span', { text: `🗂 ${pname}` }));
  if (date) {
    const overdue = new Date(date).getTime() < now && item.status !== 'done';
    const today = !overdue && dayDiff(new Date(date)) === 0;
    bits.push(
      h('time', { class: `when${overdue ? ' overdue' : today ? ' today' : ''}`, datetime: date, text: `${overdue ? '⚠️ ' : '🗓 '}${formatWhen(date)}` }),
    );
  }
  if (item.priority === 'high') bits.push(h('span', { class: 'prio', text: '🔥 alta' }));
  if (item.status === 'needs_review') bits.push(h('span', { class: 'review', text: '🟡 revisar' }));
  if (item.tags?.length) bits.push(h('span', { text: item.tags.map((t) => `#${t}`).join(' ') }));
  return h('div', { class: 'meta' }, bits);
}

async function patchItem(id, body) {
  const res = await api(`/items/${id}`, { method: 'PATCH', body });
  scheduleCountsRefresh();
  return res;
}

/** Marca hecho con toast Deshacer. */
async function markDone(item, cardEl) {
  const prev = item.status;
  try {
    if (cardEl) {
      $('.check', cardEl)?.classList.add('checked');
      cardEl.classList.add('leaving');
    }
    await patchItem(item.id, { status: 'done' });
    toast(`✅ ${truncate(item.title, 40)}`, {
      label: 'Deshacer',
      run: async () => {
        try {
          await patchItem(item.id, { status: prev === 'done' ? 'open' : prev });
          toast('↩️ Restaurado');
          rerender();
        } catch (err) {
          toastError(err);
        }
      },
    });
    setTimeout(() => cardEl?.remove(), 220);
  } catch (err) {
    cardEl?.classList.remove('leaving');
    $('.check', cardEl)?.classList.remove('checked');
    toastError(err);
  }
}

async function snooze(item, option, label) {
  try {
    await patchItem(item.id, { snooze: option });
    toast(`⏰ Pospuesto · ${label}`);
    rerender();
  } catch (err) {
    toastError(err);
  }
}

function itemCard(item, { snoozeButtons = true, showScope = true, excerpt = null } = {}) {
  const card = h('article', { class: `card${item.priority === 'high' ? ' prio-high' : ''}${item.status === 'done' ? ' is-done' : ''}`, dataset: { id: item.id } });
  const actionable = item.status === 'open' || item.status === 'needs_review';
  const check = h('button', {
    type: 'button',
    class: `check${item.status === 'done' ? ' checked' : ''}`,
    title: item.status === 'done' ? 'Reabrir' : 'Marcar hecho',
    'aria-label': item.status === 'done' ? 'Reabrir' : 'Marcar hecho',
    onclick: async (e) => {
      e.stopPropagation();
      if (item.status === 'done') {
        try {
          await patchItem(item.id, { status: 'open' });
          toast('↩️ Reabierto');
          rerender();
        } catch (err) {
          toastError(err);
        }
      } else {
        markDone(item, card);
      }
    },
  });
  const main = h(
    'div',
    { class: 'card-main', role: 'button', tabindex: '0', onclick: () => openDrawer(item.id), onkeydown: (e) => e.key === 'Enter' && openDrawer(item.id) },
    h('div', { class: 'card-title', text: item.title }),
    excerpt ? h('div', { class: 'card-excerpt', title: 'Fragmento donde matcheó la búsqueda', text: `📄 “${snippet(excerpt)}”` }) : null,
    item.summary && item.summary.trim() !== item.title.trim() ? h('div', { class: 'card-summary', text: item.summary }) : null,
    itemMeta(item, { showScope }),
    snoozeButtons && actionable && (item.kind === 'task' || item.kind === 'reminder' || itemDate(item))
      ? h(
          'div',
          { class: 'card-actions' },
          SNOOZE_OPTIONS.map(([opt, label]) =>
            h('button', {
              type: 'button',
              class: 'chip chip-sm',
              text: label,
              onclick: (e) => {
                e.stopPropagation();
                snooze(item, opt, label);
              },
            }),
          ),
        )
      : null,
  );
  card.append(check, main);
  return card;
}

/** Fragmento de chunk (texto plano, se inserta con textContent) acotado a ~1–2 líneas. */
function snippet(text, max = 200) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

function emptyState(emoji, text) {
  return h('div', { class: 'empty' }, h('span', { class: 'big', text: emoji }), text);
}

function section(title, items, opts = {}) {
  return h(
    'section',
    { class: 'section' },
    h('div', { class: `section-head${opts.overdue ? ' overdue' : ''}` }, h('h2', { text: title }), h('span', { class: 'count', text: String(items.length) })),
    opts.grouped ? groupedByScope(items, opts) : h('div', { class: 'list' }, items.map((i) => itemCard(i, opts))),
  );
}

function groupedByScope(items, opts) {
  if (state.scope !== 'all') return h('div', { class: 'list' }, items.map((i) => itemCard(i, { ...opts, showScope: false })));
  return ['work', 'personal'].map((sc) => {
    const list = items.filter((i) => i.scope === sc);
    if (!list.length) return null;
    return [h('div', { class: 'subhead', text: SCOPE_LABELS[sc] }), h('div', { class: 'list' }, list.map((i) => itemCard(i, { ...opts, showScope: false })))];
  });
}

function truncate(s, n) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

// ---------------------------------------------------------------------------
// Vistas
// ---------------------------------------------------------------------------

async function renderHoy(root, token) {
  const data = await api(`/overview${qs({ scope: scopeQuery() })}`);
  if (token !== state.renderToken) return;
  applyOverview(data);
  const now = Date.now();
  const overdue = data.dueItems.filter((i) => new Date(itemDate(i)).getTime() < now);
  const today = data.dueItems.filter((i) => new Date(itemDate(i)).getTime() >= now);
  clear(root);
  root.append(
    h(
      'div',
      { class: 'stats' },
      h('div', { class: 'stat' }, h('b', { text: String(data.stats.openTasks) }), h('span', { text: 'abiertas' })),
      h('div', { class: 'stat' }, h('b', { text: String(data.stats.doneToday) }), h('span', { text: 'hechas hoy' })),
      h('div', { class: 'stat' }, h('b', { text: String(data.stats.needsReview) }), h('span', { text: 'para revisar' })),
    ),
  );
  if (data.stats.needsReview > 0) {
    root.append(
      h(
        'div',
        { class: 'banner' },
        h('span', { text: `🟡 ${data.stats.needsReview} ${data.stats.needsReview === 1 ? 'captura' : 'capturas'} para revisar` }),
        h('a', { href: '#revisar', text: 'Revisar →' }),
      ),
    );
  }
  if (!overdue.length && !today.length) {
    root.append(emptyState('🌤️', 'Nada vencido ni para hoy. ¡Día libre!'));
    return;
  }
  if (overdue.length) root.append(section('Vencidos', overdue, { overdue: true, grouped: true }));
  if (today.length) root.append(section('Hoy', today, { grouped: true }));
}

async function renderPendientes(root, token) {
  const st = state.pendientes;
  const data = await api(
    `/items${qs({ view: 'pendientes', scope: scopeQuery(), projectId: st.projectId, status: st.done ? 'done' : '', limit: 100 })}`,
  );
  if (token !== state.renderToken) return;
  clear(root);

  const projects = state.projects.filter((p) => state.scope === 'all' || p.scope === state.scope);
  const pill = (label, value) =>
    h('button', {
      type: 'button',
      class: 'pill',
      'aria-pressed': String(st.projectId === value),
      text: label,
      onclick: () => {
        st.projectId = value;
        rerender();
      },
    });
  root.append(
    h(
      'div',
      { class: 'toolbar' },
      h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': 'Estado' },
        h('button', { type: 'button', 'aria-pressed': String(!st.done), text: 'Abiertos', onclick: () => ((st.done = false), rerender()) }),
        h('button', { type: 'button', 'aria-pressed': String(st.done), text: 'Hechos recientes', onclick: () => ((st.done = true), rerender()) }),
      ),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: st.showForm ? 'Cancelar' : '＋ Nuevo proyecto', onclick: () => ((st.showForm = !st.showForm), rerender()) }),
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '⚙️ Proyectos', title: 'Gestionar proyectos', onclick: openProjectsManager }),
    ),
    h('div', { class: 'scroll-x' }, pill('Todos', ''), pill('Sin proyecto', 'none'), projects.map((p) => pill(`${p.scope === 'work' ? '💼' : '🏠'} ${p.name}`, p.id))),
  );
  if (st.showForm) root.append(projectForm());

  if (!data.items.length) {
    root.append(emptyState(st.done ? '🗂️' : '🎉', st.done ? 'Todavía no hay tareas hechas acá.' : 'Nada pendiente. ¡Bien ahí!'));
    return;
  }
  root.append(h('div', { class: 'list' }, data.items.map((i) => itemCard(i, { snoozeButtons: !st.done, showScope: state.scope === 'all' }))));
}

function projectForm() {
  const name = h('input', { type: 'text', placeholder: 'Nombre del proyecto', maxlength: '100', required: true, 'aria-label': 'Nombre' });
  const scope = h(
    'select',
    { 'aria-label': 'Ámbito' },
    h('option', { value: 'work', text: '💼 Trabajo', selected: state.scope !== 'personal' }),
    h('option', { value: 'personal', text: '🏠 Personal', selected: state.scope === 'personal' }),
  );
  const aliases = h('input', { type: 'text', placeholder: 'Alias (separados por coma)', 'aria-label': 'Alias' });
  const form = h(
    'form',
    {
      class: 'inline-form',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          const res = await api('/projects', {
            method: 'POST',
            body: { name: name.value, scope: scope.value, aliases: aliases.value.split(',').map((a) => a.trim()).filter(Boolean) },
          });
          await loadProjects();
          state.pendientes.showForm = false;
          state.pendientes.projectId = res.project.id;
          toast(`🗂 Proyecto “${res.project.name}” creado`);
          rerender();
        } catch (err) {
          toastError(err);
        }
      },
    },
    name,
    h('button', { type: 'submit', class: 'btn btn-primary', text: 'Crear' }),
    h('div', { class: 'row' }, scope, aliases),
  );
  setTimeout(() => name.focus(), 0);
  return form;
}

// ---------------------------------------------------------------------------
// Gestión de proyectos (dentro del drawer)
// ---------------------------------------------------------------------------

const projectsMgr = { open: false, showArchived: false, editingId: null, list: [], token: 0 };

async function openProjectsManager() {
  drawerItemId = null;
  projectsMgr.open = true;
  projectsMgr.editingId = null;
  lastFocus = document.activeElement;
  $('#drawer-title').textContent = 'Gestionar proyectos';
  clear($('#drawer-body')).append(h('div', { class: 'loading', text: 'Cargando…' }));
  $('#drawer').hidden = false;
  document.body.style.overflow = 'hidden';
  await refreshProjectsManager();
}

async function refreshProjectsManager() {
  const token = ++projectsMgr.token;
  try {
    const data = await api('/projects?includeInactive=true');
    if (token !== projectsMgr.token || !projectsMgr.open) return;
    projectsMgr.list = data.projects;
    renderProjectsManager();
  } catch (err) {
    if (token !== projectsMgr.token || !projectsMgr.open) return;
    clear($('#drawer-body')).append(h('div', { class: 'error-box', text: `⚠️ ${err.message}` }));
  }
}

/** Aplica un PATCH a un proyecto y refresca proyectos, vista y gestor. */
async function patchProject(id, body) {
  const res = await api(`/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body });
  if (body.is_active === false && state.pendientes.projectId === id) state.pendientes.projectId = '';
  await loadProjects();
  rerender();
  if (projectsMgr.open) await refreshProjectsManager();
  return res.project;
}

async function setProjectActive(project, active) {
  try {
    await patchProject(project.id, { is_active: active });
    if (active) toast(`♻️ “${truncate(project.name, 40)}” reactivado`);
    else
      toast(`🗄 “${truncate(project.name, 40)}” archivado`, {
        label: 'Deshacer',
        run: async () => {
          try {
            await patchProject(project.id, { is_active: true });
            toast('↩️ Proyecto restaurado');
          } catch (err) {
            toastError(err);
          }
        },
      });
  } catch (err) {
    toastError(err);
  }
}

function renderProjectsManager() {
  const body = clear($('#drawer-body'));
  const visible = projectsMgr.list.filter((p) => projectsMgr.showArchived || p.is_active);
  const archivedCount = projectsMgr.list.filter((p) => !p.is_active).length;

  body.append(
    h(
      'div',
      { class: 'pm-toolbar' },
      h(
        'label',
        { class: 'pm-check' },
        h('input', {
          type: 'checkbox',
          checked: projectsMgr.showArchived,
          onchange: (e) => {
            projectsMgr.showArchived = e.target.checked;
            renderProjectsManager();
          },
        }),
        h('span', { text: `Mostrar archivados${archivedCount ? ` (${archivedCount})` : ''}` }),
      ),
    ),
  );

  if (!visible.length) {
    body.append(emptyState('🗂️', 'Todavía no hay proyectos.'));
    return;
  }

  for (const [scope, label] of [
    ['work', '💼 Trabajo'],
    ['personal', '🏠 Personal'],
  ]) {
    const group = visible.filter((p) => p.scope === scope).sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name, 'es'));
    if (!group.length) continue;
    body.append(
      h('h3', { class: 'subhead', text: `${label} · ${group.length}` }),
      h('div', { class: 'pm-list' }, group.map((p) => (projectsMgr.editingId === p.id ? projectEditForm(p) : projectRow(p)))),
    );
  }
}

function projectRow(p) {
  return h(
    'div',
    { class: `pm-row${p.is_active ? '' : ' is-archived'}` },
    h(
      'div',
      { class: 'pm-main' },
      h('div', { class: 'pm-name' }, h('strong', { text: p.name }), h('code', { class: 'pm-slug', text: p.slug }), p.is_active ? null : h('span', { class: 'pm-badge', text: 'Archivado' })),
      p.description ? h('p', { class: 'pm-desc', text: p.description }) : null,
      p.aliases?.length ? h('div', { class: 'pm-aliases' }, p.aliases.map((a) => h('span', { class: 'pm-alias', text: a }))) : null,
    ),
    h(
      'div',
      { class: 'pm-actions' },
      h('button', {
        type: 'button',
        class: 'btn btn-sm',
        text: 'Editar',
        onclick: () => {
          projectsMgr.editingId = p.id;
          renderProjectsManager();
        },
      }),
      p.is_active
        ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm btn-danger', text: 'Archivar', onclick: () => setProjectActive(p, false) })
        : h('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Reactivar', onclick: () => setProjectActive(p, true) }),
    ),
  );
}

function projectEditForm(p) {
  const field = (label, control) => h('label', { class: 'field' }, h('span', { text: label }), control);
  const name = h('input', { type: 'text', value: p.name, maxlength: '100', required: true });
  const scope = h(
    'select',
    {},
    h('option', { value: 'work', text: '💼 Trabajo', selected: p.scope === 'work' }),
    h('option', { value: 'personal', text: '🏠 Personal', selected: p.scope === 'personal' }),
  );
  const aliases = h('input', { type: 'text', value: (p.aliases ?? []).join(', '), placeholder: 'alias1, alias2' });
  const description = h('textarea', { rows: '2', maxlength: '500', value: p.description ?? '' });
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary btn-sm', text: 'Guardar' });
  const cancel = () => {
    projectsMgr.editingId = null;
    renderProjectsManager();
  };
  const form = h(
    'form',
    {
      class: 'pm-row pm-edit',
      autocomplete: 'off',
      onsubmit: async (e) => {
        e.preventDefault();
        saveBtn.disabled = true;
        try {
          projectsMgr.editingId = null;
          await patchProject(p.id, {
            name: name.value,
            scope: scope.value,
            aliases: aliases.value.split(',').map((a) => a.trim()).filter(Boolean),
            description: description.value.trim() || null,
          });
          toast('🗂 Proyecto actualizado');
        } catch (err) {
          projectsMgr.editingId = p.id;
          saveBtn.disabled = false;
          toastError(err);
        }
      },
    },
    h('div', { class: 'pm-name' }, h('code', { class: 'pm-slug', text: p.slug })),
    h('div', { class: 'field-grid' }, field('Nombre', name), field('Ámbito', scope)),
    field('Alias (separados por coma)', aliases),
    field('Descripción', description),
    h('div', { class: 'pm-actions' }, h('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Cancelar', onclick: cancel }), saveBtn),
  );
  setTimeout(() => name.focus(), 0);
  return form;
}

let searchTimer = null;
async function renderBuscar(root, token) {
  const st = state.buscar;
  clear(root);
  const input = h('input', {
    type: 'search',
    id: 'search-input',
    placeholder: st.ask ? 'Preguntale a tus notas… (Enter)' : 'Buscar en todo…',
    value: st.q,
    autocomplete: 'off',
    enterkeyhint: st.ask ? 'send' : 'search',
    'aria-label': 'Buscar',
  });
  const results = h('div', { id: 'search-results' });
  const form = h(
    'form',
    {
      class: 'search-box',
      role: 'search',
      onsubmit: (e) => {
        e.preventDefault();
        if (st.ask) runAsk(results);
        else runSearch(results);
      },
    },
    h('span', { class: 'ico', 'aria-hidden': 'true', text: st.ask ? '💬' : '🔎' }),
    input,
  );
  input.addEventListener('input', () => {
    st.q = input.value;
    if (st.ask) return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(results), 220);
  });
  root.append(
    form,
    h(
      'div',
      { class: 'toolbar' },
      h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': 'Modo' },
        h('button', { type: 'button', 'aria-pressed': String(!st.ask), text: '🔎 Buscar', onclick: () => ((st.ask = false), (st.answer = null), rerender(true)) }),
        h('button', { type: 'button', 'aria-pressed': String(st.ask), text: '💬 Preguntar (RAG)', onclick: () => ((st.ask = true), rerender(true)) }),
      ),
    ),
    results,
  );
  if (token !== state.renderToken) return;
  if (st.ask) {
    if (st.answer) renderAnswer(results, st.answer);
    else results.append(h('p', { class: 'muted small', text: 'Respuesta generada con IA sólo a partir de tus notas, con fuentes citadas. Las capturas #privado no se envían a IA externa.' }));
  } else {
    await runSearch(results);
  }
}

async function runSearch(results) {
  const st = state.buscar;
  const token = state.renderToken;
  const q = st.q.trim();
  try {
    if (!q) {
      const data = await api(`/items${qs({ view: 'recientes', scope: scopeQuery(), kind: st.kind, limit: 40 })}`);
      if (token !== state.renderToken || state.buscar.q.trim() !== q) return;
      clear(results);
      const chip = (label, value) =>
        h('button', { type: 'button', class: 'chip', 'aria-pressed': String(st.kind === value), text: label, onclick: () => ((st.kind = value), runSearch(results)) });
      results.append(
        h('div', { class: 'scroll-x' }, chip('Todos', ''), chip('📝 Notas', 'note'), chip('💡 Ideas', 'idea'), chip('📄 Docs', 'doc'), chip('📌 Tareas', 'task'), chip('⏰ Recordatorios', 'reminder')),
        h('div', { class: 'section-head' }, h('h2', { text: 'Recientes' })),
        data.items.length
          ? h('div', { class: 'list' }, data.items.map((i) => itemCard(i, { snoozeButtons: false })))
          : emptyState('🫙', 'Todavía no hay nada acá.'),
      );
      return;
    }
    const data = await api(`/search${qs({ q, limit: 25 })}`);
    if (token !== state.renderToken || state.buscar.q.trim() !== q) return;
    clear(results);
    const items = state.scope === 'all' ? data.items : data.items.filter((i) => i.scope === state.scope);
    results.append(
      h(
        'div',
        { class: 'section-head' },
        h('h2', { text: 'Resultados' }),
        h('span', { class: 'count', text: String(items.length) }),
        h('span', { class: `mode-badge ${data.mode === 'hybrid' ? 'hybrid' : ''}`, text: data.mode === 'hybrid' ? 'híbrida' : 'texto' }),
      ),
      items.length
        ? h('div', { class: 'list' }, items.map((i) => itemCard(i, { snoozeButtons: false, excerpt: data.excerpts?.[i.id]?.[0] ?? null })))
        : emptyState('🔍', `Nada para “${q}”.`),
    );
  } catch (err) {
    clear(results).append(h('div', { class: 'error-box', text: err.message }));
  }
}

async function runAsk(results) {
  const st = state.buscar;
  const question = st.q.trim();
  if (!question) return;
  clear(results).append(h('div', { class: 'loading', text: '🤔 Buscando en tus notas…' }));
  try {
    const data = await api('/ask', { method: 'POST', body: { question } });
    st.answer = { question, ...data };
    renderAnswer(clear(results), st.answer);
  } catch (err) {
    clear(results).append(h('div', { class: 'error-box', text: err.message }));
  }
}

function renderAnswer(results, data) {
  const byN = new Map(data.sources.map((s) => [s.n, s]));
  const box = h('div', { class: 'answer' });
  // Partimos el texto en [n] para convertir las citas en chips clickeables (sin HTML).
  for (const part of data.answer.split(/(\[\d+\])/g)) {
    const m = /^\[(\d+)\]$/.exec(part);
    const src = m ? byN.get(Number(m[1])) : null;
    if (src) box.append(h('button', { type: 'button', class: 'cite', title: src.title, text: m[1], onclick: () => openDrawer(src.id) }));
    else if (part) box.append(document.createTextNode(part));
  }
  if (data.sources.length) {
    box.append(
      h(
        'div',
        { class: 'sources' },
        data.sources.map((s) =>
          h('button', { type: 'button', onclick: () => openDrawer(s.id) }, h('span', { class: 'cite', text: String(s.n) }), ` ${KIND_EMOJI[s.kind] ?? ''} ${s.title}`, s.due_at ? ` · ${formatWhen(s.due_at)}` : ''),
        ),
      ),
    );
  }
  results.append(box);
}

async function renderRevisar(root, token) {
  const data = await api(`/items${qs({ view: 'revisar', scope: scopeQuery(), limit: 50 })}`);
  if (token !== state.renderToken) return;
  clear(root);
  setReviewCount(state.scope === 'all' ? data.items.length : null);
  if (!data.items.length) {
    root.append(emptyState('👌', 'No hay nada para revisar.'));
    return;
  }
  root.append(
    h('p', { class: 'muted small', text: 'Confirmá o corregí lo que la IA no tenía claro. Cada corrección le enseña a Silo.' }),
    h('div', { class: 'list', id: 'review-list' }, data.items.map(reviewCard)),
  );
}

function reviewCard(initial) {
  let item = initial;
  const card = h('article', { class: 'card review-card', dataset: { id: item.id } });

  const removeCard = () => {
    card.classList.add('leaving');
    setTimeout(() => {
      card.remove();
      if (!$('#review-list')?.children.length && state.view === 'revisar') rerender();
    }, 220);
  };

  const apply = async (body, message, { remove = false, undo } = {}) => {
    try {
      const res = await patchItem(item.id, body);
      item = res.item;
      if (remove || item.status !== 'needs_review') removeCard();
      else paint();
      toast(message, undo);
    } catch (err) {
      toastError(err);
    }
  };

  const paint = () => {
    clear(card);
    const kindSel = h(
      'select',
      { 'aria-label': 'Tipo', onchange: (e) => apply({ kind: e.target.value }, 'Tipo actualizado') },
      Object.entries(KIND_LABELS).map(([k, label]) => h('option', { value: k, text: label, selected: k === item.kind })),
    );
    const projSel = h(
      'select',
      { 'aria-label': 'Proyecto', onchange: (e) => apply({ project_id: e.target.value || null }, 'Proyecto actualizado') },
      h('option', { value: '', text: 'Sin proyecto' }),
      state.projects.map((p) => h('option', { value: p.id, text: `${p.scope === 'work' ? '💼' : '🏠'} ${p.name}`, selected: p.id === item.project_id })),
    );
    card.append(
      h(
        'div',
        { class: 'card-main', role: 'button', tabindex: '0', onclick: () => openDrawer(item.id), onkeydown: (e) => e.key === 'Enter' && openDrawer(item.id) },
        h('div', { class: 'card-title', text: item.title }),
        item.summary && item.summary.trim() !== item.title.trim() ? h('div', { class: 'card-summary', text: item.summary }) : null,
        itemMeta(item),
      ),
      h(
        'div',
        { class: 'review-row' },
        ['work', 'personal'].map((sc) =>
          h('button', { type: 'button', class: 'chip', 'aria-pressed': String(item.scope === sc), text: SCOPE_LABELS[sc], onclick: () => apply({ scope: sc }, SCOPE_LABELS[sc]) }),
        ),
        kindSel,
        projSel,
      ),
      h(
        'div',
        { class: 'review-row' },
        REVIEW_DATES.map(([opt, label]) =>
          h('button', { type: 'button', class: 'chip chip-sm', text: label, onclick: () => apply({ quickDate: opt }, opt === 'none' ? 'Sin fecha' : `🗓 ${label}`) }),
        ),
      ),
      h(
        'div',
        { class: 'review-row' },
        h('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '👍 Confirmar', onclick: () => apply({ confirm: true }, '👍 Confirmado', { remove: true }) }),
        h('button', { type: 'button', class: 'btn btn-sm', text: '✅ Hecho', onclick: () => apply({ status: 'done' }, '✅ Hecho', { remove: true, undo: undoTo(item.id, 'needs_review') }) }),
        h('span', { class: 'grow' }),
        h('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm btn-danger',
          title: 'Eliminar',
          'aria-label': 'Eliminar',
          text: '🗑️',
          onclick: () => apply({ status: 'archived' }, '🗑️ Eliminado', { remove: true, undo: undoTo(item.id, 'needs_review') }),
        }),
      ),
    );
  };
  paint();
  return card;
}

function undoTo(id, status) {
  return {
    label: 'Deshacer',
    run: async () => {
      try {
        await patchItem(id, { status });
        toast('↩️ Restaurado');
        rerender();
      } catch (err) {
        toastError(err);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Mapa (grafo de conocimiento)
// ---------------------------------------------------------------------------

let graphHandle = null;

function destroyGraph() {
  if (!graphHandle) return;
  try {
    graphHandle.destroy();
  } catch {
    /* best-effort */
  }
  graphHandle = null;
}

async function renderMapa(root, token) {
  const mod = await import('./graph.js');
  if (token !== state.renderToken || state.view !== 'mapa') return;
  destroyGraph();
  clear(root);
  graphHandle = mod.mountGraph(root, {
    scope: scopeQuery(),
    load: (params) => api(`/graph${qs(params)}`),
    openItem: (id) => openDrawer(id),
    onError: toastError,
  });
}

// ---------------------------------------------------------------------------
// Drawer de detalle / edición
// ---------------------------------------------------------------------------

let drawerItemId = null;
let lastFocus = null;

async function openDrawer(id) {
  drawerItemId = id;
  projectsMgr.open = false;
  lastFocus = document.activeElement;
  const drawer = $('#drawer');
  const body = clear($('#drawer-body'));
  body.append(h('div', { class: 'loading', text: 'Cargando…' }));
  drawer.hidden = false;
  document.body.style.overflow = 'hidden';
  try {
    const data = await api(`/items/${id}`);
    if (drawerItemId !== id) return;
    renderDrawer(data);
  } catch (err) {
    clear(body).append(h('div', { class: 'error-box', text: err.message }));
  }
}

function closeDrawer() {
  $('#drawer').hidden = true;
  drawerItemId = null;
  projectsMgr.open = false;
  projectsMgr.editingId = null;
  document.body.style.overflow = '';
  lastFocus?.focus?.();
}

function renderDrawer({ item, attachments, isPrivate, gcalUrl, related = [] }) {
  const body = clear($('#drawer-body'));
  $('#drawer-title').textContent = `${KIND_LABELS[item.kind] ?? 'Detalle'} · ${STATUS_LABELS[item.status] ?? item.status}`;

  const select = (name, options, current) =>
    h('select', { name }, Object.entries(options).map(([v, label]) => h('option', { value: v, text: label, selected: v === current })));
  const field = (label, control) => h('label', { class: 'field' }, h('span', { text: label }), control);

  const initial = {
    title: item.title,
    scope: item.scope,
    kind: item.kind,
    status: item.status,
    priority: item.priority,
    project_id: item.project_id ?? '',
    due_at: toLocalInput(item.due_at),
    tags: (item.tags ?? []).join(', '),
    people: (item.people ?? []).join(', '),
    summary: item.summary ?? '',
    body_md: item.body_md ?? '',
  };

  const projectOptions = { '': 'Sin proyecto' };
  for (const p of state.projects) projectOptions[p.id] = `${p.scope === 'work' ? '💼' : '🏠'} ${p.name}`;
  if (item.project_id && !projectOptions[item.project_id]) projectOptions[item.project_id] = '(proyecto inactivo)';

  const form = h('form', { id: 'edit-form', autocomplete: 'off' });
  append(form, [
    isPrivate ? h('span', { class: 'tag-private', text: '🔒 Privado · no se envía a IA externa' }) : null,
    h('label', { class: 'field' }, h('span', { text: 'Título' }), h('input', { type: 'text', name: 'title', class: 'title-input', value: initial.title, maxlength: '200', required: true })),
    h(
      'div',
      { class: 'drawer-actions' },
      item.status === 'needs_review'
        ? h('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '👍 Confirmar', onclick: () => drawerAction({ confirm: true }, '👍 Confirmado') })
        : null,
      item.status === 'done' || item.status === 'archived'
        ? h('button', { type: 'button', class: 'btn btn-sm', text: '↩️ Reabrir', onclick: () => drawerAction({ status: 'open' }, '↩️ Reabierto') })
        : h('button', { type: 'button', class: 'btn btn-sm', text: '✅ Hecho', onclick: () => drawerAction({ status: 'done' }, '✅ Hecho', true) }),
      gcalUrl && safeHref(gcalUrl)
        ? h('a', { class: 'btn btn-sm', href: safeHref(gcalUrl), target: '_blank', rel: 'noopener noreferrer', text: '📅 GCal' })
        : null,
      item.status !== 'archived'
        ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm btn-danger', text: '🗑️ Eliminar', onclick: () => drawerAction({ status: 'archived' }, '🗑️ Eliminado', true) })
        : null,
    ),
    h(
      'div',
      { class: 'field-grid' },
      field('Ámbito', select('scope', SCOPE_LABELS, initial.scope)),
      field('Tipo', select('kind', KIND_LABELS, initial.kind)),
      field('Estado', select('status', STATUS_LABELS, initial.status)),
      field('Prioridad', select('priority', PRIORITY_LABELS, initial.priority)),
      field('Proyecto', select('project_id', projectOptions, initial.project_id)),
      field('Fecha', h('input', { type: 'datetime-local', name: 'due_at', value: initial.due_at })),
    ),
    field('Etiquetas', h('input', { type: 'text', name: 'tags', value: initial.tags, placeholder: 'ventas, cliente' })),
    field('Personas', h('input', { type: 'text', name: 'people', value: initial.people, placeholder: 'Juan, Ana' })),
    field('Resumen', h('textarea', { name: 'summary', rows: '2', value: initial.summary, maxlength: '2000' })),
    field('Contenido', h('textarea', { name: 'body_md', rows: '7', value: initial.body_md })),
  ]);

  if (attachments.length) {
    form.append(
      h('div', { class: 'field' }, h('span', { text: 'Adjuntos' })),
      h(
        'div',
        { class: 'attachments' },
        attachments.map((a) => {
          const href = a.source_url ? safeHref(a.source_url) : null;
          const label = a.title || a.original_filename || a.source_url || a.kind;
          const icon = { link: '🔗', pdf: '📄', image: '🖼️', audio: '🎙️', file: '📎' }[a.kind] ?? '📎';
          return h(
            'div',
            { class: 'attachment' },
            h('span', { text: icon }),
            href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: label }) : h('span', { text: label }),
            a.has_file ? h('a', { href: `/api/attachments/${encodeURIComponent(a.id)}/file`, target: '_blank', rel: 'noopener', text: 'Abrir archivo' }) : null,
          );
        }),
      ),
    );
  }

  form.append(relatedSection(item, related));

  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary', text: 'Guardar' });
  form.append(
    h('p', { class: 'muted small', text: `Creado ${formatWhen(item.created_at)} · actualizado ${formatWhen(item.updated_at)}` }),
    h('div', { class: 'drawer-foot' }, h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cerrar', onclick: closeDrawer }), saveBtn),
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const val = (k) => String(fd.get(k) ?? '');
    const patch = {};
    for (const k of ['title', 'scope', 'kind', 'status', 'priority']) if (val(k) !== initial[k]) patch[k] = val(k);
    if (val('project_id') !== initial.project_id) patch.project_id = val('project_id') || null;
    if (val('due_at') !== initial.due_at) patch.due_at = val('due_at') || null;
    for (const k of ['tags', 'people']) {
      if (val(k) !== initial[k]) patch[k] = val(k).split(',').map((t) => t.trim()).filter(Boolean);
    }
    for (const k of ['summary', 'body_md']) if (val(k) !== initial[k]) patch[k] = val(k) || null;
    if (!Object.keys(patch).length) {
      toast('Sin cambios');
      return;
    }
    saveBtn.disabled = true;
    try {
      await patchItem(item.id, patch);
      toast('💾 Guardado');
      const fresh = await api(`/items/${item.id}`);
      if (drawerItemId === item.id) renderDrawer(fresh);
      rerender();
    } catch (err) {
      toastError(err);
    } finally {
      saveBtn.disabled = false;
    }
  });

  body.append(form);

  async function drawerAction(patch, message, close = false) {
    try {
      const prev = item.status;
      await patchItem(item.id, patch);
      toast(message, patch.status && patch.status !== prev ? undoTo(item.id, prev) : undefined);
      if (close) closeDrawer();
      else if (drawerItemId === item.id) renderDrawer(await api(`/items/${item.id}`));
      rerender();
    } catch (err) {
      toastError(err);
    }
  }
}

// ---------------------------------------------------------------------------
// Relacionados (dentro del drawer)
// ---------------------------------------------------------------------------

function relatedReasonLabel(r) {
  if (r.reason === 'project') return r.detail || '🗂 Mismo proyecto';
  return r.detail || '';
}

/** Sección "🔗 Relacionados": vínculos manuales, sugerencias automáticas y widget para vincular. */
function relatedSection(item, initialRelated) {
  const wrap = h('section', { class: 'rel', 'aria-label': 'Relacionados' });
  let related = initialRelated;
  let linking = false;

  const refresh = async () => {
    try {
      const data = await api(`/items/${item.id}/related`);
      if (drawerItemId !== item.id) return;
      related = data.related;
      paint();
    } catch (err) {
      toastError(err);
    }
  };

  const link = async (targetId, relation = 'related', note = null) => {
    await api(`/items/${item.id}/links`, { method: 'POST', body: { targetId, relation, note } });
    await refresh();
  };

  const unlink = async (r) => {
    try {
      await api(`/items/${item.id}/links/${r.item.id}`, { method: 'DELETE' });
      toast(`🔗 Desvinculado de “${truncate(r.item.title, 40)}”`, {
        label: 'Deshacer',
        run: async () => {
          try {
            // Restaura respetando la dirección original del vínculo.
            if (r.direction === 'in') await api(`/items/${r.item.id}/links`, { method: 'POST', body: { targetId: item.id, relation: r.relation, note: r.note ?? null } });
            else await api(`/items/${item.id}/links`, { method: 'POST', body: { targetId: r.item.id, relation: r.relation, note: r.note ?? null } });
            await refresh();
            toast('↩️ Vínculo restaurado');
          } catch (err) {
            toastError(err);
          }
        },
      });
      await refresh();
    } catch (err) {
      toastError(err);
    }
  };

  const titleBtn = (r) =>
    h('button', { type: 'button', class: 'rel-title', title: r.item.title, onclick: () => openDrawer(r.item.id) }, h('span', { 'aria-hidden': 'true', text: `${KIND_EMOJI[r.item.kind] ?? '•'} ` }), r.item.title);

  function paint() {
    clear(wrap);
    const manual = related.filter((r) => r.reason === 'manual');
    const auto = related.filter((r) => r.reason !== 'manual');
    wrap.append(
      h(
        'div',
        { class: 'rel-head' },
        h('span', { class: 'rel-heading', text: '🔗 Relacionados' }),
        h('button', {
          type: 'button',
          class: 'btn btn-ghost btn-sm',
          'aria-expanded': String(linking),
          text: linking ? 'Cancelar' : '＋ Vincular',
          onclick: () => {
            linking = !linking;
            paint();
          },
        }),
      ),
    );
    if (linking) wrap.append(linkPicker());
    if (manual.length) {
      wrap.append(
        h(
          'ul',
          { class: 'rel-list' },
          manual.map((r) =>
            h(
              'li',
              { class: 'rel-row rel-manual' },
              h('span', { class: `rel-relation rel-${r.relation}`, text: (r.direction === 'in' ? RELATION_LABELS_IN : RELATION_LABELS)[r.relation] ?? r.relation }),
              h('div', { class: 'rel-main' }, titleBtn(r), r.note ? h('span', { class: 'rel-note', text: r.note }) : null),
              h('button', {
                type: 'button',
                class: 'icon-btn rel-x',
                title: 'Desvincular',
                'aria-label': `Desvincular ${r.item.title}`,
                text: '✕',
                onclick: () => unlink(r),
              }),
            ),
          ),
        ),
      );
    }
    if (auto.length) {
      wrap.append(
        h('div', { class: 'rel-sub', text: 'Sugeridos automáticamente' }),
        h(
          'ul',
          { class: 'rel-list' },
          auto.map((r) =>
            h(
              'li',
              { class: 'rel-row' },
              h('span', { class: `rel-reason rel-reason-${r.reason}`, text: relatedReasonLabel(r) }),
              h('div', { class: 'rel-main' }, titleBtn(r)),
              h('button', {
                type: 'button',
                class: 'btn btn-ghost btn-sm rel-pin',
                title: 'Convertir en vínculo manual',
                text: '📌 Fijar vínculo',
                onclick: async (e) => {
                  const btn = e.currentTarget;
                  btn.disabled = true;
                  try {
                    await link(r.item.id);
                    toast(`📌 Vinculado con “${truncate(r.item.title, 40)}”`);
                  } catch (err) {
                    toastError(err);
                    btn.disabled = false;
                  }
                },
              }),
            ),
          ),
        ),
      );
    }
    if (!manual.length && !auto.length && !linking) {
      wrap.append(h('p', { class: 'muted small rel-empty', text: 'Sin relacionados todavía. Vinculá ítems a mano o capturá más cosas sobre este tema.' }));
    }
  }

  function linkPicker() {
    const linkedIds = new Set(related.filter((r) => r.reason === 'manual').map((r) => r.item.id));
    let selected = null;
    let timer = null;
    let reqToken = 0;
    const input = h('input', { type: 'search', placeholder: 'Buscar ítem para vincular…', autocomplete: 'off', 'aria-label': 'Buscar ítem para vincular' });
    const results = h('div', { class: 'rel-results', role: 'listbox', 'aria-label': 'Ítems candidatos' });
    const relation = h(
      'select',
      { 'aria-label': 'Tipo de relación' },
      Object.entries(RELATION_LABELS).map(([v, label]) => h('option', { value: v, text: label })),
    );
    const note = h('input', { type: 'text', maxlength: '200', placeholder: 'Nota (opcional)', 'aria-label': 'Nota del vínculo' });
    const submit = h('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Vincular', disabled: true });

    const paintResults = (items) => {
      clear(results);
      const list = items.filter((i) => i.id !== item.id && !linkedIds.has(i.id)).slice(0, 8);
      if (!list.length) {
        results.append(h('p', { class: 'muted small', text: 'Sin resultados.' }));
        return;
      }
      for (const i of list) {
        results.append(
          h(
            'button',
            {
              type: 'button',
              role: 'option',
              class: 'rel-option',
              'aria-selected': String(selected === i.id),
              onclick: () => {
                selected = i.id;
                submit.disabled = false;
                for (const b of $$('.rel-option', results)) b.setAttribute('aria-selected', String(b.dataset.id === selected));
              },
              dataset: { id: i.id },
            },
            h('span', { text: `${KIND_EMOJI[i.kind] ?? '•'} ${i.title}` }),
            h('small', { class: `scope-${i.scope}`, text: SCOPE_LABELS[i.scope] ?? '' }),
          ),
        );
      }
    };

    const search = async () => {
      const token = ++reqToken;
      const q = input.value.trim();
      try {
        const data = q ? await api(`/search${qs({ q, limit: 12 })}`) : await api(`/items${qs({ view: 'recientes', limit: 12 })}`);
        if (token !== reqToken) return;
        paintResults(data.items);
      } catch (err) {
        if (token === reqToken) clear(results).append(h('div', { class: 'error-box', text: err.message }));
      }
    };

    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(search, 250);
    });
    // Enter no debe enviar el formulario de edición del drawer.
    for (const el of [input, note]) el.addEventListener('keydown', (e) => e.key === 'Enter' && e.preventDefault());

    submit.addEventListener('click', async () => {
      if (!selected) return;
      submit.disabled = true;
      try {
        await link(selected, relation.value, note.value.trim() || null);
        linking = false;
        paint();
        toast('🔗 Vínculo creado');
      } catch (err) {
        submit.disabled = false;
        toastError(err);
      }
    });

    search();
    setTimeout(() => input.focus(), 0);
    return h('div', { class: 'rel-picker' }, input, results, h('div', { class: 'rel-picker-row' }, relation, note, submit));
  }

  paint();
  return wrap;
}

// ---------------------------------------------------------------------------
// Captura rápida
// ---------------------------------------------------------------------------

function openCapture() {
  $('#capture-modal').hidden = false;
  const ta = $('#capture-text');
  setTimeout(() => ta.focus(), 30);
}

function closeCapture() {
  $('#capture-modal').hidden = true;
}

async function submitCapture(e) {
  e?.preventDefault();
  const ta = $('#capture-text');
  const text = ta.value.trim();
  if (!text) return;
  const btn = $('#capture-submit');
  btn.disabled = true;
  try {
    const res = await api('/captures', { method: 'POST', body: { text } });
    ta.value = '';
    closeCapture();
    toast('⏳ Procesando captura…');
    pollCapture(res.captureId);
  } catch (err) {
    toastError(err);
  } finally {
    btn.disabled = false;
  }
}

async function pollCapture(id, attempt = 0) {
  if (attempt > 45) {
    toast('⏳ Sigue procesando; aparecerá en breve.');
    return;
  }
  await new Promise((r) => setTimeout(r, attempt < 5 ? 1000 : 2000));
  try {
    const data = await api(`/captures/${id}`);
    const st = data.capture.status;
    if (st === 'processed' || (st === 'failed' && data.items.length)) {
      const titles = data.items.map((i) => i.title);
      const first = data.items[0];
      toast(
        titles.length ? `✅ Guardado: ${truncate(titles.join(' · '), 80)}` : '✅ Guardado',
        first ? { label: 'Ver', run: () => openDrawer(first.id) } : undefined,
      );
      scheduleCountsRefresh();
      rerender();
      return;
    }
    if (st === 'failed') {
      toast(`⚠️ No se pudo procesar${data.capture.error_message ? `: ${truncate(data.capture.error_message, 60)}` : ''}`);
      return;
    }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
  }
  pollCapture(id, attempt + 1);
}

// ---------------------------------------------------------------------------
// Overview, contadores, silencio, tema
// ---------------------------------------------------------------------------

function applyOverview(data) {
  state.timezone = data.timezone || state.timezone;
  state.projects = data.projects ?? state.projects;
  state.mutedUntil = data.mutedUntil;
  if (state.scope === 'all') setReviewCount(data.stats.needsReview);
  paintSilence();
}

function setReviewCount(n) {
  if (n === null || n === undefined) return;
  for (const el of $$('[data-review-count]')) {
    el.textContent = n > 99 ? '99+' : String(n);
    el.hidden = n === 0;
  }
}

let countsTimer = null;
function scheduleCountsRefresh() {
  clearTimeout(countsTimer);
  countsTimer = setTimeout(async () => {
    try {
      const data = await api('/overview');
      state.timezone = data.timezone;
      state.mutedUntil = data.mutedUntil;
      setReviewCount(data.stats.needsReview);
      paintSilence();
    } catch {
      /* best-effort */
    }
  }, 400);
}

async function loadProjects() {
  const data = await api('/projects');
  state.projects = data.projects;
}

function paintSilence() {
  const muted = state.mutedUntil && new Date(state.mutedUntil).getTime() > Date.now();
  const btn = $('#silence-btn');
  btn.textContent = muted ? '🔕' : '🔔';
  btn.title = muted ? `Silenciado hasta ${formatWhen(state.mutedUntil)}` : 'Silenciar avisos';
  $('#silence-status').textContent = muted ? `Silenciado hasta ${formatWhen(state.mutedUntil)}` : 'Avisos activos';
}

function toggleSilenceMenu(force) {
  const menu = $('#silence-menu');
  const open = force ?? menu.hidden;
  menu.hidden = !open;
  $('#silence-btn').setAttribute('aria-expanded', String(open));
}

async function setSilence(hours) {
  toggleSilenceMenu(false);
  try {
    const res = await api('/silence', { method: 'POST', body: { hours } });
    state.mutedUntil = res.mutedUntil;
    paintSilence();
    toast(res.mutedUntil ? `🔕 Silencio hasta ${formatWhen(res.mutedUntil)}` : '🔔 Avisos reactivados');
  } catch (err) {
    toastError(err);
  }
}

const THEMES = ['auto', 'dark', 'light'];
function applyTheme(theme) {
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  const btn = $('#theme-btn');
  btn.textContent = theme === 'dark' ? '☾' : theme === 'light' ? '☀' : '◐';
  btn.title = `Tema: ${theme === 'auto' ? 'automático' : theme === 'dark' ? 'oscuro' : 'claro'}`;
  const dark = theme === 'dark' || (theme === 'auto' && !matchMedia('(prefers-color-scheme: light)').matches);
  $('meta[name="theme-color"]').setAttribute('content', dark ? '#0f1115' : '#fbfbfc');
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

function currentViewFromHash() {
  const v = location.hash.replace(/^#/, '');
  return v in VIEWS ? v : 'hoy';
}

async function rerender(keepFocus = false) {
  const view = state.view;
  const root = $('#view');
  const token = ++state.renderToken;
  // El grafo tiene rAF y observers propios: se liberan antes de cualquier re-render.
  destroyGraph();
  if (!root.childElementCount) root.append(h('div', { class: 'loading', text: 'Cargando…' }));
  try {
    await VIEWS[view].render(root, token);
    if (keepFocus && view === 'buscar') $('#search-input')?.focus();
  } catch (err) {
    if (token !== state.renderToken) return;
    if (err instanceof ApiError && err.status === 401) return;
    clear(root).append(h('div', { class: 'error-box', text: `⚠️ ${err.message}` }));
  }
}

function navigate() {
  state.view = currentViewFromHash();
  $('#view-title').textContent = VIEWS[state.view].title;
  document.title = `${VIEWS[state.view].title} · Silo`;
  for (const a of $$('[data-view]')) {
    if (a.dataset.view === state.view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  $('#view').classList.toggle('view-wide', state.view === 'mapa');
  clear($('#view'));
  rerender();
}

function setScope(scope) {
  state.scope = scope;
  store.set('silo.scope', scope);
  for (const b of $$('#scope-filter button')) b.setAttribute('aria-pressed', String(b.dataset.scope === scope));
  rerender();
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

function showLogin(message) {
  const mode = state.auth?.mode;
  $('#app').hidden = true;
  $('#login').hidden = false;
  const fields = $('#login-fields');
  if (mode === 'token') {
    fields.hidden = false;
    $('#login-msg').textContent = message || 'Ingresá tu token de acceso.';
    setTimeout(() => $('#login-token').focus(), 30);
  } else if (mode === 'cloudflare') {
    fields.hidden = true;
    $('#login-msg').textContent = 'Tu sesión de Cloudflare Access no es válida o expiró. Recargá la página para volver a iniciar sesión.';
  } else {
    fields.hidden = true;
    $('#login-msg').textContent = message || 'La Web App está desactivada en este servidor.';
  }
}

async function login(e) {
  e.preventDefault();
  const input = $('#login-token');
  const err = $('#login-error');
  err.hidden = true;
  try {
    await api('/auth/login', { method: 'POST', body: { token: input.value } });
    input.value = '';
    await boot();
  } catch (ex) {
    err.textContent = ex.status === 401 ? 'Token incorrecto.' : ex.message;
    err.hidden = false;
  }
}

async function logout() {
  try {
    await api('/auth/logout', { method: 'POST' });
  } finally {
    state.auth = { ...state.auth, authenticated: false };
    showLogin();
  }
}

async function boot() {
  try {
    state.auth = await api('/auth/status');
  } catch (err) {
    showLogin(err.status === 404 ? undefined : err.message);
    return;
  }
  if (!state.auth.authenticated) {
    showLogin();
    return;
  }
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#who').textContent = state.auth.email ?? '';
  $('#logout-btn').hidden = state.auth.mode !== 'token';
  for (const b of $$('#scope-filter button')) b.setAttribute('aria-pressed', String(b.dataset.scope === state.scope));
  loadProjects().catch(() => undefined);
  scheduleCountsRefresh();
  navigate();
}

// ---------------------------------------------------------------------------
// Eventos globales
// ---------------------------------------------------------------------------

function isTyping(target) {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

function wire() {
  window.addEventListener('hashchange', () => {
    if (state.auth?.authenticated) navigate();
  });
  $('#login-form').addEventListener('submit', login);
  $('#logout-btn').addEventListener('click', logout);
  $('#capture-form').addEventListener('submit', submitCapture);
  $('#capture-text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submitCapture(e);
  });
  for (const b of $$('[data-action="capture"]')) b.addEventListener('click', openCapture);
  for (const b of $$('#scope-filter button')) b.addEventListener('click', () => setScope(b.dataset.scope));
  document.addEventListener('click', (e) => {
    const close = e.target instanceof Element ? e.target.closest('[data-close]') : null;
    if (close?.dataset.close === 'drawer') closeDrawer();
    if (close?.dataset.close === 'capture') closeCapture();
    if (!(e.target instanceof Element) || !e.target.closest('.menu-wrap')) toggleSilenceMenu(false);
  });
  $('#silence-btn').addEventListener('click', () => toggleSilenceMenu());
  for (const b of $$('#silence-menu [data-hours]')) b.addEventListener('click', () => setSilence(Number(b.dataset.hours)));

  let theme = store.get('silo.theme', 'auto');
  applyTheme(theme);
  $('#theme-btn').addEventListener('click', () => {
    theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    store.set('silo.theme', theme);
    applyTheme(theme);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#capture-modal').hidden) return closeCapture();
      if (!$('#drawer').hidden) return closeDrawer();
      if (!$('#silence-menu').hidden) return toggleSilenceMenu(false);
      if (isTyping(e.target)) e.target.blur();
      return;
    }
    if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!state.auth?.authenticated || !$('#capture-modal').hidden) return;
    if (/^[1-5]$/.test(e.key)) {
      e.preventDefault();
      location.hash = `#${VIEW_KEYS[Number(e.key) - 1]}`;
    } else if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      openCapture();
    } else if (e.key === '/') {
      e.preventDefault();
      if (state.view !== 'buscar') location.hash = '#buscar';
      setTimeout(() => $('#search-input')?.focus(), 60);
    }
  });

  // Al volver a la pestaña, refrescamos (los ítems pueden haber cambiado desde Telegram).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.auth?.authenticated && $('#drawer').hidden && state.view !== 'buscar' && state.view !== 'mapa') rerender();
  });
}

wire();
boot();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => undefined));
}
