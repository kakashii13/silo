// Tipos del cliente (espejo JSON de src/domain.ts: las fechas llegan como string ISO).
export type Scope = 'work' | 'personal';
export type ScopeFilter = Scope | 'all';
export type Kind = 'task' | 'reminder' | 'idea' | 'note' | 'doc';
export type ItemStatus = 'open' | 'done' | 'archived' | 'needs_review';
export type Priority = 'low' | 'normal' | 'high';
export type LinkRelation = 'related' | 'blocks' | 'derived_from' | 'part_of';
export type RelatedReason = 'manual' | 'semantic' | 'shared_person' | 'shared_tag' | 'project';

export type Item = {
  id: string;
  capture_id: string | null;
  scope: Scope;
  kind: Kind;
  status: ItemStatus;
  title: string;
  summary: string | null;
  body_md: string | null;
  project_id: string | null;
  tags: string[];
  people: string[];
  priority: Priority;
  due_at: string | null;
  remind_at: string | null;
  confidence: number | null;
  created_at: string;
  updated_at: string;
};

export type Project = {
  id: string;
  scope: Scope;
  name: string;
  slug: string;
  description: string | null;
  aliases: string[];
  is_active: boolean;
  created_at: string;
  /** Sólo con GET /api/projects?withCounts=true. */
  counts?: ProjectItemCounts;
};

export type ProjectItemCounts = { openTasks: number; knowledge: number; totalActive: number };
export type ProjectsResponse = { projects: Project[]; unassignedCounts?: ProjectItemCounts };

export type ItemSort = 'due' | 'recent' | 'updated' | 'priority' | 'title';
/** Respuesta paginada de GET /api/items. */
export type ItemsPage = { items: Item[]; total: number; hasMore: boolean; nextOffset: number | null };
export type FacetValue = { value: string; count: number };
export type Facets = { tags: FacetValue[]; people: FacetValue[] };

export type Attachment = {
  id: string;
  kind: 'audio' | 'image' | 'pdf' | 'link' | 'file';
  source_url: string | null;
  mime_type: string | null;
  original_filename: string | null;
  has_file: boolean;
  title: string | null;
  created_at: string;
};

export type RelatedItem = {
  item: Item;
  reason: RelatedReason;
  score: number;
  detail: string | null;
  relation?: LinkRelation;
  note?: string | null;
  direction?: 'out' | 'in';
};

export type ItemDetail = {
  item: Item;
  attachments: Attachment[];
  isPrivate: boolean;
  gcalUrl: string | null;
  related: RelatedItem[];
};

export type Stats = { openTasks: number; needsReview: number; doneToday: number; totalActive: number };

export type Overview = {
  timezone: string;
  now: string;
  dayStart: string;
  mutedUntil: string | null;
  stats: Stats;
  dueItems: Item[];
  projects: Project[];
};

export type AuthStatus = { mode: 'off' | 'token' | 'cloudflare' | 'none'; authenticated: boolean; email?: string };

export type GraphEdgeKind = 'manual' | 'semantic' | 'person' | 'tag' | 'project';
export type GraphNode = {
  id: string;
  title: string;
  kind: Kind;
  scope: Scope;
  status: ItemStatus;
  priority: Priority;
  project_id: string | null;
  tags: string[];
  people: string[];
  degree: number;
};
export type GraphEdge = { source: string; target: string; kind: GraphEdgeKind; weight: number; label: string | null; relation?: LinkRelation };
export type KnowledgeGraph = { nodes: GraphNode[]; edges: GraphEdge[]; projects: Array<{ id: string; name: string; scope: Scope }> };

export type SearchResult = { items: Item[]; mode: string; excerpts?: Record<string, string[]> };
export type AskSource = { n: number; id: string; title: string; kind: Kind; scope: Scope; status: ItemStatus; due_at: string | null };
export type CombinedService = 'notes' | 'tasks' | 'gmail' | 'calendar' | 'drive';
export type AskReference = { n: number; service: string; title: string; scope: 'work' | 'personal'; account?: string; url?: string; itemId?: string; date?: string };
export type AskInsight = {
  text: string;
  refs: number[];
  kind: 'fact' | 'inference' | 'proposal' | 'commitment';
  status: 'pending' | 'possibly_resolved' | 'unknown' | 'resolved';
  project?: string;
  projectId?: string;
  scope: 'work' | 'personal';
  priority: Priority;
  key: string;
};
export type AskResult = { answer: string; sources: AskSource[]; references?: AskReference[]; warnings?: string[]; insights?: AskInsight[] };

export type QuickDate = 'today18' | 'tom9' | 'mon9' | 'p2h' | 'p1w' | 'none';

export type ItemPatch = Partial<{
  scope: Scope;
  kind: Kind;
  status: ItemStatus;
  title: string;
  summary: string | null;
  body_md: string | null;
  priority: Priority;
  project_id: string | null;
  tags: string[];
  people: string[];
  due_at: string | null;
  remind_at: string | null;
  confirm: boolean;
  quickDate: QuickDate;
  snooze: QuickDate;
}>;

/** Snapshot por ítem que devuelve PATCH /api/items/bulk (sirve para Deshacer). */
export type BulkSnapshot = Pick<Item, 'id' | 'scope' | 'kind' | 'status' | 'priority' | 'project_id' | 'tags'>;
export type BulkPatch = Partial<{
  scope: Scope;
  kind: Kind;
  status: ItemStatus;
  priority: Priority;
  project_id: string | null;
  inherit_project_scope: boolean;
  add_tags: string[];
  remove_tags: string[];
}>;
export type BulkResult = { updated: number; items: Item[]; previous: BulkSnapshot[]; unchanged: number; notFound: string[] };

export type ProjectHealth = {
  id: string;
  slug: string;
  name: string;
  scope: Scope;
  openTasks: number;
  knowledge: number;
  doneThisWeek: number;
  lastActivityAt: string | null;
  inactiveDays: number | null;
};

export type WeeklyReview = {
  period: { since: string; until: string; days: number };
  lastReviewedAt: string | null;
  summary: {
    doneThisWeek: number;
    createdThisWeek: number;
    overdue: number;
    stalled: number;
    needsReview: number;
    unassigned: number;
    totalOpenTasks: number;
  };
  doneItems: Item[];
  overdueItems: Item[];
  stalledItems: Item[];
  needsReviewItems: Item[];
  unassignedItems: Item[];
  projectHealth: ProjectHealth[];
};
