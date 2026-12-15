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
export type AskResult = { answer: string; sources: AskSource[] };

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
