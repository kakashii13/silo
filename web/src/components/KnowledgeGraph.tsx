// Mapa / grafo de conocimiento. Canvas 2D escalado por devicePixelRatio + simulación de fuerzas
// liviana que se detiene sola al converger (0 % CPU en reposo). Se carga con React.lazy.
import { Crosshair, ExternalLink, Focus, Maximize2, Minus, Network, Plus, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, qs } from '../lib/api';
import { KIND_LABELS, SCOPE_LABELS } from '../lib/format';
import { openItem } from '../lib/router';
import type { GraphEdge, GraphEdgeKind, GraphNode, KnowledgeGraph as GraphData } from '../lib/types';
import { useToast } from './Toast';
import { Badge, Button, cx, Empty, IconButton, Pill } from './ui';

// ---------------------------------------------------------------------------
// Preferencias (sobreviven a cambiar de vista, no a recargar)
// ---------------------------------------------------------------------------

type GroupKey = 'manual' | 'semantic' | 'entity' | 'project';
const EDGE_GROUPS: Array<[GroupKey, string, GraphEdgeKind[]]> = [
  ['manual', 'Manuales', ['manual']],
  ['semantic', 'Semánticos', ['semantic']],
  ['entity', 'Tags/Personas', ['tag', 'person']],
  ['project', 'Proyecto', ['project']],
];
const prefs = {
  projectId: '',
  includeDone: false,
  groups: { manual: true, semantic: true, entity: true, project: true } as Record<GroupKey, boolean>,
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ---------------------------------------------------------------------------
// Colores desde los tokens CSS (siguen al tema claro/oscuro)
// ---------------------------------------------------------------------------

type Colors = Record<'bg' | 'bgElev' | 'border' | 'text' | 'text2' | 'text3' | 'accent' | 'warn' | 'danger' | 'work' | 'personal' | 'font', string>;

function readColors(): Colors {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    bg: v('--bg', '#0b0e15'),
    bgElev: v('--bg-elev', '#121215'),
    border: v('--border-strong', '#3a3a44'),
    text: v('--text', '#f4f4f6'),
    text2: v('--text-2', '#b4b6be'),
    text3: v('--text-3', '#838691'),
    accent: v('--accent', '#22c55e'),
    warn: v('--warn', '#e5b84b'),
    danger: v('--danger', '#f87171'),
    work: v('--work', '#60a5fa'),
    personal: v('--personal', '#94a3b8'),
    font: v('--font', "'Inter', ui-sans-serif, system-ui, sans-serif"),
  };
}

// ---------------------------------------------------------------------------
// Simulación de fuerzas (Coulomb + Hooke + gravedad + amortiguación)
// ---------------------------------------------------------------------------

type SimNode = { id: string; data: GraphNode; x: number; y: number; vx: number; vy: number; r: number; fixed: boolean };

class Simulation {
  nodes: SimNode[] = [];
  active: SimNode[] = [];
  edges: GraphEdge[] = [];
  byId = new Map<string, SimNode>();
  alpha = 0;
  ticks = 0;

  setGraph(active: SimNode[], edges: GraphEdge[]): void {
    this.active = active;
    this.edges = edges;
    this.byId = new Map(this.nodes.map((n) => [n.id, n]));
  }
  reheat(a: number): void {
    this.alpha = Math.max(this.alpha, a);
  }
  warmup(n: number): void {
    for (let i = 0; i < n && this.alpha > 0.02; i++) this.step();
  }
  /** Un paso; devuelve false cuando convergió (el loop se detiene). */
  step(): boolean {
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
      const a = nodes[i]!;
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j]!;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 0.01) {
          dx = (Math.random() - 0.5) * 0.5;
          dy = (Math.random() - 0.5) * 0.5;
          d2 = dx * dx + dy * dy + 0.01;
        }
        if (d2 > 250_000) continue;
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
    // Resortes: más peso ⇒ más corto y más rígido.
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
    if (energy / nodes.length < 0.002 || this.alpha < 0.005) {
      this.alpha = 0;
      return false;
    }
    return true;
  }
}

// ---------------------------------------------------------------------------
// Motor de dibujo e interacción
// ---------------------------------------------------------------------------

type EngineEvents = { onSelect: (node: GraphNode | null) => void; onFocusChange: (id: string | null) => void };

class GraphEngine {
  private ctx: CanvasRenderingContext2D;
  private sim = new Simulation();
  private view = { k: 1, tx: 0, ty: 0, w: 0, h: 0, dpr: 1 };
  private colors = readColors();
  private graph: GraphData = { nodes: [], edges: [], projects: [] };
  private nodeById = new Map<string, GraphNode>();
  private visibleEdges: GraphEdge[] = [];
  private visibleIds = new Set<string>();
  neighbors = new Map<string, Set<string>>();
  private hoverId: string | null = null;
  selectedId: string | null = null;
  focusId: string | null = null;
  private query = '';
  private userMoved = false;
  private drawQueued = false;
  private raf = 0;
  private pointers = new Map<number, [number, number]>();
  private dragging: { node?: SimNode; pan?: true; last: [number, number] } | null = null;
  private downAt: [number, number] | null = null;
  private moved = 0;
  private pinch: { dist: number; k: number } | null = null;
  private destroyed = false;
  private cleanups: Array<() => void> = [];

  constructor(
    private canvas: HTMLCanvasElement,
    private stage: HTMLElement,
    private events: EngineEvents,
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D no disponible');
    this.ctx = ctx;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      canvas.addEventListener(type, fn as EventListener, opts);
      this.cleanups.push(() => canvas.removeEventListener(type, fn as EventListener, opts));
    };
    on('pointerdown', (e) => this.onPointerDown(e));
    on('pointermove', (e) => this.onPointerMove(e));
    on('pointerup', (e) => this.onPointerUp(e));
    on('pointercancel', (e) => this.onPointerUp(e));
    on('pointerleave', () => this.onLeave());
    on('wheel', (e) => this.onWheel(e), { passive: false });

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(stage);
    this.cleanups.push(() => ro.disconnect());
    const refreshColors = () => {
      this.colors = readColors();
      this.requestDraw();
    };
    const mo = new MutationObserver(refreshColors);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    this.cleanups.push(() => mo.disconnect());
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const fn of this.cleanups) fn();
  }

  // ---------------- Datos
  private edgeVisible(e: GraphEdge): boolean {
    for (const [key, , kinds] of EDGE_GROUPS) if (kinds.includes(e.kind)) return prefs.groups[key];
    return true;
  }

  recompute(): void {
    const shown = this.graph.edges.filter((e) => this.edgeVisible(e));
    this.neighbors = new Map(this.graph.nodes.map((n) => [n.id, new Set<string>()]));
    for (const e of shown) {
      this.neighbors.get(e.source)?.add(e.target);
      this.neighbors.get(e.target)?.add(e.source);
    }
    if (this.focusId && this.nodeById.has(this.focusId)) {
      this.visibleIds = new Set([this.focusId, ...(this.neighbors.get(this.focusId) ?? [])]);
    } else {
      this.focusId = null;
      this.visibleIds = new Set(this.graph.nodes.map((n) => n.id));
    }
    this.visibleEdges = shown.filter((e) => this.visibleIds.has(e.source) && this.visibleIds.has(e.target));
    this.sim.setGraph(
      this.sim.nodes.filter((n) => this.visibleIds.has(n.id)),
      this.visibleEdges,
    );
  }

  setData(graph: GraphData): void {
    this.graph = graph;
    const prev = new Map(this.sim.nodes.map((n) => [n.id, n]));
    this.nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    if (this.selectedId && !this.nodeById.has(this.selectedId)) {
      this.selectedId = null;
      this.events.onSelect(null);
    }
    if (this.focusId && !this.nodeById.has(this.focusId)) {
      this.focusId = null;
      this.events.onFocusChange(null);
    }
    this.sim.nodes = graph.nodes.map((n, i) => {
      const old = prev.get(n.id);
      const angle = i * 2.399963; // ángulo áureo: distribución estable y determinista
      const rad = 18 * Math.sqrt(i + 1);
      return { id: n.id, data: n, x: old?.x ?? Math.cos(angle) * rad, y: old?.y ?? Math.sin(angle) * rad, vx: 0, vy: 0, r: clamp(5 + Math.sqrt(n.degree) * 2.2, 5, 16), fixed: false };
    });
    this.recompute();
    this.resize();
    this.sim.ticks = 0;
    this.sim.reheat(1);
    this.sim.warmup(prev.size ? 40 : 160);
    if (!this.userMoved) this.fit();
    this.start();
  }

  setGroupsChanged(): void {
    this.recompute();
    this.sim.reheat(0.5);
    this.start();
  }

  setQuery(q: string): void {
    this.query = q.trim().toLowerCase();
    this.requestDraw();
  }

  resetUserMoved(): void {
    this.userMoved = false;
  }

  toggleFocus(id: string): void {
    this.focusId = this.focusId === id ? null : id;
    this.events.onFocusChange(this.focusId);
    this.recompute();
    this.sim.reheat(0.6);
    this.userMoved = false;
    this.fit();
    this.start();
  }

  select(id: string | null): void {
    this.selectedId = id;
    this.events.onSelect(id ? (this.nodeById.get(id) ?? null) : null);
    this.requestDraw();
  }

  selectFirstMatch(): void {
    const hit = this.sim.nodes.find((n) => this.visibleIds.has(n.id) && this.matches(n));
    if (!hit) return;
    this.select(hit.id);
    this.view.tx = this.view.w / 2 - hit.x * this.view.k;
    this.view.ty = this.view.h / 2 - hit.y * this.view.k;
    this.userMoved = true;
    this.requestDraw();
  }

  connections(id: string): number {
    return this.neighbors.get(id)?.size ?? 0;
  }

  // ---------------- Loop
  private start(): void {
    if (this.raf || this.destroyed) return;
    this.raf = requestAnimationFrame(() => this.frame());
  }

  private frame(): void {
    this.raf = 0;
    if (this.destroyed) return;
    const moving = this.sim.step();
    if (moving && !this.userMoved && this.sim.ticks < 260 && this.sim.ticks % 20 === 0) this.fit();
    this.draw();
    if (moving || this.dragging) this.raf = requestAnimationFrame(() => this.frame());
  }

  private requestDraw(): void {
    if (this.raf || this.drawQueued || this.destroyed) return;
    this.drawQueued = true;
    requestAnimationFrame(() => {
      this.drawQueued = false;
      if (!this.destroyed && !this.raf) this.draw();
    });
  }

  // ---------------- Dibujo
  private toScreen(n: SimNode): [number, number] {
    return [n.x * this.view.k + this.view.tx, n.y * this.view.k + this.view.ty];
  }

  private matches(n: SimNode): boolean {
    const q = this.query;
    if (!q) return false;
    const d = n.data;
    return d.title.toLowerCase().includes(q) || d.tags.some((t) => t.toLowerCase().includes(q)) || d.people.some((p) => p.toLowerCase().includes(q));
  }

  private edgeStyle(kind: GraphEdgeKind): { color: string; width: number; alpha: number; dash?: number[] } {
    const c = this.colors;
    switch (kind) {
      case 'manual':
        return { color: c.warn, width: 2.2, alpha: 0.9 };
      case 'semantic':
        return { color: c.accent, width: 1.4, alpha: 0.65 };
      case 'person':
      case 'tag':
        return { color: c.text3, width: 1, alpha: 0.45, dash: [3, 4] };
      default:
        return { color: c.border, width: 1, alpha: 0.7, dash: [1, 4] };
    }
  }

  draw(): void {
    const { ctx, colors } = this;
    const { w, h, dpr, k } = this.view;
    if (!w) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const active = this.selectedId ?? this.hoverId;
    const hi = active ? new Set([active, ...(this.neighbors.get(active) ?? [])]) : null;
    const anyMatch = this.query ? this.sim.nodes.some((n) => this.matches(n)) : false;

    ctx.lineCap = 'round';
    for (const e of this.visibleEdges) {
      const a = this.sim.byId.get(e.source);
      const b = this.sim.byId.get(e.target);
      if (!a || !b) continue;
      const lit = hi ? e.source === active || e.target === active : true;
      const st = this.edgeStyle(e.kind);
      ctx.globalAlpha = hi ? (lit ? 0.95 : 0.06) : anyMatch ? 0.18 : st.alpha;
      ctx.strokeStyle = st.color;
      ctx.lineWidth = Math.max(0.6, st.width * (lit && hi ? 1.5 : 1) * Math.sqrt(k));
      ctx.setLineDash(st.dash ? st.dash.map((d) => d * Math.sqrt(k)) : []);
      const [ax, ay] = this.toScreen(a);
      const [bx, by] = this.toScreen(b);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      if (e.kind === 'manual' && e.relation && e.relation !== 'related') this.drawArrow(ax, ay, bx, by, b.r * k, st.color);
      if (hi && lit && e.label && k > 0.55) {
        ctx.setLineDash([]);
        ctx.globalAlpha = 0.9;
        this.drawPillLabel(truncate(e.label, 28), (ax + bx) / 2, (ay + by) / 2, 10.5, colors.text2);
      }
    }
    ctx.setLineDash([]);

    const labelAll = k >= 1.15;
    for (const n of this.sim.nodes) {
      if (!this.visibleIds.has(n.id)) continue;
      const [x, y] = this.toScreen(n);
      const r = n.r * Math.max(0.6, Math.sqrt(k));
      if (x < -40 || y < -40 || x > w + 40 || y > h + 40) continue;
      const d = n.data;
      const isMatch = anyMatch && this.matches(n);
      const dim = hi ? !hi.has(n.id) : anyMatch && !isMatch;
      ctx.globalAlpha = dim ? 0.15 : d.status === 'done' ? 0.5 : 1;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = d.scope === 'work' ? colors.work : colors.personal;
      ctx.fill();
      ctx.lineWidth = n.id === active ? 3 : 1.5;
      ctx.strokeStyle = n.id === active ? colors.text : d.priority === 'high' ? colors.danger : colors.bg;
      ctx.stroke();
      if (isMatch || n.id === this.focusId) {
        ctx.beginPath();
        ctx.arc(x, y, r + 4, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = isMatch ? colors.warn : colors.accent;
        ctx.stroke();
      }
      const showLabel = !dim && (labelAll || (hi && hi.has(n.id)) || isMatch || (k >= 0.8 && d.degree >= 4));
      if (showLabel) {
        ctx.globalAlpha = 1;
        this.drawText(truncate(d.title, n.id === active ? 60 : 30), x, y + r + 12, n.id === active ? 12.5 : 11.5, n.id === active);
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawArrow(ax: number, ay: number, bx: number, by: number, offset: number, color: string): void {
    const { ctx } = this;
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

  private drawText(text: string, x: number, y: number, size: number, bold: boolean): void {
    const { ctx, colors } = this;
    ctx.font = `${bold ? 600 : 500} ${size}px ${colors.font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = colors.bg;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = colors.text;
    ctx.fillText(text, x, y);
  }

  private drawPillLabel(text: string, x: number, y: number, size: number, color: string): void {
    const { ctx, colors } = this;
    ctx.font = `500 ${size}px ${colors.font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = colors.bgElev;
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const rx = x - tw / 2 - 6;
    const ry = y - size / 2 - 4;
    const rw = tw + 12;
    const rh = size + 8;
    const r = 7;
    ctx.moveTo(rx + r, ry);
    ctx.arcTo(rx + rw, ry, rx + rw, ry + rh, r);
    ctx.arcTo(rx + rw, ry + rh, rx, ry + rh, r);
    ctx.arcTo(rx, ry + rh, rx, ry, r);
    ctx.arcTo(rx, ry, rx + rw, ry, r);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fillText(text, x, y + 0.5);
  }

  // ---------------- Tamaño, zoom y encuadre
  resize(): void {
    const rect = this.stage.getBoundingClientRect();
    const w = Math.max(200, Math.round(rect.width));
    const h = Math.max(240, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const v = this.view;
    if (w === v.w && h === v.h && dpr === v.dpr) return;
    if (v.w === 0) {
      v.tx = w / 2;
      v.ty = h / 2;
    } else {
      v.tx += (w - v.w) / 2;
      v.ty += (h - v.h) / 2;
    }
    Object.assign(v, { w, h, dpr });
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.requestDraw();
  }

  fit(): void {
    const nodes = this.sim.nodes.filter((n) => this.visibleIds.has(n.id));
    if (!nodes.length || !this.view.w) return;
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
    const k = clamp(Math.min((this.view.w - pad * 2) / Math.max(1, maxX - minX), (this.view.h - pad * 2) / Math.max(1, maxY - minY)), 0.25, 2.2);
    this.view.k = k;
    this.view.tx = this.view.w / 2 - ((minX + maxX) / 2) * k;
    this.view.ty = this.view.h / 2 - ((minY + maxY) / 2) * k;
    this.requestDraw();
  }

  zoomAt(factor: number, sx = this.view.w / 2, sy = this.view.h / 2): void {
    const k = clamp(this.view.k * factor, 0.15, 5);
    const f = k / this.view.k;
    this.view.tx = sx - (sx - this.view.tx) * f;
    this.view.ty = sy - (sy - this.view.ty) * f;
    this.view.k = k;
    this.userMoved = true;
    this.requestDraw();
  }

  // ---------------- Hit-test e interacción
  private localPoint(e: { clientX: number; clientY: number }): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  private nodeAt(sx: number, sy: number): SimNode | null {
    const { view } = this;
    const wx = (sx - view.tx) / view.k;
    const wy = (sy - view.ty) / view.k;
    let best: SimNode | null = null;
    let bestD = Infinity;
    const slop = 6 / view.k;
    for (const n of this.sim.nodes) {
      if (!this.visibleIds.has(n.id)) continue;
      const d = Math.hypot(n.x - wx, n.y - wy);
      const radius = (n.r * Math.max(0.6, Math.sqrt(view.k))) / view.k;
      if (d <= radius + slop && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    return best;
  }

  private onPointerDown(e: PointerEvent): void {
    this.canvas.setPointerCapture?.(e.pointerId);
    const p = this.localPoint(e);
    this.pointers.set(e.pointerId, p);
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()] as [[number, number], [number, number]];
      this.pinch = { dist: Math.hypot(a[0] - b[0], a[1] - b[1]), k: this.view.k };
      if (this.dragging?.node) this.dragging.node.fixed = false;
      this.dragging = null;
      return;
    }
    this.downAt = p;
    this.moved = 0;
    const n = this.nodeAt(p[0], p[1]);
    this.dragging = n ? { node: n, last: p } : { pan: true, last: p };
    if (n) n.fixed = true;
    this.canvas.style.cursor = 'grabbing';
  }

  private onPointerMove(e: PointerEvent): void {
    const p = this.localPoint(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
    if (this.pinch && this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()] as [[number, number], [number, number]];
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const target = clamp(this.pinch.k * (dist / Math.max(1, this.pinch.dist)), 0.15, 5);
      this.zoomAt(target / this.view.k, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      return;
    }
    const drag = this.dragging;
    if (!drag) {
      if (e.pointerType === 'mouse') {
        const n = this.nodeAt(p[0], p[1]);
        const id = n?.id ?? null;
        this.canvas.style.cursor = n ? 'pointer' : 'grab';
        if (id !== this.hoverId) {
          this.hoverId = id;
          this.requestDraw();
        }
      }
      return;
    }
    const dx = p[0] - drag.last[0];
    const dy = p[1] - drag.last[1];
    drag.last = p;
    this.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.node) {
      if (this.moved < 3) return;
      drag.node.x = (p[0] - this.view.tx) / this.view.k;
      drag.node.y = (p[1] - this.view.ty) / this.view.k;
      drag.node.vx = 0;
      drag.node.vy = 0;
      this.sim.reheat(0.25);
      this.start();
    } else {
      this.view.tx += dx;
      this.view.ty += dy;
      this.userMoved = true;
      this.requestDraw();
    }
  }

  private onPointerUp(e: PointerEvent): void {
    this.pointers.delete(e.pointerId);
    this.canvas.style.cursor = 'grab';
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      this.dragging = null;
      return;
    }
    const d = this.dragging;
    this.dragging = null;
    if (!d) return;
    if (d.node) {
      d.node.fixed = false;
      if (this.moved < 6) this.select(d.node.id);
      else {
        this.userMoved = true;
        this.sim.reheat(0.15);
        this.start();
      }
    } else if (this.moved < 6 && this.downAt) {
      this.select(null);
    }
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const [sx, sy] = this.localPoint(e);
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.zoomAt(Math.exp(-delta * 0.0015), sx, sy);
  }

  private onLeave(): void {
    if (this.hoverId) {
      this.hoverId = null;
      this.requestDraw();
    }
  }
}

// ---------------------------------------------------------------------------
// Componente React
// ---------------------------------------------------------------------------

/** `lockedProjectId`: el mapa queda fijo en ese proyecto (Hub de proyecto) y se oculta el selector. */
export default function KnowledgeGraph({ scope, lockedProjectId }: { scope: string; lockedProjectId?: string }) {
  const { toastError } = useToast();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<GraphEngine | null>(null);
  const [data, setData] = useState<GraphData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedProjectId, setProjectId] = useState(prefs.projectId);
  const projectId = lockedProjectId ?? selectedProjectId;
  const [includeDone, setIncludeDone] = useState(prefs.includeDone);
  const [groups, setGroups] = useState({ ...prefs.groups });
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);

  useEffect(() => {
    if (!canvasRef.current || !stageRef.current) return;
    const engine = new GraphEngine(canvasRef.current, stageRef.current, { onSelect: setSelected, onFocusChange: setFocusId });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api<GraphData>(`/graph${qs({ scope, projectId, includeDone: includeDone ? 'true' : '', limit: 150 })}`)
      .then((g) => {
        if (!alive) return;
        if (!lockedProjectId && projectId && !g.projects.some((p) => p.id === projectId)) {
          prefs.projectId = '';
          setProjectId('');
        }
        setData(g);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : 'No se pudo cargar el mapa');
        toastError(err);
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [scope, projectId, lockedProjectId, includeDone, toastError]);

  const showCanvas = Boolean(data && data.nodes.length >= 2);

  useEffect(() => {
    if (data && showCanvas) engineRef.current?.setData(data);
  }, [data, showCanvas]);

  const onGroup = useCallback((key: GroupKey) => {
    prefs.groups[key] = !prefs.groups[key];
    setGroups({ ...prefs.groups });
    engineRef.current?.setGroupsChanged();
  }, []);

  const project = selected?.project_id ? data?.projects.find((p) => p.id === selected.project_id) : null;
  const conn = selected ? (engineRef.current?.connections(selected.id) ?? 0) : 0;

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {lockedProjectId ? null : (
        <select
          className="input min-w-0 flex-1 sm:w-auto sm:max-w-[14rem] sm:flex-none"
          aria-label="Proyecto"
          value={projectId}
          onChange={(e) => {
            prefs.projectId = e.target.value;
            setProjectId(e.target.value);
            setFocusId(null);
            engineRef.current?.select(null);
            engineRef.current?.resetUserMoved();
          }}
        >
          <option value="">Todos los proyectos</option>
          {(data?.projects ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {SCOPE_LABELS[p.scope]}
            </option>
          ))}
        </select>
        )}
        <div role="group" aria-label="Conexiones visibles" className="scroll-x max-w-full max-sm:order-last max-sm:basis-full">
          {EDGE_GROUPS.map(([key, label]) => (
            <Pill key={key} active={groups[key]} onClick={() => onGroup(key)}>
              {label}
            </Pill>
          ))}
          <Pill
            active={includeDone}
            onClick={() => {
              prefs.includeDone = !includeDone;
              setIncludeDone(!includeDone);
            }}
          >
            Hechos
          </Pill>
        </div>
        <div className="relative min-w-0 flex-1 sm:ml-auto sm:max-w-56">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-3" aria-hidden />
          <input
            type="search"
            className="input pl-8"
            placeholder="Resaltar…"
            aria-label="Buscar en el mapa"
            autoComplete="off"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              engineRef.current?.setQuery(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                engineRef.current?.selectFirstMatch();
              }
            }}
          />
        </div>
      </div>

      <div ref={stageRef} className="relative min-h-[420px] flex-1 overflow-hidden rounded-2xl border border-line bg-surface">
        <canvas ref={canvasRef} className={cx('absolute inset-0 touch-none', !showCanvas && 'invisible')} style={{ cursor: 'grab' }} role="img" aria-label="Mapa de ítems y sus conexiones" data-testid="graph-canvas" />
        {!showCanvas ? (
          <div className="absolute inset-0 grid place-items-center p-6">
            {error ? (
              <Empty icon={Network} title="No se pudo cargar el mapa">
                {error}
              </Empty>
            ) : loading && !data ? (
              <span className="text-sm text-fg-3">Cargando mapa…</span>
            ) : (
              <Empty icon={Network} title={data?.nodes.length ? 'Sólo hay un ítem con estos filtros' : 'No hay ítems para mostrar'}>
                Capturá más cosas para ver conexiones.
              </Empty>
            )}
          </div>
        ) : null}
        {showCanvas ? (
          <>
            <div className="absolute top-3 right-3 flex flex-col gap-1 rounded-xl border border-line bg-surface/90 p-1 shadow-pop backdrop-blur">
              <IconButton size="sm" icon={Plus} label="Acercar" onClick={() => engineRef.current?.zoomAt(1.3)} />
              <IconButton size="sm" icon={Minus} label="Alejar" onClick={() => engineRef.current?.zoomAt(1 / 1.3)} />
              <IconButton
                size="sm"
                icon={Maximize2}
                label="Centrar"
                onClick={() => {
                  engineRef.current?.resetUserMoved();
                  engineRef.current?.fit();
                }}
              />
            </div>
            <div className="pointer-events-none absolute bottom-3 left-3 hidden flex-wrap gap-x-3 gap-y-1 rounded-lg border border-line bg-surface/90 px-2.5 py-1.5 text-[0.72rem] text-fg-3 backdrop-blur sm:flex" aria-label="Leyenda">
              <span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-full bg-work" />Trabajo</span>
              <span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-full bg-personal" />Personal</span>
              <span className="inline-flex items-center gap-1.5"><i className="h-0.5 w-3.5 rounded bg-warn" />Manual</span>
              <span className="inline-flex items-center gap-1.5"><i className="h-0.5 w-3.5 rounded bg-accent" />Semántico</span>
              <span className="inline-flex items-center gap-1.5"><i className="h-0 w-3.5 border-t border-dashed border-fg-3" />Tag/Persona</span>
            </div>
          </>
        ) : null}
        {selected ? (
          <div className="absolute inset-x-3 bottom-3 flex flex-col gap-3 rounded-xl border border-line bg-surface/95 p-3 shadow-pop backdrop-blur sm:right-auto sm:left-1/2 sm:w-[min(36rem,calc(100%-1.5rem))] sm:-translate-x-1/2 sm:flex-row sm:items-center" data-testid="graph-bar">
            <div className="min-w-0 flex-1">
              <strong className="block truncate text-[0.92rem]">{selected.title}</strong>
              <div className="mt-1 flex flex-wrap gap-1">
                <Badge>{KIND_LABELS[selected.kind]}</Badge>
                <Badge tone={selected.scope}>{SCOPE_LABELS[selected.scope]}</Badge>
                {project ? <Badge>{project.name}</Badge> : null}
                {selected.status === 'done' ? <Badge tone="ok">Hecho</Badge> : null}
                <Badge>
                  {conn} {conn === 1 ? 'conexión' : 'conexiones'}
                </Badge>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button size="sm" variant="primary" icon={ExternalLink} onClick={() => openItem(selected.id)}>
                Abrir detalle
              </Button>
              <Button size="sm" icon={focusId === selected.id ? Crosshair : Focus} aria-pressed={focusId === selected.id} onClick={() => engineRef.current?.toggleFocus(selected.id)}>
                {focusId === selected.id ? 'Ver todo' : 'Enfocar'}
              </Button>
              <IconButton size="sm" icon={X} label="Cerrar" onClick={() => engineRef.current?.select(null)} />
            </div>
          </div>
        ) : null}
      </div>
      <div className="text-[0.78rem] text-fg-3" aria-live="polite">
        {loading ? 'Cargando mapa…' : data ? `${data.nodes.length} ítems · ${data.edges.length} conexiones` : ''}
      </div>
    </div>
  );
}
