# Arquitectura

```
 Telegram ──(long polling / webhook)──► grammy bot ──┐
   ▲                                    (whitelist)   │
   │                                                  ▼
   │                                ventana de ráfagas (8 s) ─► raw_captures + attachments
   │                                descarga inmediata de archivos  (data/uploads/AAAA/MM/…)
   │                                                  │
   │                                           pg-boss: process-capture (3 intentos)
   │                                                  ▼
   │        ┌──────────── pipeline ────────────────────────────────────────────┐
   │        │ 1. extracción local: links (fetch+linkedom+Readability), PDFs    │
   │        │ 2. clasificación estructurada (Vercel AI SDK + Zod)              │
   │        │    · fecha/hora + día + TZ · proyectos + alias · atajos          │
   │        │    · últimas 12 correcciones como few-shot                       │
   │        │    · audio/imágenes/PDF multimodal (Gemini)                       │
   │        │ 3. 1..N ítems atómicos → items (+ reminders)                     │
   │        │ 4. recibo editando el "⏳ Procesando..."                          │
   │        │ 5. embeddings 768d (no bloqueante)                               │
   │        └──────────────────────────────────────────────────────────────────┘
   │                                                  │
   └──── recibos / recordatorios / briefing ◄── pg-boss cron (cada minuto, 8:30, 19:00, 3:00, dom 18:00)

 PostgreSQL 16 + pgvector  ◄── todo: datos, cola (pg-boss), búsqueda full-text + vectorial
 Hono  GET /health          ◄── Monitor HTTP
```

| Pieza | Elección |
|---|---|
| Runtime | Node 22 + TypeScript estricto, ESM |
| Telegram | `grammy` (long polling por defecto, webhook opcional) |
| HTTP | `hono` + `@hono/node-server` (`/health`, webhook, Web App PWA + API `/api/*`) |
| DB | PostgreSQL 16 + `pgvector` (`vector(768)`), `pg` |
| Cola / cron | `pg-boss` sobre el mismo Postgres (sin Redis) |
| IA | Vercel AI SDK (`ai`) + `@ai-sdk/google` / `@ai-sdk/openai-compatible` + `zod` |
| Extracción | `linkedom` + `@mozilla/readability` (links), `unpdf` (PDF) — sin jsdom ni navegadores |
| Fechas | `luxon` con `TIMEZONE` |
| Logs / config | `pino` + validación con `zod` |
| Tests | `vitest` |

## Estructura

```
src/
  index.ts                 arranque: migraciones, cola, bot, HTTP, apagado ordenado
  config.ts                validación de env vars (zod)
  domain.ts                tipos de dominio + contrato Store
  time.ts                  zona horaria, fechas rápidas, horario laboral, silencio
  ai/                      service.ts (proveedor agnóstico), prompts.ts, schemas.ts
  bot/                     bot.ts (comandos/handlers), ingest.ts (ráfagas+descargas),
                           format.ts (recibos, botones, callbacks), commands.ts
  db/                      pool.ts, store.ts (SQL), migrate.ts, migrations/001_init.sql
  extract/                 links.ts, pdf.ts, files.ts
  ingest/                  shortcuts.ts (atajos), burst.ts (ventana de ráfagas)
  pipeline/                process-capture.ts, corrections.ts (botones + reply), reminders.ts
  reminders/               dispatcher.ts (cada minuto), rituals.ts (briefing, cierre, backup), weekly.ts (revisión semanal)
  search/                  rrf.ts (Reciprocal Rank Fusion), hybrid.ts
  queue/boss.ts            colas y schedules de pg-boss
  http/server.ts           /health + webhook; api.ts (REST /api/*), auth.ts, web.ts (sirve dist/web)
web/                       frontend React + TypeScript + Vite + Tailwind (se compila a dist/web)
  src/views/               Hoy, Tareas, Biblioteca, Buscar, Revisar, Mapa, Semanal, Proyecto (#proyecto/:slug) e ítem (#item/:id)
  src/lib/markdown.ts      helpers puros (índice, checklists GFM, enlaces seguros)
docs/ROADMAP.md            estado y plan de etapas
tests/                     suite vitest (fakes en memoria, sin red ni DB)
```

## Decisiones técnicas

- **Todo en Postgres**: datos, cola y cron (pg-boss), búsqueda full-text (`tsvector` español generado) y vectorial (`pgvector` HNSW coseno). Un solo servicio que respaldar y monitorear; sin Redis.
- **`vector(768)`**: compatible con Gemini (`outputDimensionality: 768`), `nomic-embed-text` y OpenAI con `dimensions`. Si un proveedor devuelve otra dimensión, el embedding se omite (con warning) y la búsqueda degrada a full-text.
- **Búsqueda híbrida con RRF** (`k=60`): fusiona posiciones, no puntajes, así no hay que calibrar `ts_rank` contra coseno. Si no hay embeddings → full-text; si full-text no encuentra nada → `ILIKE`.
- **Salida estructurada con Zod** vía `generateText({ output: Output.object(...) })` (AI SDK v7; `generateObject` está deprecado).
- **Fechas en hora local**: el LLM devuelve `YYYY-MM-DDTHH:mm` sin offset y Silo lo interpreta en `TIMEZONE` con luxon. Evita errores de offset del modelo.
- **Persistencia de capturas**: primero se persiste `raw_captures` + archivos, después se encola. El job es idempotente (no duplica ítems en reintentos), reintenta 3 veces con backoff y en el último fallo crea un ítem *para revisar* con el texto original.
- **Privacidad**: `#privado` no se manda a la IA externa (ni para clasificar, ni para embeddings, ni en el contexto de `/preguntar`, ni en ediciones por reply). Tampoco se descargan sus links.
- **Liviano**: `linkedom` en vez de jsdom, `unpdf` (PDF.js puro JS) en vez de binarios, `NODE_OPTIONS=--max-old-space-size=192`, pool de 5 conexiones + 3 de pg-boss.
- **Testeable**: la lógica vive en funciones puras o con dependencias inyectadas (`Store`, `Messenger`, `AiService`).
