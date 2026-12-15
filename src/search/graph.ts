// Relacionados automáticos y grafo de conocimiento.
// Módulo puro sobre el Store: combina vínculos manuales (item_links), vecinos semánticos por
// embeddings ya guardados (pgvector, sin llamar a la IA) y coincidencias de entidades
// (personas, tags, proyecto). No tiene efectos secundarios.
import type { Item, ItemLink, Kind, LinkRelation, Priority, Scope, Store } from '../domain.js';

export type RelatedReason = 'manual' | 'semantic' | 'shared_person' | 'shared_tag' | 'project';

export type RelatedItem = {
  item: Item;
  reason: RelatedReason;
  score: number;
  detail: string | null;
  /** Sólo para reason 'manual'. */
  relation?: LinkRelation;
  note?: string | null;
  /** Sólo para reason 'manual': 'out' si el ítem consultado es el origen del vínculo. */
  direction?: 'out' | 'in';
};

export type GraphEdgeKind = 'manual' | 'semantic' | 'person' | 'tag' | 'project';

export type GraphNode = {
  id: string;
  title: string;
  kind: Kind;
  scope: Scope;
  status: Item['status'];
  priority: Priority;
  project_id: string | null;
  tags: string[];
  people: string[];
  degree: number;
};

export type GraphEdge = {
  source: string;
  target: string;
  kind: GraphEdgeKind;
  weight: number;
  label: string | null;
  relation?: LinkRelation;
};

export type KnowledgeGraph = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  projects: Array<{ id: string; name: string; scope: Scope }>;
};

const REASON_PRIORITY: Record<RelatedReason, number> = {
  manual: 5,
  semantic: 4,
  shared_person: 3,
  shared_tag: 2,
  project: 1,
};

const EDGE_PRIORITY: Record<GraphEdgeKind, number> = {
  manual: 5,
  semantic: 4,
  person: 3,
  tag: 2,
  project: 1,
};

/** Más de este número de nodos compartiendo un tag/persona → cadena en vez de clique. */
const CLIQUE_MAX = 8;
/** En modo cadena, cada nodo se une a sus próximos N vecinos. */
const CHAIN_NEIGHBORS = 2;

const lower = (list: string[] | null | undefined) => (list ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean);

/** Valores en común (case-insensitive), con la grafía del ítem candidato. */
function shared(base: string[], other: string[] | null | undefined): string[] {
  const set = new Set(lower(base));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of other ?? []) {
    const k = v.trim().toLowerCase();
    if (k && set.has(k) && !seen.has(k)) {
      seen.add(k);
      out.push(v.trim());
    }
  }
  return out;
}

const pct = (score: number) => `${Math.round(score * 100)}%`;

export async function buildRelatedItems(
  store: Store,
  item: Item,
  opts: { limit?: number; minSimilarity?: number } = {},
): Promise<RelatedItem[]> {
  const limit = opts.limit ?? 8;
  const out = new Map<string, RelatedItem>();
  const offer = (r: RelatedItem) => {
    if (r.item.id === item.id || r.item.status === 'archived') return;
    const prev = out.get(r.item.id);
    if (
      !prev ||
      REASON_PRIORITY[r.reason] > REASON_PRIORITY[prev.reason] ||
      (r.reason === prev.reason && r.score > prev.score)
    ) {
      out.set(r.item.id, r);
    }
  };

  const [links, similar, candidates] = await Promise.all([
    store.listItemLinks(item.id),
    store.findSimilarItems(item.id, 8, opts.minSimilarity ?? 0.68),
    store.listItems({ limit: 100 }),
  ]);

  // 1) Vínculos manuales.
  const counterpart = (l: ItemLink) => (l.source_id === item.id ? l.target_id : l.source_id);
  const linkedIds = [...new Set(links.map(counterpart))];
  const missing = linkedIds.filter((id) => !candidates.some((c) => c.id === id));
  const semanticMissing = similar.map((s) => s.id).filter((id) => !candidates.some((c) => c.id === id) && !missing.includes(id));
  const fetched = await store.getItemsByIds([...missing, ...semanticMissing]);
  const byId = new Map<string, Item>([...candidates, ...fetched].map((i) => [i.id, i]));

  for (const l of links) {
    const other = byId.get(counterpart(l));
    if (!other) continue;
    offer({
      item: other,
      reason: 'manual',
      score: 1,
      detail: null,
      relation: l.relation,
      note: l.note,
      direction: l.source_id === item.id ? 'out' : 'in',
    });
  }

  // 2) Vecinos semánticos.
  for (const hit of similar) {
    const other = byId.get(hit.id);
    if (other) offer({ item: other, reason: 'semantic', score: hit.score, detail: `${pct(hit.score)} similar` });
  }

  // 3) Entidades: personas, tags y proyecto.
  let projectLabel: string | null = null;
  if (item.project_id && candidates.some((c) => c.project_id === item.project_id && c.id !== item.id)) {
    const project = await store.getProject(item.project_id);
    projectLabel = project ? `🗂 ${project.name}` : null;
  }
  for (const c of candidates) {
    const people = shared(item.people, c.people);
    if (people.length) {
      offer({ item: c, reason: 'shared_person', score: 0.78, detail: people.map((p) => `👤 ${p}`).join(' ') });
      continue;
    }
    const tags = shared(item.tags, c.tags);
    if (tags.length) {
      offer({ item: c, reason: 'shared_tag', score: 0.7, detail: tags.map((t) => `#${t}`).join(' ') });
      continue;
    }
    if (item.project_id && c.project_id === item.project_id) {
      offer({ item: c, reason: 'project', score: 0.55, detail: projectLabel });
    }
  }

  return [...out.values()]
    .sort((a, b) => REASON_PRIORITY[b.reason] - REASON_PRIORITY[a.reason] || b.score - a.score)
    .slice(0, limit);
}

export async function buildKnowledgeGraph(
  store: Store,
  opts: { scope?: Scope; projectId?: string; includeDone?: boolean; limit?: number; minSimilarity?: number } = {},
): Promise<KnowledgeGraph> {
  const limit = Math.max(1, Math.min(opts.limit ?? 120, 200));
  const [items, allProjects] = await Promise.all([
    store.listItems({
      ...(opts.scope ? { scope: opts.scope } : {}),
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      ...(opts.includeDone ? {} : { status: 'active' as const }),
      sort: 'recent',
      limit,
    }),
    store.listProjects(true),
  ]);
  const projects = allProjects
    .filter((p) => !opts.scope || p.scope === opts.scope)
    .map((p) => ({ id: p.id, name: p.name, scope: p.scope }));
  const projectNames = new Map(allProjects.map((p) => [p.id, p.name]));

  // listItems sin status ya excluye archivados; el filtro es defensivo.
  const nodesList = items.filter((i) => i.status !== 'archived');
  const ids = nodesList.map((i) => i.id);
  const idSet = new Set(ids);

  const edges = new Map<string, GraphEdge>();
  const offer = (e: GraphEdge) => {
    if (e.source === e.target || !idSet.has(e.source) || !idSet.has(e.target)) return;
    const key = e.source < e.target ? `${e.source}|${e.target}` : `${e.target}|${e.source}`;
    const prev = edges.get(key);
    if (!prev || EDGE_PRIORITY[e.kind] > EDGE_PRIORITY[prev.kind]) {
      edges.set(key, e);
    } else if (prev.kind === e.kind && (e.kind === 'tag' || e.kind === 'person') && e.label && prev.label) {
      // Varios tags/personas en común: se acumulan en la etiqueta (máx. 3).
      const parts = prev.label.split(' · ');
      if (parts.length < 3 && !parts.includes(e.label)) prev.label = `${prev.label} · ${e.label}`;
    }
  };

  const [links, pairs] = await Promise.all([
    store.listItemLinks(),
    store.findTopSemanticPairs(ids, opts.minSimilarity ?? 0.72, 3),
  ]);

  for (const l of links) {
    offer({ source: l.source_id, target: l.target_id, kind: 'manual', weight: 1, label: l.note, relation: l.relation });
  }
  for (const p of pairs) {
    offer({ source: p.a, target: p.b, kind: 'semantic', weight: p.score, label: pct(p.score) });
  }

  const entityEdges = (key: (i: Item) => string[], kind: 'person' | 'tag', weight: number, label: (v: string) => string) => {
    const groups = new Map<string, { display: string; members: string[] }>();
    for (const i of nodesList) {
      const seen = new Set<string>();
      for (const raw of key(i)) {
        const k = raw.trim().toLowerCase();
        if (!k || seen.has(k)) continue;
        seen.add(k);
        const g = groups.get(k) ?? { display: raw.trim(), members: [] };
        g.members.push(i.id);
        groups.set(k, g);
      }
    }
    for (const { display, members } of groups.values()) {
      if (members.length < 2) continue;
      const lbl = label(display);
      if (members.length <= CLIQUE_MAX) {
        for (let a = 0; a < members.length; a++) {
          for (let b = a + 1; b < members.length; b++) offer({ source: members[a]!, target: members[b]!, kind, weight, label: lbl });
        }
      } else {
        // Anti "bola de pelos": cada nodo se une sólo a sus próximos vecinos en la lista.
        for (let a = 0; a < members.length; a++) {
          for (let d = 1; d <= CHAIN_NEIGHBORS && a + d < members.length; d++) {
            offer({ source: members[a]!, target: members[a + d]!, kind, weight, label: lbl });
          }
        }
      }
    }
  };
  entityEdges((i) => i.people, 'person', 0.75, (v) => `👤 ${v}`);
  entityEdges((i) => i.tags, 'tag', 0.65, (v) => `#${v}`);

  // Proyecto: cadena limpia (i-1 ↔ i) en vez de clique.
  const byProject = new Map<string, string[]>();
  for (const i of nodesList) {
    if (!i.project_id) continue;
    const list = byProject.get(i.project_id) ?? [];
    list.push(i.id);
    byProject.set(i.project_id, list);
  }
  for (const [projectId, members] of byProject) {
    const lbl = projectNames.get(projectId) ?? null;
    for (let k = 1; k < members.length; k++) {
      offer({ source: members[k - 1]!, target: members[k]!, kind: 'project', weight: 0.45, label: lbl });
    }
  }

  const edgeList = [...edges.values()];
  const degree = new Map<string, number>();
  for (const e of edgeList) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  const nodes: GraphNode[] = nodesList.map((i) => ({
    id: i.id,
    title: i.title,
    kind: i.kind,
    scope: i.scope,
    status: i.status,
    priority: i.priority,
    project_id: i.project_id,
    tags: i.tags ?? [],
    people: i.people ?? [],
    degree: degree.get(i.id) ?? 0,
  }));

  return { nodes, edges: edgeList, projects };
}
