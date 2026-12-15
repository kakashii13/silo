import type {
  Attachment,
  CaptureStatus,
  ChunkSearchHit,
  Correction,
  DashboardStats,
  DueReminder,
  Item,
  ItemChunk,
  ItemListFilter,
  ItemPatch,
  NewAttachment,
  NewCapture,
  NewCorrection,
  NewItem,
  NewItemChunk,
  Project,
  ProjectPatch,
  RawCapture,
  Reminder,
  ReminderStatus,
  Scope,
  SearchHit,
  Store,
} from '../domain.js';
import { toVectorLiteral, withTransaction, type Pool } from './pool.js';

const ITEM_COLUMNS = `id, capture_id, scope, kind, status, title, summary, body_md, project_id, tags, people,
  priority, due_at, remind_at, confidence, telegram_chat_id, telegram_receipt_msg_id, created_at, updated_at`;

const PATCHABLE_ITEM_FIELDS: ReadonlyArray<keyof ItemPatch> = [
  'scope',
  'kind',
  'status',
  'title',
  'summary',
  'body_md',
  'project_id',
  'tags',
  'people',
  'priority',
  'due_at',
  'remind_at',
  'confidence',
];

const PATCHABLE_PROJECT_FIELDS: ReadonlyArray<keyof ProjectPatch> = ['scope', 'name', 'aliases', 'description', 'is_active'];

const ACTIVE_STATUSES = `('open', 'needs_review')`;

export class PgStore implements Store {
  constructor(private readonly pool: Pool) {}

  // ---------------------------------------------------------------- Capturas
  async createCapture(capture: NewCapture, attachments: NewAttachment[]): Promise<RawCapture> {
    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<RawCapture>(
        `INSERT INTO raw_captures (source, external_message_ids, raw_text, forwarded_meta)
         VALUES ($1, $2, $3, $4) RETURNING *`,
        [capture.source, capture.external_message_ids, capture.raw_text, JSON.stringify(capture.forwarded_meta)],
      );
      const created = rows[0]!;
      for (const a of attachments) {
        await client.query(
          `INSERT INTO attachments (capture_id, kind, storage_path, source_url, mime_type, original_filename, extracted_text, metadata)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            created.id,
            a.kind,
            a.storage_path ?? null,
            a.source_url ?? null,
            a.mime_type ?? null,
            a.original_filename ?? null,
            a.extracted_text ?? null,
            JSON.stringify(a.metadata ?? {}),
          ],
        );
      }
      return created;
    });
  }

  async getCapture(id: string): Promise<RawCapture | null> {
    const { rows } = await this.pool.query<RawCapture>('SELECT * FROM raw_captures WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  async setCaptureStatus(id: string, status: CaptureStatus, error: string | null = null): Promise<void> {
    await this.pool.query(
      `UPDATE raw_captures
          SET status = $2, error_message = $3,
              processed_at = CASE WHEN $2 IN ('processed', 'failed') THEN now() ELSE processed_at END
        WHERE id = $1`,
      [id, status, error],
    );
  }

  async incrementCaptureRetry(id: string): Promise<void> {
    await this.pool.query('UPDATE raw_captures SET retry_count = retry_count + 1 WHERE id = $1', [id]);
  }

  // ---------------------------------------------------------------- Adjuntos
  async listAttachments(captureId: string): Promise<Attachment[]> {
    const { rows } = await this.pool.query<Attachment>(
      'SELECT * FROM attachments WHERE capture_id = $1 ORDER BY created_at, id',
      [captureId],
    );
    return rows;
  }

  async updateAttachment(id: string, patch: { extracted_text?: string | null; metadata?: Record<string, unknown> }): Promise<void> {
    await this.pool.query(
      `UPDATE attachments
          SET extracted_text = COALESCE($2, extracted_text),
              metadata = metadata || COALESCE($3::jsonb, '{}'::jsonb)
        WHERE id = $1`,
      [id, patch.extracted_text ?? null, patch.metadata ? JSON.stringify(patch.metadata) : null],
    );
  }

  async linkAttachmentsToItem(captureId: string, itemId: string): Promise<void> {
    await this.pool.query('UPDATE attachments SET item_id = $2 WHERE capture_id = $1 AND item_id IS NULL', [captureId, itemId]);
  }

  async listAttachmentsByItem(itemId: string): Promise<Attachment[]> {
    const { rows } = await this.pool.query<Attachment>(
      'SELECT * FROM attachments WHERE item_id = $1 ORDER BY created_at, id',
      [itemId],
    );
    return rows;
  }

  async getAttachment(id: string): Promise<Attachment | null> {
    const { rows } = await this.pool.query<Attachment>('SELECT * FROM attachments WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  // ---------------------------------------------------------------- Proyectos
  async listProjects(activeOnly = true): Promise<Project[]> {
    const { rows } = await this.pool.query<Project>(
      `SELECT * FROM projects ${activeOnly ? 'WHERE is_active' : ''} ORDER BY scope, name`,
    );
    return rows;
  }

  async createProject(p: { scope: Scope; name: string; slug: string; aliases: string[]; description?: string | null }): Promise<Project> {
    const { rows } = await this.pool.query<Project>(
      `INSERT INTO projects (scope, name, slug, aliases, description)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (slug) DO UPDATE
         SET scope = EXCLUDED.scope, name = EXCLUDED.name, aliases = EXCLUDED.aliases, is_active = true
       RETURNING *`,
      [p.scope, p.name, p.slug, p.aliases, p.description ?? null],
    );
    return rows[0]!;
  }

  async getProject(id: string): Promise<Project | null> {
    const { rows } = await this.pool.query<Project>('SELECT * FROM projects WHERE id = $1', [id]);
    return rows[0] ?? null;
  }

  async updateProject(id: string, patch: ProjectPatch): Promise<Project> {
    const sets: string[] = [];
    const values: unknown[] = [id];
    for (const field of PATCHABLE_PROJECT_FIELDS) {
      if (patch[field] !== undefined) {
        values.push(patch[field]);
        sets.push(`${field} = $${values.length}`);
      }
    }
    if (sets.length === 0) {
      const current = await this.getProject(id);
      if (!current) throw new Error(`Proyecto ${id} no encontrado`);
      return current;
    }
    const { rows } = await this.pool.query<Project>(
      `UPDATE projects SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
      values,
    );
    if (!rows[0]) throw new Error(`Proyecto ${id} no encontrado`);
    return rows[0];
  }

  // ---------------------------------------------------------------- Ítems
  async insertItem(item: NewItem): Promise<Item> {
    const { rows } = await this.pool.query<Item>(
      `INSERT INTO items (capture_id, scope, kind, status, title, summary, body_md, project_id, tags, people,
                          priority, due_at, remind_at, confidence, telegram_chat_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING ${ITEM_COLUMNS}`,
      [
        item.capture_id ?? null,
        item.scope,
        item.kind,
        item.status,
        item.title,
        item.summary ?? null,
        item.body_md ?? null,
        item.project_id ?? null,
        item.tags ?? [],
        item.people ?? [],
        item.priority ?? 'normal',
        item.due_at ?? null,
        item.remind_at ?? null,
        item.confidence ?? null,
        item.telegram_chat_id ?? null,
      ],
    );
    return rows[0]!;
  }

  async getItem(id: string): Promise<Item | null> {
    const { rows } = await this.pool.query<Item>(`SELECT ${ITEM_COLUMNS} FROM items WHERE id = $1`, [id]);
    return rows[0] ?? null;
  }

  async getItemByReceipt(chatId: number, messageId: number): Promise<Item | null> {
    const { rows } = await this.pool.query<Item>(
      `SELECT ${ITEM_COLUMNS} FROM items WHERE telegram_receipt_msg_id = $2 AND telegram_chat_id = $1 LIMIT 1`,
      [chatId, messageId],
    );
    return rows[0] ?? null;
  }

  async updateItem(id: string, patch: ItemPatch): Promise<Item> {
    const sets: string[] = [];
    const values: unknown[] = [id];
    for (const field of PATCHABLE_ITEM_FIELDS) {
      if (field in patch) {
        values.push(patch[field] ?? null);
        sets.push(`${field} = $${values.length}`);
      }
    }
    sets.push('updated_at = now()');
    const { rows } = await this.pool.query<Item>(
      `UPDATE items SET ${sets.join(', ')} WHERE id = $1 RETURNING ${ITEM_COLUMNS}`,
      values,
    );
    if (!rows[0]) throw new Error(`Ítem ${id} no encontrado`);
    return rows[0];
  }

  async setItemEmbedding(id: string, embedding: number[]): Promise<void> {
    await this.pool.query('UPDATE items SET embedding = $2::vector WHERE id = $1', [id, toVectorLiteral(embedding)]);
  }

  async setItemReceipt(id: string, chatId: number, messageId: number): Promise<void> {
    await this.pool.query('UPDATE items SET telegram_chat_id = $2, telegram_receipt_msg_id = $3 WHERE id = $1', [
      id,
      chatId,
      messageId,
    ]);
  }

  async getItemsByIds(ids: string[]): Promise<Item[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.pool.query<Item>(`SELECT ${ITEM_COLUMNS} FROM items WHERE id = ANY($1::uuid[])`, [ids]);
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id)).filter((r): r is Item => Boolean(r));
  }

  async listItemsByCapture(captureId: string): Promise<Item[]> {
    const { rows } = await this.pool.query<Item>(`SELECT ${ITEM_COLUMNS} FROM items WHERE capture_id = $1 ORDER BY created_at, id`, [captureId]);
    return rows;
  }

  async privateItemIds(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT i.id FROM items i JOIN raw_captures c ON c.id = i.capture_id
        WHERE i.id = ANY($1::uuid[]) AND COALESCE((c.forwarded_meta->'overrides'->>'isPrivate')::boolean, false)`,
      [ids],
    );
    return new Set(rows.map((r) => r.id));
  }

  // ---------------------------------------------------------------- Listados
  async listDueItems(until: Date): Promise<Item[]> {
    const { rows } = await this.pool.query<Item>(
      `SELECT ${ITEM_COLUMNS} FROM items
        WHERE status IN ${ACTIVE_STATUSES}
          AND COALESCE(due_at, remind_at) IS NOT NULL
          AND COALESCE(due_at, remind_at) <= $1
        ORDER BY COALESCE(due_at, remind_at) ASC
        LIMIT 100`,
      [until],
    );
    return rows;
  }

  async listPending(scope?: Scope, limit = 30): Promise<Item[]> {
    const { rows } = await this.pool.query<Item>(
      `SELECT ${ITEM_COLUMNS} FROM items
        WHERE status = 'open' AND kind IN ('task', 'reminder')
          AND ($1::text IS NULL OR scope = $1)
        ORDER BY COALESCE(due_at, remind_at) ASC NULLS LAST, priority = 'high' DESC, created_at DESC
        LIMIT $2`,
      [scope ?? null, limit],
    );
    return rows;
  }

  async listNeedsReview(limit = 10): Promise<Item[]> {
    const { rows } = await this.pool.query<Item>(
      `SELECT ${ITEM_COLUMNS} FROM items WHERE status = 'needs_review' ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
    return rows;
  }

  async countNeedsReview(since?: Date): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM items WHERE status = 'needs_review' AND ($1::timestamptz IS NULL OR created_at >= $1)`,
      [since ?? null],
    );
    return rows[0]?.n ?? 0;
  }

  async listItems(filter: ItemListFilter = {}): Promise<Item[]> {
    const where: string[] = [];
    const values: unknown[] = [];
    const param = (v: unknown) => {
      values.push(v);
      return `$${values.length}`;
    };
    if (filter.status === 'active') where.push(`status IN ${ACTIVE_STATUSES}`);
    else if (filter.status) where.push(`status = ${param(filter.status)}`);
    else where.push(`status <> 'archived'`);
    if (filter.scope) where.push(`scope = ${param(filter.scope)}`);
    if (filter.kind) where.push(`kind = ${param(filter.kind)}`);
    if (filter.projectId === 'none') where.push('project_id IS NULL');
    else if (filter.projectId) where.push(`project_id = ${param(filter.projectId)}::uuid`);
    const order =
      filter.sort === 'recent'
        ? 'created_at DESC, id'
        : filter.status === 'done'
        ? 'updated_at DESC'
        : `COALESCE(due_at, remind_at) ASC NULLS LAST, priority = 'high' DESC, updated_at DESC`;
    const limit = clampLimit(filter.limit);
    const { rows } = await this.pool.query<Item>(
      `SELECT ${ITEM_COLUMNS} FROM items WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${param(limit)}`,
      values,
    );
    return rows;
  }

  async getStats(sinceDayStart: Date): Promise<DashboardStats> {
    const { rows } = await this.pool.query<DashboardStats>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'open' AND kind IN ('task', 'reminder'))::int AS "openTasks",
         COUNT(*) FILTER (WHERE status = 'needs_review')::int AS "needsReview",
         COUNT(*) FILTER (WHERE status = 'done' AND updated_at >= $1)::int AS "doneToday",
         COUNT(*) FILTER (WHERE status IN ${ACTIVE_STATUSES})::int AS "totalActive"
       FROM items`,
      [sinceDayStart],
    );
    return rows[0] ?? { openTasks: 0, needsReview: 0, doneToday: 0, totalActive: 0 };
  }

  // ---------------------------------------------------------------- Búsqueda
  async fullTextSearch(query: string, limit: number): Promise<SearchHit[]> {
    const { rows } = await this.pool.query<{ id: string; score: number }>(
      `SELECT id, ts_rank_cd(search_tsv, q) AS score
         FROM items, websearch_to_tsquery('spanish', $1) q
        WHERE status <> 'archived' AND search_tsv @@ q
        ORDER BY score DESC, created_at DESC
        LIMIT $2`,
      [query, limit],
    );
    return rows.map((r) => ({ id: r.id, score: Number(r.score) }));
  }

  async vectorSearch(embedding: number[], limit: number): Promise<SearchHit[]> {
    const { rows } = await this.pool.query<{ id: string; score: number }>(
      `SELECT id, 1 - (embedding <=> $1::vector) AS score
         FROM items
        WHERE status <> 'archived' AND embedding IS NOT NULL
        ORDER BY embedding <=> $1::vector
        LIMIT $2`,
      [toVectorLiteral(embedding), limit],
    );
    return rows.map((r) => ({ id: r.id, score: Number(r.score) }));
  }

  async fallbackSearch(query: string, limit: number): Promise<SearchHit[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM items
        WHERE status <> 'archived'
          AND (title ILIKE '%' || $1 || '%' OR summary ILIKE '%' || $1 || '%' OR body_md ILIKE '%' || $1 || '%'
               OR $1 = ANY(tags))
        ORDER BY created_at DESC LIMIT $2`,
      [query, limit],
    );
    return rows.map((r, i) => ({ id: r.id, score: 1 / (i + 1) }));
  }

  // ---------------------------------------------------------------- Chunks
  async replaceItemChunks(itemId: string, chunks: NewItemChunk[]): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await client.query('DELETE FROM item_chunks WHERE item_id = $1', [itemId]);
      for (const ch of chunks) {
        await client.query(
          `INSERT INTO item_chunks (item_id, attachment_id, chunk_index, source_label, content, embedding)
           VALUES ($1, $2, $3, $4, $5, $6::vector)`,
          [
            itemId,
            ch.attachment_id ?? null,
            ch.chunk_index,
            ch.source_label ?? null,
            ch.content,
            ch.embedding?.length ? toVectorLiteral(ch.embedding) : null,
          ],
        );
      }
    });
  }

  async fullTextSearchChunks(query: string, limit: number): Promise<ChunkSearchHit[]> {
    const { rows } = await this.pool.query<{ chunk_id: string; item_id: string; score: number }>(
      `SELECT c.id AS chunk_id, c.item_id, ts_rank_cd(c.search_tsv, q) AS score
         FROM item_chunks c
         JOIN items i ON i.id = c.item_id, websearch_to_tsquery('spanish', $1) q
        WHERE i.status <> 'archived' AND c.search_tsv @@ q
        ORDER BY score DESC, c.chunk_index ASC
        LIMIT $2`,
      [query, limit],
    );
    return rows.map((r) => ({ chunk_id: r.chunk_id, item_id: r.item_id, score: Number(r.score) }));
  }

  async vectorSearchChunks(embedding: number[], limit: number): Promise<ChunkSearchHit[]> {
    const { rows } = await this.pool.query<{ chunk_id: string; item_id: string; score: number }>(
      `SELECT c.id AS chunk_id, c.item_id, 1 - (c.embedding <=> $1::vector) AS score
         FROM item_chunks c
         JOIN items i ON i.id = c.item_id
        WHERE i.status <> 'archived' AND c.embedding IS NOT NULL
        ORDER BY c.embedding <=> $1::vector
        LIMIT $2`,
      [toVectorLiteral(embedding), limit],
    );
    return rows.map((r) => ({ chunk_id: r.chunk_id, item_id: r.item_id, score: Number(r.score) }));
  }

  async fallbackSearchChunks(query: string, limit: number): Promise<ChunkSearchHit[]> {
    const { rows } = await this.pool.query<{ chunk_id: string; item_id: string }>(
      `SELECT c.id AS chunk_id, c.item_id
         FROM item_chunks c
         JOIN items i ON i.id = c.item_id
        WHERE i.status <> 'archived' AND c.content ILIKE '%' || $1 || '%'
        ORDER BY i.created_at DESC, c.chunk_index ASC
        LIMIT $2`,
      [query, limit],
    );
    return rows.map((r, idx) => ({ chunk_id: r.chunk_id, item_id: r.item_id, score: 1 / (idx + 1) }));
  }

  async getChunksByIds(ids: string[]): Promise<ItemChunk[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.pool.query<ItemChunk>(
      `SELECT id, item_id, attachment_id, chunk_index, source_label, content, created_at
         FROM item_chunks WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id)).filter((r): r is ItemChunk => Boolean(r));
  }

  // ---------------------------------------------------------------- Recordatorios
  async scheduleReminder(itemId: string, triggerAt: Date, status: ReminderStatus = 'scheduled'): Promise<Reminder> {
    return withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE reminders SET status = 'cancelled' WHERE item_id = $1 AND status IN ('scheduled', 'snoozed')`,
        [itemId],
      );
      const { rows } = await client.query<Reminder>(
        'INSERT INTO reminders (item_id, trigger_at, status) VALUES ($1, $2, $3) RETURNING *',
        [itemId, triggerAt, status],
      );
      return rows[0]!;
    });
  }

  async cancelReminders(itemId: string): Promise<void> {
    await this.pool.query(
      `UPDATE reminders SET status = 'cancelled' WHERE item_id = $1 AND status IN ('scheduled', 'snoozed')`,
      [itemId],
    );
  }

  async listDueReminders(now: Date): Promise<DueReminder[]> {
    const { rows } = await this.pool.query<Reminder & { item: Item }>(
      `SELECT r.*, row_to_json(i_cols) AS item
         FROM reminders r
         JOIN LATERAL (
           SELECT ${ITEM_COLUMNS} FROM items i WHERE i.id = r.item_id
         ) i_cols ON true
        WHERE r.status IN ('scheduled', 'snoozed')
          AND r.trigger_at <= $1
          AND i_cols.status IN ${ACTIVE_STATUSES}
        ORDER BY r.trigger_at ASC
        LIMIT 50`,
      [now],
    );
    return rows.map(({ item, ...reminder }) => ({ reminder: reminder as Reminder, item: reviveItem(item) }));
  }

  async markRemindersSent(ids: string[], at: Date): Promise<void> {
    if (ids.length === 0) return;
    await this.pool.query(
      `UPDATE reminders SET status = 'sent', attempts = attempts + 1, last_sent_at = $2 WHERE id = ANY($1::uuid[])`,
      [ids, at],
    );
  }

  async completeReminders(itemId: string): Promise<void> {
    await this.pool.query(
      `UPDATE reminders SET status = 'done' WHERE item_id = $1 AND status IN ('scheduled', 'snoozed', 'sent')`,
      [itemId],
    );
  }

  // ---------------------------------------------------------------- Correcciones
  async addCorrection(c: NewCorrection): Promise<void> {
    await this.pool.query(
      'INSERT INTO corrections (item_id, raw_snippet, field, old_value, new_value) VALUES ($1, $2, $3, $4, $5)',
      [c.item_id, c.raw_snippet, c.field, c.old_value, c.new_value],
    );
  }

  async recentCorrections(limit: number): Promise<Array<Correction & { item_title: string | null }>> {
    const { rows } = await this.pool.query<Correction & { item_title: string | null }>(
      `SELECT c.*, i.title AS item_title
         FROM corrections c LEFT JOIN items i ON i.id = c.item_id
        ORDER BY c.created_at DESC LIMIT $1`,
      [limit],
    );
    return rows;
  }

  // ---------------------------------------------------------------- Ajustes
  async getSetting<T>(key: string): Promise<T | null> {
    const { rows } = await this.pool.query<{ value: T }>('SELECT value FROM settings WHERE key = $1', [key]);
    return rows[0]?.value ?? null;
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    await this.pool.query(
      `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, JSON.stringify(value)],
    );
  }

  // ---------------------------------------------------------------- Backup
  async exportAll(): Promise<Record<string, unknown[]>> {
    const q = async (sql: string) => (await this.pool.query(sql)).rows;
    return {
      projects: await q('SELECT * FROM projects ORDER BY created_at'),
      raw_captures: await q('SELECT * FROM raw_captures ORDER BY created_at'),
      // El embedding se omite: es regenerable y multiplica el tamaño del backup.
      items: await q(`SELECT ${ITEM_COLUMNS} FROM items ORDER BY created_at`),
      attachments: await q('SELECT * FROM attachments ORDER BY created_at'),
      reminders: await q('SELECT * FROM reminders ORDER BY created_at'),
      corrections: await q('SELECT * FROM corrections ORDER BY created_at'),
      settings: await q('SELECT * FROM settings ORDER BY key'),
    };
  }

  async ping(): Promise<boolean> {
    await this.pool.query('SELECT 1');
    return true;
  }
}

/** Acota el LIMIT de listados a 1..100 (default 50). */
export function clampLimit(limit: number | undefined, fallback = 50): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(100, Math.max(1, Math.trunc(limit)));
}

/** row_to_json devuelve fechas como string: las convertimos de nuevo a Date. */
function reviveItem(raw: Item): Item {
  const toDate = (v: unknown) => (v == null ? null : new Date(v as string));
  return {
    ...raw,
    due_at: toDate(raw.due_at),
    remind_at: toDate(raw.remind_at),
    created_at: new Date(raw.created_at as unknown as string),
    updated_at: new Date(raw.updated_at as unknown as string),
    telegram_chat_id: raw.telegram_chat_id == null ? null : Number(raw.telegram_chat_id),
    telegram_receipt_msg_id: raw.telegram_receipt_msg_id == null ? null : Number(raw.telegram_receipt_msg_id),
  };
}
