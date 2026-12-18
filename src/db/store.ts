import type {
  Attachment,
  CaptureStatus,
  ChunkSearchHit,
  ClaimRemindersOptions,
  Correction,
  DashboardStats,
  DueReminder,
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
} from '../domain.js';
import { MAX_REMINDER_ATTEMPTS, REMINDER_DISPATCH_STATE_KEY } from '../domain.js';
import { toVectorLiteral, withTransaction, type Pool, type PoolClient } from './pool.js';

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
                          priority, due_at, remind_at, confidence, telegram_chat_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, COALESCE($16::timestamptz, now()))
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
        item.created_at ?? null,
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

  async findItemByExternalId(source: string, externalId: string): Promise<Item | null> {
    const cols = ITEM_COLUMNS.split(',')
      .map((c) => `i.${c.trim()}`)
      .join(', ');
    const { rows } = await this.pool.query<Item>(
      `SELECT ${cols}
         FROM items i
         JOIN raw_captures rc ON rc.id = i.capture_id
        WHERE rc.source = $1 AND $2 = ANY(rc.external_message_ids)
        ORDER BY i.created_at ASC
        LIMIT 1`,
      [source, externalId],
    );
    return rows[0] ?? null;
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
    const { where, values, param } = buildItemWhere(filter);
    const limit = clampLimit(filter.limit, 50, 200);
    const offset = clampOffset(filter.offset);
    const { rows } = await this.pool.query<Item>(
      `SELECT ${ITEM_COLUMNS} FROM items WHERE ${where} ORDER BY ${itemOrderBy(filter)} LIMIT ${param(limit)} OFFSET ${param(offset)}`,
      values,
    );
    return rows;
  }

  async countItems(filter: ItemListFilter = {}): Promise<number> {
    const { where, values } = buildItemWhere(filter);
    const { rows } = await this.pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM items WHERE ${where}`, values);
    return Number(rows[0]?.n ?? 0);
  }

  async projectItemCounts(): Promise<Record<string, ProjectItemCounts>> {
    const { rows } = await this.pool.query<{ key: string; open_tasks: number; knowledge: number; total_active: number }>(
      `SELECT COALESCE(project_id::text, 'none') AS key,
              COUNT(*) FILTER (WHERE status IN ${ACTIVE_STATUSES} AND kind IN ('task', 'reminder'))::int AS open_tasks,
              COUNT(*) FILTER (WHERE status IN ${ACTIVE_STATUSES} AND kind IN ('note', 'doc', 'idea'))::int AS knowledge,
              COUNT(*) FILTER (WHERE status IN ${ACTIVE_STATUSES})::int AS total_active
         FROM items
        WHERE status <> 'archived'
        GROUP BY 1`,
    );
    const out: Record<string, ProjectItemCounts> = {};
    for (const r of rows) {
      out[r.key] = { openTasks: Number(r.open_tasks), knowledge: Number(r.knowledge), totalActive: Number(r.total_active) };
    }
    return out;
  }

  async projectActivity(since: Date): Promise<ProjectActivity[]> {
    const { rows } = await this.pool.query<{ project_id: string; done_since: number; last_activity_at: Date | null }>(
      `SELECT project_id::text AS project_id,
              COUNT(*) FILTER (WHERE status = 'done' AND updated_at >= $1)::int AS done_since,
              MAX(updated_at) FILTER (WHERE status <> 'archived') AS last_activity_at
         FROM items
        WHERE project_id IS NOT NULL
        GROUP BY project_id`,
      [since],
    );
    return rows.map((r) => ({ project_id: r.project_id, done_since: Number(r.done_since), last_activity_at: r.last_activity_at ?? null }));
  }

  async listItemFacets(filter: ItemFacetFilter = {}): Promise<ItemFacets> {
    const { where, values } = buildItemWhere({ ...filter, status: filter.status ?? 'active' }, true);
    const facet = async (column: 'tags' | 'people', limit: number): Promise<FacetValue[]> => {
      const { rows } = await this.pool.query<{ value: string; count: number }>(
        `SELECT MIN(val) AS value, COUNT(*)::int AS count
           FROM items, unnest(items.${column}) AS val
          WHERE ${where} AND btrim(val) <> ''
          GROUP BY LOWER(val)
          ORDER BY COUNT(*) DESC, LOWER(MIN(val)) ASC
          LIMIT ${limit}`,
        values,
      );
      return rows.map((r) => ({ value: r.value, count: Number(r.count) }));
    };
    const [tags, people] = await Promise.all([facet('tags', 40), facet('people', 30)]);
    return { tags, people };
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
  async fullTextSearch(query: string, limit: number, scope?: Scope): Promise<SearchHit[]> {
    const { rows } = await this.pool.query<{ id: string; score: number }>(
      `SELECT id, ts_rank_cd(search_tsv, q) AS score
         FROM items, websearch_to_tsquery('spanish', $1) q
        WHERE status <> 'archived' AND ($3::text IS NULL OR scope::text = $3) AND search_tsv @@ q
        ORDER BY score DESC, created_at DESC
        LIMIT $2`,
      [query, limit, scope ?? null],
    );
    return rows.map((r) => ({ id: r.id, score: Number(r.score) }));
  }

  async vectorSearch(embedding: number[], limit: number, scope?: Scope): Promise<SearchHit[]> {
    const { rows } = await this.pool.query<{ id: string; score: number }>(
      `SELECT id, 1 - (embedding <=> $1::vector) AS score
         FROM items
        WHERE status <> 'archived' AND ($3::text IS NULL OR scope::text = $3) AND embedding IS NOT NULL
        ORDER BY embedding <=> $1::vector
        LIMIT $2`,
      [toVectorLiteral(embedding), limit, scope ?? null],
    );
    return rows.map((r) => ({ id: r.id, score: Number(r.score) }));
  }

  async fallbackSearch(query: string, limit: number, scope?: Scope): Promise<SearchHit[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM items
        WHERE status <> 'archived' AND ($3::text IS NULL OR scope::text = $3)
          AND (title ILIKE '%' || $1 || '%' OR summary ILIKE '%' || $1 || '%' OR body_md ILIKE '%' || $1 || '%'
               OR $1 = ANY(tags))
        ORDER BY created_at DESC LIMIT $2`,
      [query, limit, scope ?? null],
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

  async fullTextSearchChunks(query: string, limit: number, scope?: Scope): Promise<ChunkSearchHit[]> {
    const { rows } = await this.pool.query<{ chunk_id: string; item_id: string; score: number }>(
      `SELECT c.id AS chunk_id, c.item_id, ts_rank_cd(c.search_tsv, q) AS score
         FROM item_chunks c
         JOIN items i ON i.id = c.item_id, websearch_to_tsquery('spanish', $1) q
        WHERE i.status <> 'archived' AND ($3::text IS NULL OR i.scope::text = $3) AND c.search_tsv @@ q
        ORDER BY score DESC, c.chunk_index ASC
        LIMIT $2`,
      [query, limit, scope ?? null],
    );
    return rows.map((r) => ({ chunk_id: r.chunk_id, item_id: r.item_id, score: Number(r.score) }));
  }

  async vectorSearchChunks(embedding: number[], limit: number, scope?: Scope): Promise<ChunkSearchHit[]> {
    const { rows } = await this.pool.query<{ chunk_id: string; item_id: string; score: number }>(
      `SELECT c.id AS chunk_id, c.item_id, 1 - (c.embedding <=> $1::vector) AS score
         FROM item_chunks c
         JOIN items i ON i.id = c.item_id
        WHERE i.status <> 'archived' AND ($3::text IS NULL OR i.scope::text = $3) AND c.embedding IS NOT NULL
        ORDER BY c.embedding <=> $1::vector
        LIMIT $2`,
      [toVectorLiteral(embedding), limit, scope ?? null],
    );
    return rows.map((r) => ({ chunk_id: r.chunk_id, item_id: r.item_id, score: Number(r.score) }));
  }

  async fallbackSearchChunks(query: string, limit: number, scope?: Scope): Promise<ChunkSearchHit[]> {
    const { rows } = await this.pool.query<{ chunk_id: string; item_id: string }>(
      `SELECT c.id AS chunk_id, c.item_id
         FROM item_chunks c
         JOIN items i ON i.id = c.item_id
        WHERE i.status <> 'archived' AND ($3::text IS NULL OR i.scope::text = $3) AND c.content ILIKE '%' || $1 || '%'
        ORDER BY i.created_at DESC, c.chunk_index ASC
        LIMIT $2`,
      [query, limit, scope ?? null],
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

  // ---------------------------------------------------------------- Vínculos y vecinos
  async addItemLink(sourceId: string, targetId: string, relation: LinkRelation = 'related', note: string | null = null): Promise<ItemLink> {
    if (sourceId === targetId) throw new Error('Un ítem no puede vincularse consigo mismo');
    return withTransaction(this.pool, async (client) => {
      if (relation === 'related') {
        // 'related' es simétrico: si ya existe B→A, lo reutilizamos en vez de duplicar A→B.
        const { rows } = await client.query<ItemLink>(
          `UPDATE item_links SET note = $3
            WHERE source_id = $2 AND target_id = $1 AND relation = 'related'
            RETURNING *`,
          [sourceId, targetId, note],
        );
        if (rows[0]) return rows[0];
      }
      const { rows } = await client.query<ItemLink>(
        `INSERT INTO item_links (source_id, target_id, relation, note)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (source_id, target_id) DO UPDATE SET relation = EXCLUDED.relation, note = EXCLUDED.note
         RETURNING *`,
        [sourceId, targetId, relation, note],
      );
      return rows[0]!;
    });
  }

  async removeItemLink(a: string, b: string): Promise<void> {
    await this.pool.query(
      'DELETE FROM item_links WHERE (source_id = $1 AND target_id = $2) OR (source_id = $2 AND target_id = $1)',
      [a, b],
    );
  }

  async listItemLinks(itemId?: string): Promise<ItemLink[]> {
    const { rows } = itemId
      ? await this.pool.query<ItemLink>(
          'SELECT * FROM item_links WHERE source_id = $1 OR target_id = $1 ORDER BY created_at DESC',
          [itemId],
        )
      : await this.pool.query<ItemLink>('SELECT * FROM item_links ORDER BY created_at DESC LIMIT 1000');
    return rows;
  }

  async findSimilarItems(itemId: string, limit = 8, minSimilarity = 0.68): Promise<SearchHit[]> {
    const { rows } = await this.pool.query<{ id: string; score: number }>(
      `SELECT other.id, 1 - (other.embedding <=> src.embedding) AS score
         FROM items src
         JOIN items other ON other.id <> src.id
        WHERE src.id = $1
          AND src.embedding IS NOT NULL
          AND other.embedding IS NOT NULL
          AND other.status <> 'archived'
          AND 1 - (other.embedding <=> src.embedding) >= $3
        ORDER BY other.embedding <=> src.embedding
        LIMIT $2`,
      [itemId, limit, minSimilarity],
    );
    return rows.map((r) => ({ id: r.id, score: Number(r.score) }));
  }

  async findTopSemanticPairs(itemIds: string[], minSimilarity = 0.72, maxPerItem = 3): Promise<SemanticPair[]> {
    if (itemIds.length < 2) return [];
    const { rows } = await this.pool.query<{ a: string; b: string; score: number }>(
      `WITH src AS (
         SELECT id, embedding FROM items WHERE id = ANY($1::uuid[]) AND embedding IS NOT NULL
       ),
       nn AS (
         SELECT s.id AS src_id, n.id AS dst_id, n.score
           FROM src s
           CROSS JOIN LATERAL (
             SELECT o.id, 1 - (o.embedding <=> s.embedding) AS score
               FROM src o
              WHERE o.id <> s.id
              ORDER BY o.embedding <=> s.embedding
              LIMIT $3
           ) n
          WHERE n.score >= $2
       )
       SELECT LEAST(src_id, dst_id)::text AS a, GREATEST(src_id, dst_id)::text AS b, MAX(score) AS score
         FROM nn
        GROUP BY 1, 2
        ORDER BY score DESC`,
      [itemIds, minSimilarity, maxPerItem],
    );
    return rows.map((r) => ({ a: r.a, b: r.b, score: Number(r.score) }));
  }

  // ---------------------------------------------------------------- Recordatorios
  async scheduleReminder(itemId: string, triggerAt: Date, status: ReminderStatus = 'scheduled'): Promise<Reminder> {
    return withTransaction(this.pool, async (client) => {
      await client.query('SELECT id FROM items WHERE id = $1 FOR UPDATE', [itemId]);
      await client.query(
        `UPDATE reminders SET status = 'cancelled' WHERE item_id = $1 AND status IN ('scheduled', 'snoozed')`,
        [itemId],
      );
      const { rows } = await client.query<Reminder>(
        'INSERT INTO reminders (item_id, trigger_at, status) VALUES ($1, $2, $3) RETURNING *',
        [itemId, triggerAt, status],
      );
      return reviveReminder(rows[0]!);
    });
  }

  async cancelReminders(itemId: string): Promise<void> {
    await this.pool.query(
      `UPDATE reminders SET status = 'cancelled' WHERE item_id = $1 AND status IN ('scheduled', 'snoozed')`,
      [itemId],
    );
  }

  async listDueReminders(now: Date, options: ListDueRemindersOptions = {}): Promise<DueReminder[]> {
    const limit = clampLimit(options.limit, 500, 500);
    const after = options.after;
    if (after && !UUID_RE.test(after.id)) return [];
    const { rows } = await this.pool.query<Reminder & { item: Item }>(
      `SELECT r.*, row_to_json(i_cols) AS item
         FROM reminders r
         JOIN LATERAL (
           SELECT ${ITEM_COLUMNS} FROM items i WHERE i.id = r.item_id
         ) i_cols ON true
         LEFT JOIN settings s ON s.key = $3
        WHERE r.status IN ('scheduled', 'snoozed')
          AND r.trigger_at <= $1
          AND r.attempts < $2
          AND i_cols.status IN ${ACTIVE_STATUSES}
          AND COALESCE(NULLIF(s.value->'reminders'->(r.id::text)->>'permanentFailure', '')::boolean, false) = false
          AND (
            NULLIF(s.value->'reminders'->(r.id::text)->>'nextRetryAt', '') IS NULL
            OR NULLIF(s.value->'reminders'->(r.id::text)->>'nextRetryAt', '')::timestamptz <= $1
          )
          AND (
            NULLIF(s.value->'reminders'->(r.id::text)->>'leaseUntil', '') IS NULL
            OR NULLIF(s.value->'reminders'->(r.id::text)->>'leaseUntil', '')::timestamptz <= $1
          )
          AND (
            $4::timestamptz IS NULL
            OR (date_trunc('milliseconds', r.trigger_at), date_trunc('milliseconds', r.created_at), r.id)
             > (date_trunc('milliseconds', $4::timestamptz), date_trunc('milliseconds', $5::timestamptz), $6::uuid)
          )
        ORDER BY date_trunc('milliseconds', r.trigger_at) ASC, date_trunc('milliseconds', r.created_at) ASC, r.id ASC
        LIMIT ${limit}`,
      [
        now,
        MAX_REMINDER_ATTEMPTS,
        REMINDER_DISPATCH_STATE_KEY,
        after?.triggerAt ?? null,
        after?.createdAt ?? null,
        after?.id ?? null,
      ],
    );
    return rows.map(({ item, ...reminder }) => ({ reminder: reviveReminder(reminder as Reminder), item: reviveItem(item) }));
  }

  async claimReminders(
    ids: string[],
    leaseToken: string,
    now: Date,
    leaseMs: number,
    options: ClaimRemindersOptions = {},
  ): Promise<DueReminder[]> {
    const uniqueIds = uniqueValidUuids(ids);
    if (uniqueIds.length === 0 || !leaseToken || leaseMs <= 0) return [];
    const renewOnly = Boolean(options.renewOnly);
    const nowMs = now.getTime();
    const leaseUntilIso = new Date(nowMs + leaseMs).toISOString();
    return withReminderDispatchLock(this.pool, now, async (client, state) => {
      const { rows } = await client.query<Reminder & { item: Item }>(
        `SELECT r.*, row_to_json(i_cols) AS item
           FROM reminders r
           JOIN LATERAL (
             SELECT ${ITEM_COLUMNS} FROM items i WHERE i.id = r.item_id
           ) i_cols ON true
          WHERE r.id = ANY($1::uuid[])
            AND r.status IN ('scheduled', 'snoozed')
            AND r.trigger_at <= $2
            AND r.attempts < $3
            AND i_cols.status IN ${ACTIVE_STATUSES}`,
        [uniqueIds, now, MAX_REMINDER_ATTEMPTS],
      );
      const byId = new Map(
        rows.map(({ item, ...reminder }) => [
          String(reminder.id),
          { reminder: reviveReminder(reminder as Reminder), item: reviveItem(item) },
        ]),
      );

      const itemsLeasedByOthers = new Set<string>();
      for (const entry of Object.values(state.reminders)) {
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

      const claimed: DueReminder[] = [];
      let dirty = false;
      for (const id of uniqueIds) {
        const due = byId.get(id);
        if (!due) continue;
        const entry = state.reminders[id];
        if (entry?.permanentFailure) continue;
        if (entry?.nextRetryAt && Date.parse(entry.nextRetryAt) > nowMs) continue;
        if (renewOnly) {
          if (!entry || entry.leaseToken !== leaseToken || !entry.leaseUntil || Date.parse(entry.leaseUntil) <= nowMs) {
            continue;
          }
        } else if (entry?.leaseUntil && Date.parse(entry.leaseUntil) > nowMs && entry.leaseToken !== leaseToken) {
          continue;
        }
        if (itemsLeasedByOthers.has(due.item.id)) continue;

        state.reminders[id] = {
          ...entry,
          itemId: due.item.id,
          ownerToken: leaseToken,
          leaseToken,
          leaseUntil: leaseUntilIso,
          updatedAt: now.toISOString(),
        };
        dirty = true;
        claimed.push(due);
      }
      return { result: claimed, dirty };
    });
  }

  async markRemindersSent(ids: string[], at: Date, leaseToken?: string): Promise<void> {
    const uniqueIds = uniqueValidUuids(ids);
    if (uniqueIds.length === 0) return;
    if (leaseToken !== undefined && !leaseToken) return;
    const atMs = at.getTime();
    await withReminderDispatchLock(this.pool, at, async (client, state) => {
      const eligibleIds = uniqueIds.filter((id) => {
        const entry = state.reminders[id];
        if (leaseToken !== undefined) {
          return entry?.leaseToken === leaseToken;
        }
        if (entry?.leaseToken && entry.leaseUntil && Date.parse(entry.leaseUntil) > atMs) {
          return false;
        }
        return true;
      });
      if (eligibleIds.length === 0) return { result: undefined, dirty: false };

      await client.query(
        `UPDATE reminders
            SET status = 'sent', attempts = attempts + 1, last_sent_at = $2
          WHERE id = ANY($1::uuid[])
            AND status IN ('scheduled', 'snoozed')
            AND trigger_at <= $2`,
        [eligibleIds, at],
      );
      let dirty = false;
      for (const id of eligibleIds) {
        if (id in state.reminders) {
          delete state.reminders[id];
          dirty = true;
        }
      }
      return { result: undefined, dirty };
    });
  }

  async failReminders(ids: string[], failure: ReminderFailure): Promise<void> {
    const uniqueIds = uniqueValidUuids(ids);
    if (uniqueIds.length === 0) return;
    if (failure.leaseToken !== undefined && !failure.leaseToken) return;
    const atMs = failure.at.getTime();
    await withReminderDispatchLock(this.pool, failure.at, async (client, state) => {
      const eligibleIds = uniqueIds.filter((id) => {
        const entry = state.reminders[id];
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
      });
      if (eligibleIds.length === 0) return { result: undefined, dirty: false };

      const { rows } = await client.query<{ id: string; item_id: string; attempts: number }>(
        `UPDATE reminders
            SET attempts = attempts + 1
          WHERE id = ANY($1::uuid[])
            AND status IN ('scheduled', 'snoozed')
            AND trigger_at <= $2
          RETURNING id::text AS id, item_id::text AS item_id, attempts`,
        [eligibleIds, failure.at],
      );
      let dirty = false;
      for (const row of rows) {
        const exhausted = Boolean(failure.permanent) || Number(row.attempts) >= MAX_REMINDER_ATTEMPTS;
        const prevOwner = failure.leaseToken ?? state.reminders[row.id]?.ownerToken;
        const nextEntry: ReminderDispatchEntry = {
          itemId: row.item_id,
          ...(prevOwner ? { ownerToken: prevOwner } : {}),
          lastError: failure.error.slice(0, 300),
          updatedAt: failure.at.toISOString(),
        };
        if (exhausted) {
          nextEntry.permanentFailure = true;
        } else if (failure.nextRetryAt) {
          nextEntry.nextRetryAt = failure.nextRetryAt.toISOString();
        }
        state.reminders[row.id] = nextEntry;
        dirty = true;
      }
      const activeUpdated = new Set(rows.map((r) => r.id));
      for (const id of eligibleIds) {
        if (!activeUpdated.has(id) && id in state.reminders) {
          delete state.reminders[id];
          dirty = true;
        }
      }
      return { result: undefined, dirty };
    });
  }

  async releaseReminders(ids: string[], leaseToken: string, now: Date = new Date(), deferUntil?: Date): Promise<void> {
    const uniqueIds = uniqueValidUuids(ids);
    if (uniqueIds.length === 0 || !leaseToken) return;
    const nowMs = now.getTime();
    await withReminderDispatchLock(this.pool, now, async (_client, state) => {
      let dirty = false;
      for (const id of uniqueIds) {
        const entry = state.reminders[id];
        if (!entry || entry.leaseToken !== leaseToken) continue;
        const leaseStillValid = Boolean(entry.leaseUntil && Date.parse(entry.leaseUntil) > nowMs);
        const next: ReminderDispatchEntry = {
          ...entry,
          ownerToken: entry.ownerToken ?? leaseToken,
        };
        delete next.leaseToken;
        delete next.leaseUntil;
        if (deferUntil && leaseStillValid) {
          const deferIso = deferUntil.toISOString();
          if (!next.nextRetryAt || Date.parse(next.nextRetryAt) < deferUntil.getTime()) {
            next.nextRetryAt = deferIso;
          }
        }
        next.updatedAt = now.toISOString();
        state.reminders[id] = next;
        dirty = true;
      }
      return { result: undefined, dirty };
    });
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
      item_links: await q('SELECT * FROM item_links ORDER BY created_at'),
    };
  }

  async ping(): Promise<boolean> {
    await this.pool.query('SELECT 1');
    return true;
  }
}

/** Acota el LIMIT de listados a 1..max (default 50, máx. 100; el grafo pide hasta 200). */
export function clampLimit(limit: number | undefined, fallback = 50, max = 100): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(limit)));
}

/** Acota el OFFSET de listados a 0..10 000. */
export function clampOffset(offset: number | undefined): number {
  if (offset === undefined || !Number.isFinite(offset)) return 0;
  return Math.max(0, Math.min(10_000, Math.trunc(offset)));
}

/** Escapa los comodines de LIKE (barra invertida, % y _) para buscar el texto literal. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * WHERE compartido por listItems/countItems/listItemFacets. Devuelve la cláusula y los valores
 * posicionales; `param` permite seguir agregando valores (LIMIT/OFFSET).
 */
function buildItemWhere(filter: ItemListFilter, qualified = false) {
  const values: unknown[] = [];
  const param = (v: unknown) => {
    values.push(v);
    return `$${values.length}`;
  };
  const col = (name: string) => (qualified ? `items.${name}` : name);
  const where: string[] = [];
  if (filter.status === 'active') where.push(`${col('status')} IN ${ACTIVE_STATUSES}`);
  else if (filter.status) where.push(`${col('status')} = ${param(filter.status)}`);
  else where.push(`${col('status')} <> 'archived'`);
  if (filter.scope) where.push(`${col('scope')} = ${param(filter.scope)}`);
  if (filter.kind) where.push(`${col('kind')} = ${param(filter.kind)}`);
  if (filter.kinds && filter.kinds.length > 0) where.push(`${col('kind')} = ANY(${param(filter.kinds)}::text[])`);
  if (filter.priority) where.push(`${col('priority')} = ${param(filter.priority)}`);
  if (filter.projectId === 'none') where.push(`${col('project_id')} IS NULL`);
  else if (filter.projectId) where.push(`${col('project_id')} = ${param(filter.projectId)}::uuid`);
  if (filter.tag) where.push(`EXISTS (SELECT 1 FROM unnest(${col('tags')}) AS t WHERE LOWER(t) = LOWER(${param(filter.tag)}))`);
  if (filter.person) where.push(`EXISTS (SELECT 1 FROM unnest(${col('people')}) AS p WHERE LOWER(p) = LOWER(${param(filter.person)}))`);
  if (filter.updatedSince) where.push(`${col('updated_at')} >= ${param(filter.updatedSince)}::timestamptz`);
  if (filter.updatedBefore) where.push(`${col('updated_at')} < ${param(filter.updatedBefore)}::timestamptz`);
  if (filter.createdSince) where.push(`${col('created_at')} >= ${param(filter.createdSince)}::timestamptz`);
  if (filter.period) {
    const { field, from, before, missing } = filter.period;
    const column = field === 'due_at' ? `COALESCE(${col('due_at')}, ${col('remind_at')})` : col(field === 'updated_at' ? 'updated_at' : 'created_at');
    if (missing) where.push(column + ' IS NULL');
    if (from) where.push(column + ' >= ' + param(from));
    if (before) where.push(column + ' < ' + param(before));
  }
  const q = filter.q?.trim();
  if (q) {
    const pattern = param(`%${escapeLike(q)}%`);
    where.push(`(${col('title')} ILIKE ${pattern} OR COALESCE(${col('summary')}, '') ILIKE ${pattern})`);
  }
  return { where: where.join(' AND '), values, param };
}

function itemOrderBy(filter: ItemListFilter): string {
  switch (filter.sort) {
    case 'recent':
      return 'created_at DESC, id';
    case 'updated':
      return 'updated_at DESC, id';
    case 'priority':
      return `CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, COALESCE(due_at, remind_at) ASC NULLS LAST, updated_at DESC, id`;
    case 'title':
      return 'LOWER(title) ASC, id';
    default:
      return filter.status === 'done'
        ? 'updated_at DESC, id'
        : `COALESCE(due_at, remind_at) ASC NULLS LAST, priority = 'high' DESC, updated_at DESC, id`;
  }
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

function reviveReminder(raw: Reminder): Reminder {
  return {
    ...raw,
    trigger_at: raw.trigger_at instanceof Date ? raw.trigger_at : new Date(raw.trigger_at as unknown as string),
    last_sent_at:
      raw.last_sent_at == null
        ? null
        : raw.last_sent_at instanceof Date
          ? raw.last_sent_at
          : new Date(raw.last_sent_at as unknown as string),
    created_at: raw.created_at instanceof Date ? raw.created_at : new Date(raw.created_at as unknown as string),
    attempts: Number(raw.attempts ?? 0),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uniqueValidUuids(ids: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (!UUID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

type ReminderDispatchEntry = {
  itemId?: string;
  ownerToken?: string;
  leaseToken?: string;
  leaseUntil?: string;
  nextRetryAt?: string;
  lastError?: string;
  permanentFailure?: boolean;
  updatedAt?: string;
};

type ReminderDispatchState = {
  reminders: Record<string, ReminderDispatchEntry>;
};

async function withReminderDispatchLock<T>(
  pool: Pool,
  now: Date,
  fn: (client: PoolClient, state: ReminderDispatchState) => Promise<{ result: T; dirty: boolean }>,
): Promise<T> {
  return withTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(727275, 1)');
    const { rows } = await client.query<{ value: ReminderDispatchState }>('SELECT value FROM settings WHERE key = $1', [
      REMINDER_DISPATCH_STATE_KEY,
    ]);
    const raw = rows[0]?.value;
    const reminders: Record<string, ReminderDispatchEntry> =
      raw && typeof raw === 'object' && raw.reminders && typeof raw.reminders === 'object' ? { ...raw.reminders } : {};
    const state: ReminderDispatchState = { reminders };

    let pruned = false;
    const trackedIds = Object.keys(state.reminders);
    const validTrackedIds: string[] = [];
    for (const id of trackedIds) {
      if (!UUID_RE.test(id)) {
        delete state.reminders[id];
        pruned = true;
      } else {
        validTrackedIds.push(id);
      }
    }
    if (validTrackedIds.length > 0) {
      const active = await client.query<{ id: string }>(
        `SELECT id::text AS id FROM reminders WHERE id = ANY($1::uuid[]) AND status IN ('scheduled', 'snoozed')`,
        [validTrackedIds],
      );
      const activeSet = new Set(active.rows.map((r) => r.id));
      for (const id of validTrackedIds) {
        if (!activeSet.has(id)) {
          delete state.reminders[id];
          pruned = true;
        }
      }
    }

    const { result, dirty } = await fn(client, state);
    if (dirty || pruned) {
      await client.query(
        `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
        [REMINDER_DISPATCH_STATE_KEY, JSON.stringify(state), now],
      );
    }
    return result;
  });
}
