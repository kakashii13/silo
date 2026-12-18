// Tipos de dominio compartidos y contrato del almacenamiento (Store).
// La implementación real vive en src/db/store.ts; los tests usan un fake en memoria.

export const SCOPES = ['work', 'personal'] as const;
export type Scope = (typeof SCOPES)[number];

export const KINDS = ['task', 'reminder', 'idea', 'note', 'doc'] as const;
export type Kind = (typeof KINDS)[number];

export const ITEM_STATUSES = ['open', 'done', 'archived', 'needs_review'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const PRIORITIES = ['low', 'normal', 'high'] as const;
export type Priority = (typeof PRIORITIES)[number];

export type CaptureStatus = 'pending' | 'processing' | 'processed' | 'failed';
export type AttachmentKind = 'audio' | 'image' | 'pdf' | 'link' | 'file';
export type ReminderStatus = 'scheduled' | 'sent' | 'snoozed' | 'done' | 'cancelled';

/** Overrides explícitos que el usuario puso con atajos (w:, t:, #privado...). */
export type CaptureOverrides = {
  scope?: Scope;
  kind?: Kind;
  isPrivate?: boolean;
};

export type CaptureMeta = {
  chat_id?: number;
  status_message_id?: number;
  overrides?: CaptureOverrides;
  forwards?: Array<Record<string, unknown>>;
  /** Origen externo (importadores): página de Notion de la que proviene la captura. */
  notion?: { page_id: string; database: string; url?: string | null };
};

export type RawCapture = {
  id: string;
  source: string;
  external_message_ids: string[];
  raw_text: string | null;
  forwarded_meta: CaptureMeta;
  status: CaptureStatus;
  error_message: string | null;
  retry_count: number;
  created_at: Date;
  processed_at: Date | null;
};

export type Project = {
  id: string;
  scope: Scope;
  name: string;
  slug: string;
  description: string | null;
  aliases: string[];
  is_active: boolean;
  created_at: Date;
};

export type ProjectPatch = Partial<Pick<Project, 'scope' | 'name' | 'aliases' | 'description' | 'is_active'>>;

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
  due_at: Date | null;
  remind_at: Date | null;
  confidence: number | null;
  telegram_chat_id: number | null;
  telegram_receipt_msg_id: number | null;
  created_at: Date;
  updated_at: Date;
};

export type NewItem = Pick<Item, 'scope' | 'kind' | 'status' | 'title'> &
  Partial<
    Pick<
      Item,
      | 'capture_id'
      | 'summary'
      | 'body_md'
      | 'project_id'
      | 'tags'
      | 'people'
      | 'priority'
      | 'due_at'
      | 'remind_at'
      | 'confidence'
      | 'telegram_chat_id'
    >
  > & {
    /** Fecha de creación original (importaciones); por defecto now(). */
    created_at?: Date;
  };

export type ItemPatch = Partial<
  Pick<
    Item,
    | 'scope'
    | 'kind'
    | 'status'
    | 'title'
    | 'summary'
    | 'body_md'
    | 'project_id'
    | 'tags'
    | 'people'
    | 'priority'
    | 'due_at'
    | 'remind_at'
    | 'confidence'
  >
>;

export type Attachment = {
  id: string;
  capture_id: string;
  item_id: string | null;
  kind: AttachmentKind;
  storage_path: string | null;
  source_url: string | null;
  mime_type: string | null;
  original_filename: string | null;
  extracted_text: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
};

export type NewAttachment = Pick<Attachment, 'kind'> &
  Partial<Pick<Attachment, 'storage_path' | 'source_url' | 'mime_type' | 'original_filename' | 'extracted_text' | 'metadata'>>;

export const MAX_REMINDER_ATTEMPTS = 5;
export const REMINDER_DISPATCH_STATE_KEY = 'reminder_dispatch_state';

export type Reminder = {
  id: string;
  item_id: string;
  trigger_at: Date;
  status: ReminderStatus;
  attempts: number;
  last_sent_at: Date | null;
  created_at: Date;
};

export type ReminderFailure = {
  at: Date;
  nextRetryAt: Date | null;
  error: string;
  permanent?: boolean;
  leaseToken?: string;
};

export type Correction = {
  id: string;
  item_id: string;
  raw_snippet: string | null;
  field: string;
  old_value: string | null;
  new_value: string | null;
  created_at: Date;
};

export type NewCorrection = Omit<Correction, 'id' | 'created_at'>;

export type DueReminder = {
  reminder: Reminder;
  item: Item;
};

export type DueReminderCursor = {
  triggerAt: Date;
  createdAt: Date;
  id: string;
};

export type ListDueRemindersOptions = {
  limit?: number;
  after?: DueReminderCursor;
};

export type ClaimRemindersOptions = {
  /** Si es true, exige que `leaseToken` ya posea una reserva activa y vigente para renovarla. */
  renewOnly?: boolean;
};

export type SearchHit = {
  id: string;
  score: number;
};

export const LINK_RELATIONS = ['related', 'blocks', 'derived_from', 'part_of'] as const;
export type LinkRelation = (typeof LINK_RELATIONS)[number];

/** Vínculo explícito (manual) entre dos ítems. 'related' es simétrico; el resto es dirigido source → target. */
export type ItemLink = {
  source_id: string;
  target_id: string;
  relation: LinkRelation;
  note: string | null;
  created_at: Date;
};

/** Par no dirigido de ítems semánticamente cercanos (a < b). */
export type SemanticPair = {
  a: string;
  b: string;
  score: number;
};

export type NewItemChunk = {
  attachment_id?: string | null;
  chunk_index: number;
  source_label?: string | null;
  content: string;
  embedding?: number[] | null;
};

export type ItemChunk = {
  id: string;
  item_id: string;
  attachment_id: string | null;
  chunk_index: number;
  source_label: string | null;
  content: string;
  created_at: Date;
};

export type ChunkSearchHit = {
  chunk_id: string;
  item_id: string;
  score: number;
};

export type NewCapture = {
  source: string;
  external_message_ids: string[];
  raw_text: string | null;
  forwarded_meta: CaptureMeta;
};

export const ITEM_SORTS = ['due', 'recent', 'updated', 'priority', 'title'] as const;
export type ItemSort = (typeof ITEM_SORTS)[number];

export type ItemListFilter = {
  period?: { field: 'created_at' | 'updated_at' | 'due_at'; from?: Date; before?: Date; missing: boolean };
  scope?: Scope;
  kind?: Kind;
  /** Varios tipos a la vez (se combina con `kind` si ambos vienen). */
  kinds?: Kind[];
  status?: ItemStatus | 'active';
  priority?: Priority;
  projectId?: string | 'none';
  /** Etiqueta exacta (sin distinguir mayúsculas). */
  tag?: string;
  /** Persona exacta (sin distinguir mayúsculas). */
  person?: string;
  /** Texto libre sobre título y resumen (ILIKE). */
  q?: string;
  /** Sólo ítems con `updated_at >= updatedSince`. */
  updatedSince?: Date;
  /** Sólo ítems con `updated_at < updatedBefore` (sin movimiento desde entonces). */
  updatedBefore?: Date;
  /** Sólo ítems con `created_at >= createdSince`. */
  createdSince?: Date;
  limit?: number;
  offset?: number;
  /**
   * 'due' (default): fecha asc; 'recent': creación desc; 'updated': última edición desc;
   * 'priority': alta→baja y luego fecha; 'title': alfabético.
   */
  sort?: ItemSort;
};

/** Conteos de ítems activos de un proyecto (o de los ítems sin proyecto). */
export type ProjectItemCounts = { openTasks: number; knowledge: number; totalActive: number };

/** Actividad de un proyecto: ítems cerrados desde una fecha y última edición de sus ítems no archivados. */
export type ProjectActivity = { project_id: string; done_since: number; last_activity_at: Date | null };

export type FacetValue = { value: string; count: number };
export type ItemFacets = { tags: FacetValue[]; people: FacetValue[] };
export type ItemFacetFilter = Pick<ItemListFilter, 'scope' | 'projectId' | 'kinds' | 'status'>;

export type DashboardStats = {
  openTasks: number;
  needsReview: number;
  doneToday: number;
  totalActive: number;
};

/** Contrato de persistencia usado por el pipeline, bot y rituales. */
export interface Store {
  // Capturas
  createCapture(capture: NewCapture, attachments: NewAttachment[]): Promise<RawCapture>;
  getCapture(id: string): Promise<RawCapture | null>;
  setCaptureStatus(id: string, status: CaptureStatus, error?: string | null): Promise<void>;
  incrementCaptureRetry(id: string): Promise<void>;

  // Adjuntos
  listAttachments(captureId: string): Promise<Attachment[]>;
  updateAttachment(id: string, patch: { extracted_text?: string | null; metadata?: Record<string, unknown> }): Promise<void>;
  linkAttachmentsToItem(captureId: string, itemId: string): Promise<void>;
  listAttachmentsByItem(itemId: string): Promise<Attachment[]>;
  getAttachment(id: string): Promise<Attachment | null>;

  // Proyectos
  listProjects(activeOnly?: boolean): Promise<Project[]>;
  createProject(p: { scope: Scope; name: string; slug: string; aliases: string[]; description?: string | null }): Promise<Project>;
  getProject(id: string): Promise<Project | null>;
  updateProject(id: string, patch: ProjectPatch): Promise<Project>;

  // Ítems
  insertItem(item: NewItem): Promise<Item>;
  getItem(id: string): Promise<Item | null>;
  getItemByReceipt(chatId: number, messageId: number): Promise<Item | null>;
  updateItem(id: string, patch: ItemPatch): Promise<Item>;
  setItemEmbedding(id: string, embedding: number[]): Promise<void>;
  setItemReceipt(id: string, chatId: number, messageId: number): Promise<void>;
  getItemsByIds(ids: string[]): Promise<Item[]>;
  listItemsByCapture(captureId: string): Promise<Item[]>;
  /** Primer ítem cuya captura tiene ese `source` y ese id externo (idempotencia de importadores). */
  findItemByExternalId(source: string, externalId: string): Promise<Item | null>;
  /** IDs (de entre los dados) que provienen de capturas marcadas #privado. */
  privateItemIds(ids: string[]): Promise<Set<string>>;

  // Listados
  listDueItems(until: Date): Promise<Item[]>;
  listPending(scope?: Scope, limit?: number): Promise<Item[]>;
  listNeedsReview(limit?: number): Promise<Item[]>;
  countNeedsReview(since?: Date): Promise<number>;
  listItems(filter?: ItemListFilter): Promise<Item[]>;
  /** Total de ítems que cumplen el filtro (ignora limit/offset/sort). */
  countItems(filter?: ItemListFilter): Promise<number>;
  /** Conteos de ítems activos por project_id (clave 'none' para ítems sin proyecto). */
  projectItemCounts(): Promise<Record<string, ProjectItemCounts>>;
  /** Por proyecto con ítems: cerrados (`done`) con updated_at >= since y MAX(updated_at) de sus ítems no archivados. */
  projectActivity(since: Date): Promise<ProjectActivity[]>;
  /** Etiquetas (top 40) y personas (top 30) más frecuentes entre los ítems filtrados. */
  listItemFacets(filter?: ItemFacetFilter): Promise<ItemFacets>;
  getStats(sinceDayStart: Date): Promise<DashboardStats>;

  // Búsqueda
  fullTextSearch(query: string, limit: number, scope?: Scope): Promise<SearchHit[]>;
  vectorSearch(embedding: number[], limit: number, scope?: Scope): Promise<SearchHit[]>;
  fallbackSearch(query: string, limit: number, scope?: Scope): Promise<SearchHit[]>;

  // Chunks (RAG profundo sobre PDFs, links y notas largas)
  /** Reemplaza atómicamente todos los chunks del ítem. */
  replaceItemChunks(itemId: string, chunks: NewItemChunk[]): Promise<void>;
  fullTextSearchChunks(query: string, limit: number, scope?: Scope): Promise<ChunkSearchHit[]>;
  vectorSearchChunks(embedding: number[], limit: number, scope?: Scope): Promise<ChunkSearchHit[]>;
  fallbackSearchChunks(query: string, limit: number, scope?: Scope): Promise<ChunkSearchHit[]>;
  /** Devuelve los chunks en el mismo orden que `ids` (omitiendo inexistentes). */
  getChunksByIds(ids: string[]): Promise<ItemChunk[]>;

  // Vínculos y vecinos semánticos (grafo de conocimiento)
  addItemLink(sourceId: string, targetId: string, relation?: LinkRelation, note?: string | null): Promise<ItemLink>;
  /** Borra el vínculo entre a y b en cualquier dirección. */
  removeItemLink(a: string, b: string): Promise<void>;
  /** Con itemId: vínculos donde participa; sin itemId: los últimos (máx. 1000). */
  listItemLinks(itemId?: string): Promise<ItemLink[]>;
  /** Vecinos por embedding ya guardado (sin llamar a la IA). Excluye archivados y al propio ítem. */
  findSimilarItems(itemId: string, limit?: number, minSimilarity?: number): Promise<SearchHit[]>;
  /** Pares semánticos (a < b) entre los ítems dados, hasta maxPerItem vecinos por ítem. */
  findTopSemanticPairs(itemIds: string[], minSimilarity?: number, maxPerItem?: number): Promise<SemanticPair[]>;

  // Recordatorios
  scheduleReminder(itemId: string, triggerAt: Date, status?: ReminderStatus): Promise<Reminder>;
  cancelReminders(itemId: string): Promise<void>;
  listDueReminders(now: Date, options?: ListDueRemindersOptions): Promise<DueReminder[]>;
  claimReminders(
    ids: string[],
    leaseToken: string,
    now: Date,
    leaseMs: number,
    options?: ClaimRemindersOptions,
  ): Promise<DueReminder[]>;
  markRemindersSent(ids: string[], at: Date, leaseToken?: string): Promise<void>;
  failReminders(ids: string[], failure: ReminderFailure): Promise<void>;
  releaseReminders(ids: string[], leaseToken: string, now?: Date, deferUntil?: Date): Promise<void>;
  completeReminders(itemId: string): Promise<void>;

  // Correcciones
  addCorrection(c: NewCorrection): Promise<void>;
  recentCorrections(limit: number): Promise<Array<Correction & { item_title: string | null }>>;

  // Ajustes
  getSetting<T>(key: string): Promise<T | null>;
  setSetting(key: string, value: unknown): Promise<void>;

  // Backup
  exportAll(): Promise<Record<string, unknown[]>>;

  // Salud
  ping(): Promise<boolean>;
}
