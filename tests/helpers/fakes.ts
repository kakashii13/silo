import { randomUUID } from 'node:crypto';
import type { Classification, EditPatch } from '../../src/ai/schemas.js';
import type { AiService, ChatRequest } from '../../src/ai/service.js';
import type { Keyboard } from '../../src/bot/format.js';
import type {
  Attachment,
  CaptureStatus,
  ChunkSearchHit,
  ClaimRemindersOptions,
  Correction,
  DashboardStats,
  DueReminder,
  DueReminderCursor,
  FacetValue,
  Item,
  ItemChunk,
  ItemFacetFilter,
  ItemFacets,
  ItemLink,
  ItemListFilter,
  ItemPatch,
  LinkRelation,
  ListDueRemindersOptions,
  NewAttachment,
  NewCapture,
  NewCorrection,
  NewItem,
  NewItemChunk,
  Project,
  ProjectActivity,
  ProjectItemCounts,
  ProjectPatch,
  RawCapture,
  Reminder,
  ReminderFailure,
  ReminderStatus,
  Scope,
  SearchHit,
  SemanticPair,
  Store,
} from '../../src/domain.js';
import { MAX_REMINDER_ATTEMPTS, REMINDER_DISPATCH_STATE_KEY } from '../../src/domain.js';
import type { Messenger } from '../../src/messenger.js';

export class FakeStore implements Store {
  captures = new Map<string, RawCapture>();
  attachments: Attachment[] = [];
  projects: Project[] = [];
  items = new Map<string, Item>();
  embeddings = new Map<string, number[]>();
  reminders: Reminder[] = [];
  corrections: Correction[] = [];
  settings = new Map<string, unknown>();
  ftsResults: SearchHit[] = [];
  vecResults: SearchHit[] = [];
  fallbackResults: SearchHit[] = [];
  chunks: Array<ItemChunk & { embedding: number[] | null }> = [];
  chunkFtsResults: ChunkSearchHit[] = [];
  chunkVecResults: ChunkSearchHit[] = [];
  chunkFallbackResults: ChunkSearchHit[] = [];
  replaceChunksCalls: Array<{ itemId: string; chunks: NewItemChunk[] }> = [];
  links: ItemLink[] = [];
  private clock = 0;

  private tick(): Date {
    this.clock += 1;
    return new Date(Date.UTC(2026, 11, 15, 12, 0, 0) + this.clock);
  }

  async createCapture(capture: NewCapture, attachments: NewAttachment[]): Promise<RawCapture> {
    const c: RawCapture = {
      id: randomUUID(),
      ...capture,
      status: 'pending',
      error_message: null,
      retry_count: 0,
      created_at: this.tick(),
      processed_at: null,
    };
    this.captures.set(c.id, c);
    for (const a of attachments) {
      this.attachments.push({
        id: randomUUID(),
        capture_id: c.id,
        item_id: null,
        kind: a.kind,
        storage_path: a.storage_path ?? null,
        source_url: a.source_url ?? null,
        mime_type: a.mime_type ?? null,
        original_filename: a.original_filename ?? null,
        extracted_text: a.extracted_text ?? null,
        metadata: a.metadata ?? {},
        created_at: this.tick(),
      });
    }
    return c;
  }
  async getCapture(id: string) {
    return this.captures.get(id) ?? null;
  }
  async setCaptureStatus(id: string, status: CaptureStatus, error: string | null = null) {
    const c = this.captures.get(id);
    if (c) Object.assign(c, { status, error_message: error });
  }
  async incrementCaptureRetry(id: string) {
    const c = this.captures.get(id);
    if (c) c.retry_count += 1;
  }
  async listAttachments(captureId: string) {
    return this.attachments.filter((a) => a.capture_id === captureId).map((a) => ({ ...a }));
  }
  async updateAttachment(id: string, patch: { extracted_text?: string | null; metadata?: Record<string, unknown> }) {
    const a = this.attachments.find((x) => x.id === id);
    if (!a) return;
    if (patch.extracted_text != null) a.extracted_text = patch.extracted_text;
    if (patch.metadata) a.metadata = { ...a.metadata, ...patch.metadata };
  }
  async linkAttachmentsToItem(captureId: string, itemId: string) {
    for (const a of this.attachments) if (a.capture_id === captureId && !a.item_id) a.item_id = itemId;
  }
  async listAttachmentsByItem(itemId: string) {
    return this.attachments.filter((a) => a.item_id === itemId).map((a) => ({ ...a }));
  }
  async getAttachment(id: string) {
    const a = this.attachments.find((x) => x.id === id);
    return a ? { ...a } : null;
  }
  async listProjects(activeOnly = true) {
    return this.projects.filter((p) => !activeOnly || p.is_active);
  }
  async createProject(p: { scope: Scope; name: string; slug: string; aliases: string[]; description?: string | null }) {
    const project: Project = { id: randomUUID(), description: p.description ?? null, is_active: true, created_at: this.tick(), ...p };
    this.projects.push(project);
    return project;
  }
  async getProject(id: string) {
    const p = this.projects.find((x) => x.id === id);
    return p ? { ...p, aliases: [...p.aliases] } : null;
  }
  async updateProject(id: string, patch: ProjectPatch) {
    const p = this.projects.find((x) => x.id === id);
    if (!p) throw new Error(`Proyecto ${id} no encontrado`);
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (p as Record<string, unknown>)[k] = v;
    return { ...p, aliases: [...p.aliases] };
  }
  async insertItem(n: NewItem): Promise<Item> {
    const now = this.tick();
    const item: Item = {
      id: randomUUID(),
      capture_id: n.capture_id ?? null,
      scope: n.scope,
      kind: n.kind,
      status: n.status,
      title: n.title,
      summary: n.summary ?? null,
      body_md: n.body_md ?? null,
      project_id: n.project_id ?? null,
      tags: n.tags ?? [],
      people: n.people ?? [],
      priority: n.priority ?? 'normal',
      due_at: n.due_at ?? null,
      remind_at: n.remind_at ?? null,
      confidence: n.confidence ?? null,
      telegram_chat_id: n.telegram_chat_id ?? null,
      telegram_receipt_msg_id: null,
      created_at: n.created_at ?? now,
      updated_at: now,
    };
    this.items.set(item.id, item);
    return { ...item };
  }
  async getItem(id: string) {
    const i = this.items.get(id);
    return i ? { ...i } : null;
  }
  async getItemByReceipt(chatId: number, messageId: number) {
    const i = [...this.items.values()].find((x) => x.telegram_chat_id === chatId && x.telegram_receipt_msg_id === messageId);
    return i ? { ...i } : null;
  }
  async updateItem(id: string, patch: ItemPatch) {
    const i = this.items.get(id);
    if (!i) throw new Error('not found');
    Object.assign(i, patch, { updated_at: this.tick() });
    return { ...i };
  }
  async setItemEmbedding(id: string, embedding: number[]) {
    this.embeddings.set(id, embedding);
  }
  async setItemReceipt(id: string, chatId: number, messageId: number) {
    const i = this.items.get(id);
    if (i) Object.assign(i, { telegram_chat_id: chatId, telegram_receipt_msg_id: messageId });
  }
  async getItemsByIds(ids: string[]) {
    return ids.map((id) => this.items.get(id)).filter((x): x is Item => Boolean(x));
  }
  async listItemsByCapture(captureId: string) {
    return [...this.items.values()].filter((i) => i.capture_id === captureId);
  }
  async findItemByExternalId(source: string, externalId: string) {
    const match = [...this.items.values()]
      .filter((i) => {
        const cap = i.capture_id ? this.captures.get(i.capture_id) : undefined;
        return cap?.source === source && cap.external_message_ids.includes(externalId);
      })
      .sort((a, b) => a.created_at.getTime() - b.created_at.getTime())[0];
    return match ? { ...match } : null;
  }
  async privateItemIds(ids: string[]) {
    const out = new Set<string>();
    for (const id of ids) {
      const item = this.items.get(id);
      const cap = item?.capture_id ? this.captures.get(item.capture_id) : undefined;
      if (cap?.forwarded_meta.overrides?.isPrivate) out.add(id);
    }
    return out;
  }
  async listDueItems(until: Date) {
    return [...this.items.values()].filter((i) => {
      const d = i.due_at ?? i.remind_at;
      return (i.status === 'open' || i.status === 'needs_review') && d && d <= until;
    });
  }
  async listPending(scope?: Scope) {
    return [...this.items.values()].filter((i) => i.status === 'open' && (!scope || i.scope === scope));
  }
  async listNeedsReview(limit = 10) {
    return [...this.items.values()].filter((i) => i.status === 'needs_review').slice(0, limit);
  }
  async countNeedsReview(since?: Date) {
    return [...this.items.values()].filter((i) => i.status === 'needs_review' && (!since || i.created_at >= since)).length;
  }
  private matchItem(i: Item, filter: ItemListFilter): boolean {
    if (filter.status === 'active') {
      if (i.status !== 'open' && i.status !== 'needs_review') return false;
    } else if (filter.status) {
      if (i.status !== filter.status) return false;
    } else if (i.status === 'archived') return false;
    if (filter.scope && i.scope !== filter.scope) return false;
    if (filter.kind && i.kind !== filter.kind) return false;
    if (filter.kinds && filter.kinds.length > 0 && !filter.kinds.includes(i.kind)) return false;
    if (filter.priority && i.priority !== filter.priority) return false;
    if (filter.projectId === 'none' && i.project_id !== null) return false;
    if (filter.projectId && filter.projectId !== 'none' && i.project_id !== filter.projectId) return false;
    const tag = filter.tag?.toLowerCase();
    if (tag && !i.tags.some((t) => t.toLowerCase() === tag)) return false;
    const person = filter.person?.toLowerCase();
    if (person && !i.people.some((p) => p.toLowerCase() === person)) return false;
    if (filter.updatedSince && i.updated_at < filter.updatedSince) return false;
    if (filter.updatedBefore && i.updated_at >= filter.updatedBefore) return false;
    if (filter.period) {
      const { field, from, before, missing } = filter.period;
      const value = field === 'due_at' ? i.due_at ?? i.remind_at : i[field];
      if ((missing && value) || (from && (!value || value < from)) || (before && (!value || value >= before))) return false;
    }
    if (filter.createdSince && i.created_at < filter.createdSince) return false;
    const q = filter.q?.trim().toLowerCase();
    if (q && !i.title.toLowerCase().includes(q) && !(i.summary ?? '').toLowerCase().includes(q)) return false;
    return true;
  }
  async listItems(filter: ItemListFilter = {}): Promise<Item[]> {
    const limit = filter.limit === undefined ? 50 : Math.min(200, Math.max(1, Math.trunc(filter.limit)));
    const offset = filter.offset === undefined ? 0 : Math.max(0, Math.min(10_000, Math.trunc(filter.offset)));
    const rank = (i: Item) => (i.due_at ?? i.remind_at)?.getTime() ?? Number.POSITIVE_INFINITY;
    const prio = (i: Item) => (i.priority === 'high' ? 0 : i.priority === 'normal' ? 1 : 2);
    const byId = (a: Item, b: Item) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const cmp = (a: Item, b: Item): number => {
      switch (filter.sort) {
        case 'recent':
          return b.created_at.getTime() - a.created_at.getTime() || byId(a, b);
        case 'updated':
          return b.updated_at.getTime() - a.updated_at.getTime() || byId(a, b);
        case 'priority':
          return prio(a) - prio(b) || rank(a) - rank(b) || b.updated_at.getTime() - a.updated_at.getTime() || byId(a, b);
        case 'title':
          return a.title.toLowerCase().localeCompare(b.title.toLowerCase()) || byId(a, b);
        default:
          return filter.status === 'done'
            ? b.updated_at.getTime() - a.updated_at.getTime() || byId(a, b)
            : rank(a) - rank(b) ||
                Number(b.priority === 'high') - Number(a.priority === 'high') ||
                b.updated_at.getTime() - a.updated_at.getTime() ||
                byId(a, b);
      }
    };
    return [...this.items.values()]
      .filter((i) => this.matchItem(i, filter))
      .sort(cmp)
      .slice(offset, offset + limit)
      .map((i) => ({ ...i }));
  }
  async countItems(filter: ItemListFilter = {}): Promise<number> {
    return [...this.items.values()].filter((i) => this.matchItem(i, filter)).length;
  }
  async projectItemCounts(): Promise<Record<string, ProjectItemCounts>> {
    const out: Record<string, ProjectItemCounts> = {};
    for (const i of this.items.values()) {
      if (i.status !== 'open' && i.status !== 'needs_review') continue;
      const key = i.project_id ?? 'none';
      const c = (out[key] ??= { openTasks: 0, knowledge: 0, totalActive: 0 });
      c.totalActive += 1;
      if (i.kind === 'task' || i.kind === 'reminder') c.openTasks += 1;
      else c.knowledge += 1;
    }
    return out;
  }
  async projectActivity(since: Date): Promise<ProjectActivity[]> {
    const out = new Map<string, ProjectActivity>();
    for (const i of this.items.values()) {
      if (!i.project_id) continue;
      const a = out.get(i.project_id) ?? { project_id: i.project_id, done_since: 0, last_activity_at: null };
      if (i.status === 'done' && i.updated_at >= since) a.done_since += 1;
      if (i.status !== 'archived' && (!a.last_activity_at || i.updated_at > a.last_activity_at)) a.last_activity_at = i.updated_at;
      out.set(i.project_id, a);
    }
    return [...out.values()];
  }
  async listItemFacets(filter: ItemFacetFilter = {}): Promise<ItemFacets> {
    const items = [...this.items.values()].filter((i) => this.matchItem(i, { ...filter, status: filter.status ?? 'active' }));
    const facet = (values: string[], limit: number): FacetValue[] => {
      const counts = new Map<string, FacetValue>();
      for (const v of values) {
        if (!v.trim()) continue;
        const key = v.toLowerCase();
        const prev = counts.get(key);
        if (prev) prev.count += 1;
        else counts.set(key, { value: v, count: 1 });
      }
      return [...counts.values()]
        .sort((a, b) => b.count - a.count || a.value.toLowerCase().localeCompare(b.value.toLowerCase()))
        .slice(0, limit);
    };
    return { tags: facet(items.flatMap((i) => i.tags), 40), people: facet(items.flatMap((i) => i.people), 30) };
  }
  async getStats(sinceDayStart: Date): Promise<DashboardStats> {
    const all = [...this.items.values()];
    return {
      openTasks: all.filter((i) => i.status === 'open' && (i.kind === 'task' || i.kind === 'reminder')).length,
      needsReview: all.filter((i) => i.status === 'needs_review').length,
      doneToday: all.filter((i) => i.status === 'done' && i.updated_at >= sinceDayStart).length,
      totalActive: all.filter((i) => i.status === 'open' || i.status === 'needs_review').length,
    };
  }
  async fullTextSearch() {
    return this.ftsResults;
  }
  async vectorSearch() {
    return this.vecResults;
  }
  async fallbackSearch() {
    return this.fallbackResults;
  }
  async replaceItemChunks(itemId: string, chunks: NewItemChunk[]) {
    this.replaceChunksCalls.push({ itemId, chunks });
    this.chunks = this.chunks.filter((c) => c.item_id !== itemId);
    for (const ch of chunks) {
      this.chunks.push({
        id: randomUUID(),
        item_id: itemId,
        attachment_id: ch.attachment_id ?? null,
        chunk_index: ch.chunk_index,
        source_label: ch.source_label ?? null,
        content: ch.content,
        embedding: ch.embedding ?? null,
        created_at: this.tick(),
      });
    }
  }
  chunksOf(itemId: string) {
    return this.chunks.filter((c) => c.item_id === itemId).sort((a, b) => a.chunk_index - b.chunk_index);
  }
  async fullTextSearchChunks() {
    return this.chunkFtsResults;
  }
  async vectorSearchChunks() {
    return this.chunkVecResults;
  }
  async fallbackSearchChunks() {
    return this.chunkFallbackResults;
  }
  async getChunksByIds(ids: string[]): Promise<ItemChunk[]> {
    return ids
      .map((id) => this.chunks.find((c) => c.id === id))
      .filter((c): c is ItemChunk & { embedding: number[] | null } => Boolean(c))
      .map(({ embedding: _e, ...c }) => ({ ...c }));
  }
  async addItemLink(sourceId: string, targetId: string, relation: LinkRelation = 'related', note: string | null = null): Promise<ItemLink> {
    if (sourceId === targetId) throw new Error('Un ítem no puede vincularse consigo mismo');
    if (relation === 'related') {
      const reverse = this.links.find((l) => l.source_id === targetId && l.target_id === sourceId && l.relation === 'related');
      if (reverse) {
        reverse.note = note;
        return { ...reverse };
      }
    }
    const existing = this.links.find((l) => l.source_id === sourceId && l.target_id === targetId);
    if (existing) {
      Object.assign(existing, { relation, note });
      return { ...existing };
    }
    const link: ItemLink = { source_id: sourceId, target_id: targetId, relation, note, created_at: this.tick() };
    this.links.push(link);
    return { ...link };
  }
  async removeItemLink(a: string, b: string) {
    this.links = this.links.filter((l) => !((l.source_id === a && l.target_id === b) || (l.source_id === b && l.target_id === a)));
  }
  async listItemLinks(itemId?: string): Promise<ItemLink[]> {
    return this.links
      .filter((l) => !itemId || l.source_id === itemId || l.target_id === itemId)
      .sort((x, y) => y.created_at.getTime() - x.created_at.getTime())
      .slice(0, itemId ? undefined : 1000)
      .map((l) => ({ ...l }));
  }
  async findSimilarItems(itemId: string, limit = 8, minSimilarity = 0.68): Promise<SearchHit[]> {
    const src = this.embeddings.get(itemId);
    if (!src) return [];
    const hits: SearchHit[] = [];
    for (const [id, emb] of this.embeddings) {
      if (id === itemId || this.items.get(id)?.status === 'archived') continue;
      const score = cosine(src, emb);
      if (score >= minSimilarity) hits.push({ id, score });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }
  async findTopSemanticPairs(itemIds: string[], minSimilarity = 0.72, maxPerItem = 3): Promise<SemanticPair[]> {
    if (itemIds.length < 2) return [];
    const ids = itemIds.filter((id) => this.embeddings.has(id));
    const pairs = new Map<string, SemanticPair>();
    for (const id of ids) {
      const near = ids
        .filter((o) => o !== id)
        .map((o) => ({ o, score: cosine(this.embeddings.get(id)!, this.embeddings.get(o)!) }))
        .sort((x, y) => y.score - x.score)
        .slice(0, maxPerItem)
        .filter((n) => n.score >= minSimilarity);
      for (const { o, score } of near) {
        const [a, b] = id < o ? [id, o] : [o, id];
        const key = `${a}|${b}`;
        const prev = pairs.get(key);
        if (!prev || prev.score < score) pairs.set(key, { a, b, score });
      }
    }
    return [...pairs.values()].sort((x, y) => y.score - x.score);
  }
  private readReminderState(): Record<
    string,
    {
      itemId?: string;
      ownerToken?: string;
      leaseToken?: string;
      leaseUntil?: string;
      nextRetryAt?: string;
      lastError?: string;
      permanentFailure?: boolean;
      updatedAt?: string;
    }
  > {
    const raw = this.settings.get(REMINDER_DISPATCH_STATE_KEY) as
      | {
          reminders?: Record<
            string,
            {
              itemId?: string;
              ownerToken?: string;
              leaseToken?: string;
              leaseUntil?: string;
              nextRetryAt?: string;
              lastError?: string;
              permanentFailure?: boolean;
              updatedAt?: string;
            }
          >;
        }
      | undefined;
    const entries = raw && typeof raw === 'object' && raw.reminders ? { ...raw.reminders } : {};
    const activeIds = new Set(
      this.reminders.filter((r) => r.status === 'scheduled' || r.status === 'snoozed').map((r) => r.id),
    );
    for (const id of Object.keys(entries)) {
      if (!activeIds.has(id)) delete entries[id];
    }
    return entries;
  }

  private writeReminderState(
    reminders: Record<
      string,
      {
        itemId?: string;
        ownerToken?: string;
        leaseToken?: string;
        leaseUntil?: string;
        nextRetryAt?: string;
        lastError?: string;
        permanentFailure?: boolean;
        updatedAt?: string;
      }
    >,
  ) {
    this.settings.set(REMINDER_DISPATCH_STATE_KEY, { reminders });
  }

  async scheduleReminder(itemId: string, triggerAt: Date, status: ReminderStatus = 'scheduled') {
    await this.cancelReminders(itemId);
    const r: Reminder = { id: randomUUID(), item_id: itemId, trigger_at: triggerAt, status, attempts: 0, last_sent_at: null, created_at: this.tick() };
    this.reminders.push(r);
    return r;
  }
  async cancelReminders(itemId: string) {
    for (const r of this.reminders) if (r.item_id === itemId && (r.status === 'scheduled' || r.status === 'snoozed')) r.status = 'cancelled';
  }
  async listDueReminders(now: Date, options: ListDueRemindersOptions = {}): Promise<DueReminder[]> {
    const state = this.readReminderState();
    const nowMs = now.getTime();
    const limit =
      options.limit === undefined || !Number.isFinite(options.limit)
        ? 500
        : Math.min(500, Math.max(1, Math.trunc(options.limit)));
    const after = options.after;
    const cmpOrder = (a: Reminder, b: Reminder): number => {
      const t = a.trigger_at.getTime() - b.trigger_at.getTime();
      if (t !== 0) return t;
      const c = a.created_at.getTime() - b.created_at.getTime();
      if (c !== 0) return c;
      const aId = a.id.toLowerCase();
      const bId = b.id.toLowerCase();
      return aId < bId ? -1 : aId > bId ? 1 : 0;
    };
    const isAfterCursor = (r: Reminder, cur: DueReminderCursor): boolean => {
      const t = r.trigger_at.getTime() - cur.triggerAt.getTime();
      if (t !== 0) return t > 0;
      const c = r.created_at.getTime() - cur.createdAt.getTime();
      if (c !== 0) return c > 0;
      return r.id.toLowerCase() > cur.id.toLowerCase();
    };
    return this.reminders
      .filter((r) => {
        if (r.status !== 'scheduled' && r.status !== 'snoozed') return false;
        if (r.trigger_at.getTime() > nowMs) return false;
        if (r.attempts >= MAX_REMINDER_ATTEMPTS) return false;
        const entry = state[r.id];
        if (entry?.permanentFailure) return false;
        if (entry?.nextRetryAt && Date.parse(entry.nextRetryAt) > nowMs) return false;
        if (entry?.leaseUntil && Date.parse(entry.leaseUntil) > nowMs) return false;
        if (after && !isAfterCursor(r, after)) return false;
        return true;
      })
      .sort(cmpOrder)
      .map((r) => ({ reminder: { ...r }, item: this.items.get(r.item_id)! }))
      .filter((d) => d.item && (d.item.status === 'open' || d.item.status === 'needs_review'))
      .slice(0, limit)
      .map((d) => ({ reminder: d.reminder, item: { ...d.item } }));
  }
  async claimReminders(
    ids: string[],
    leaseToken: string,
    now: Date,
    leaseMs: number,
    options: ClaimRemindersOptions = {},
  ): Promise<DueReminder[]> {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0 || !leaseToken || leaseMs <= 0) return [];
    const renewOnly = Boolean(options.renewOnly);
    const state = this.readReminderState();
    const nowMs = now.getTime();
    const leaseUntilIso = new Date(nowMs + leaseMs).toISOString();

    const itemsLeasedByOthers = new Set<string>();
    for (const entry of Object.values(state)) {
      if (
        entry.itemId &&
        entry.leaseToken &&
        entry.leaseToken !== leaseToken &&
        entry.leaseUntil &&
        Date.parse(entry.leaseUntil) > nowMs
      ) {
        itemsLeasedByOthers.add(entry.itemId);
      }
    }

    const byId = new Map(this.reminders.map((r) => [r.id, r]));
    const claimed: DueReminder[] = [];
    for (const id of uniqueIds) {
      const r = byId.get(id);
      if (!r || (r.status !== 'scheduled' && r.status !== 'snoozed')) continue;
      if (r.trigger_at.getTime() > nowMs || r.attempts >= MAX_REMINDER_ATTEMPTS) continue;
      const item = this.items.get(r.item_id);
      if (!item || (item.status !== 'open' && item.status !== 'needs_review')) continue;
      const entry = state[id];
      if (entry?.permanentFailure) continue;
      if (entry?.nextRetryAt && Date.parse(entry.nextRetryAt) > nowMs) continue;
      if (renewOnly) {
        if (!entry || entry.leaseToken !== leaseToken || !entry.leaseUntil || Date.parse(entry.leaseUntil) <= nowMs) {
          continue;
        }
      } else if (entry?.leaseUntil && Date.parse(entry.leaseUntil) > nowMs && entry.leaseToken !== leaseToken) {
        continue;
      }
      if (itemsLeasedByOthers.has(item.id)) continue;

      state[id] = {
        ...entry,
        itemId: item.id,
        ownerToken: leaseToken,
        leaseToken,
        leaseUntil: leaseUntilIso,
        updatedAt: now.toISOString(),
      };
      claimed.push({ reminder: { ...r }, item: { ...item } });
    }
    this.writeReminderState(state);
    return claimed;
  }
  async markRemindersSent(ids: string[], at: Date, leaseToken?: string) {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return;
    if (leaseToken !== undefined && !leaseToken) return;
    const state = this.readReminderState();
    const atMs = at.getTime();
    const eligibleSet = new Set(
      uniqueIds.filter((id) => {
        const entry = state[id];
        if (leaseToken !== undefined) {
          return entry?.leaseToken === leaseToken;
        }
        if (entry?.leaseToken && entry.leaseUntil && Date.parse(entry.leaseUntil) > atMs) {
          return false;
        }
        return true;
      }),
    );
    if (eligibleSet.size === 0) return;

    for (const r of this.reminders) {
      if (!eligibleSet.has(r.id)) continue;
      if ((r.status === 'scheduled' || r.status === 'snoozed') && r.trigger_at.getTime() <= atMs) {
        Object.assign(r, { status: 'sent', attempts: r.attempts + 1, last_sent_at: at });
      }
      delete state[r.id];
    }
    for (const id of eligibleSet) {
      delete state[id];
    }
    this.writeReminderState(state);
  }
  async failReminders(ids: string[], failure: ReminderFailure) {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return;
    if (failure.leaseToken !== undefined && !failure.leaseToken) return;
    const state = this.readReminderState();
    const atMs = failure.at.getTime();
    const eligibleSet = new Set(
      uniqueIds.filter((id) => {
        const entry = state[id];
        if (failure.leaseToken !== undefined) {
          return Boolean(
            entry &&
              entry.leaseToken === failure.leaseToken &&
              entry.leaseUntil &&
              Date.parse(entry.leaseUntil) > atMs,
          );
        }
        if (entry?.leaseToken && entry.leaseUntil && Date.parse(entry.leaseUntil) > atMs) {
          return false;
        }
        return true;
      }),
    );
    if (eligibleSet.size === 0) return;

    for (const r of this.reminders) {
      if (!eligibleSet.has(r.id)) continue;
      if ((r.status !== 'scheduled' && r.status !== 'snoozed') || r.trigger_at.getTime() > atMs) {
        delete state[r.id];
        continue;
      }
      r.attempts += 1;
      const exhausted = Boolean(failure.permanent) || r.attempts >= MAX_REMINDER_ATTEMPTS;
      const prevOwner = failure.leaseToken ?? state[r.id]?.ownerToken;
      state[r.id] = {
        itemId: r.item_id,
        ...(prevOwner ? { ownerToken: prevOwner } : {}),
        lastError: failure.error.slice(0, 300),
        updatedAt: failure.at.toISOString(),
        ...(exhausted
          ? { permanentFailure: true }
          : failure.nextRetryAt
            ? { nextRetryAt: failure.nextRetryAt.toISOString() }
            : {}),
      };
    }
    this.writeReminderState(state);
  }
  async releaseReminders(ids: string[], leaseToken: string, now: Date = new Date(), deferUntil?: Date) {
    const targetSet = new Set(ids);
    if (targetSet.size === 0 || !leaseToken) return;
    const nowMs = now.getTime();
    const state = this.readReminderState();
    for (const id of targetSet) {
      const entry = state[id];
      if (!entry || entry.leaseToken !== leaseToken) continue;
      const leaseStillValid = Boolean(entry.leaseUntil && Date.parse(entry.leaseUntil) > nowMs);
      const next = { ...entry, ownerToken: entry.ownerToken ?? leaseToken };
      delete next.leaseToken;
      delete next.leaseUntil;
      if (deferUntil && leaseStillValid) {
        const deferIso = deferUntil.toISOString();
        if (!next.nextRetryAt || Date.parse(next.nextRetryAt) < deferUntil.getTime()) {
          next.nextRetryAt = deferIso;
        }
      }
      next.updatedAt = now.toISOString();
      state[id] = next;
    }
    this.writeReminderState(state);
  }
  async completeReminders(itemId: string) {
    for (const r of this.reminders) if (r.item_id === itemId && r.status !== 'cancelled' && r.status !== 'done') r.status = 'done';
  }
  async addCorrection(c: NewCorrection) {
    this.corrections.push({ id: randomUUID(), created_at: this.tick(), ...c });
  }
  async recentCorrections(limit: number) {
    return [...this.corrections]
      .reverse()
      .slice(0, limit)
      .map((c) => ({ ...c, item_title: this.items.get(c.item_id)?.title ?? null }));
  }
  async getSetting<T>(key: string) {
    return (this.settings.get(key) as T | undefined) ?? null;
  }
  async setSetting(key: string, value: unknown) {
    this.settings.set(key, value);
  }
  async exportAll() {
    return { items: [...this.items.values()] };
  }
  async ping() {
    return true;
  }

  activeReminders(itemId: string) {
    return this.reminders.filter((r) => r.item_id === itemId && (r.status === 'scheduled' || r.status === 'snoozed'));
  }
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface SentMessage {
  chatId: number;
  messageId: number;
  text: string;
  keyboard?: Keyboard;
  edited: boolean;
}

export class FakeMessenger implements Messenger {
  messages: SentMessage[] = [];
  private nextId = 1000;
  async send(chatId: number, text: string, keyboard?: Keyboard) {
    const messageId = this.nextId++;
    this.messages.push({ chatId, messageId, text, ...(keyboard ? { keyboard } : {}), edited: false });
    return messageId;
  }
  async edit(chatId: number, messageId: number, text: string, keyboard?: Keyboard) {
    this.messages.push({ chatId, messageId, text, ...(keyboard ? { keyboard } : {}), edited: true });
  }
}

export class FakeAi implements AiService {
  provider: AiService['provider'] = 'gemini';
  multimodal = true;
  isLocal = false;
  classifyCalls: ChatRequest[] = [];
  editCalls: ChatRequest[] = [];
  answerCalls: ChatRequest[] = [];
  classification: Classification | Error = { items: [], attachment_extractions: [] };
  editPatch: EditPatch = emptyPatch();
  embedResult: number[] | null | Error = new Array(768).fill(0.01);
  answerText = 'respuesta [1]';

  async classify(req: ChatRequest) {
    this.classifyCalls.push(req);
    if (this.classification instanceof Error) throw this.classification;
    return this.classification;
  }
  async interpretEdit(req: ChatRequest) {
    this.editCalls.push(req);
    return this.editPatch;
  }
  async answer(req: ChatRequest) {
    this.answerCalls.push(req);
    return this.answerText;
  }
  embedCalls: string[] = [];
  embedManyCalls: string[][] = [];
  async embed(text = '') {
    this.embedCalls.push(text);
    if (this.embedResult instanceof Error) throw this.embedResult;
    return this.embedResult;
  }
  async embedMany(texts: string[]) {
    this.embedManyCalls.push(texts);
    if (this.embedResult instanceof Error) throw this.embedResult;
    const r = this.embedResult;
    return texts.map(() => (r ? [...r] : null));
  }
}

export function emptyPatch(): EditPatch {
  return { scope: null, kind: null, title: null, priority: null, project_slug: null, tags: null, due_at: null, remind_at: null, status: null, note: null };
}

export function makeItem(overrides: Partial<Item> = {}): Item {
  const now = new Date('2026-12-15T15:00:00Z');
  return {
    id: randomUUID(),
    capture_id: null,
    scope: 'personal',
    kind: 'task',
    status: 'open',
    title: 'Llamar a Juan',
    summary: null,
    body_md: null,
    project_id: null,
    tags: [],
    people: [],
    priority: 'normal',
    due_at: null,
    remind_at: null,
    confidence: 0.9,
    telegram_chat_id: 42,
    telegram_receipt_msg_id: 500,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}
