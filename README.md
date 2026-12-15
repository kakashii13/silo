# 🧠 Silo

**Captura sin fricción y segundo cerebro personal vía un bot privado de Telegram.**

Le mandás a tu bot lo que sea —texto, nota de voz, foto, captura, PDF, link o un mensaje reenviado— y Silo lo transcribe, lo resume, lo clasifica (trabajo/personal, tarea/recordatorio/idea/nota/doc), lo separa en ítems atómicos, le pone fecha, te avisa en el momento justo y te deja buscarlo o preguntarle después.

> Fase 1 (MVP).

> 🗺️ Estado del proyecto y próximos pasos: ver [`docs/ROADMAP.md`](docs/ROADMAP.md).

---

## Índice

1. [Arquitectura](#arquitectura)
2. [Requisitos](#requisitos)
3. [Crear el bot y conseguir las claves](#crear-el-bot-y-conseguir-las-claves)
4. [Correr en local](#correr-en-local)
5. [Deploy en servidor propio (Docker Compose / Dockge)](#deploy-en-servidor-propio-docker-compose--dockge)
6. [Guía rápida de uso diario](#guía-rápida-de-uso-diario)
7. [Configuración](#configuración)
8. [Desarrollo y tests](#desarrollo-y-tests)
9. [Decisiones técnicas](#decisiones-técnicas)
10. [Backups y restauración](#backups-y-restauración)
11. [Problemas comunes](#problemas-comunes)

---

## Arquitectura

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
 Hono  GET /health          ◄── Uptime Kuma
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

### Estructura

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

---

## Requisitos

- **Para correr en Docker** (recomendado): Docker + Docker Compose v2. Nada más.
- **Para desarrollar**: Node 22+, pnpm 10 (`corepack enable`), y Docker para levantar Postgres.
- Una cuenta de Telegram y una API key de Gemini (gratis).

---

## Crear el bot y conseguir las claves

### 1. Crear el bot en @BotFather

1. En Telegram abrí [@BotFather](https://t.me/BotFather) y mandá `/newbot`.
2. Elegí un nombre (ej. *Silo*) y un usuario que termine en `bot` (ej. `mi_silo_bot`).
3. BotFather te da un token tipo `123456789:AAH...`. Eso va en `TELEGRAM_BOT_TOKEN`.
4. Recomendado:
   - `/setprivacy` → *Enable* (el bot no lee grupos).
   - `/setjoingroups` → *Disable* (nadie lo puede meter en grupos).
   - Los comandos (`/hoy`, `/buscar`, …) los registra Silo solo al arrancar.

### 2. Obtener tu `ALLOWED_TELEGRAM_USER_ID`

Mandale cualquier mensaje a [@userinfobot](https://t.me/userinfobot): te responde con tu **Id** numérico. Ese número va en `ALLOWED_TELEGRAM_USER_ID`. Silo ignora en silencio a cualquier otro usuario y cualquier chat que no sea privado.

### 3. API key de Gemini (gratis)

1. Entrá a [Google AI Studio → API keys](https://aistudio.google.com/apikey) con tu cuenta de Google.
2. *Create API key* → copiala en `GEMINI_API_KEY`.
3. El plan gratuito alcanza de sobra para uso personal (`gemini-3.5-flash` + `gemini-embedding-001`). Tené en cuenta que en el plan gratuito Google puede usar los datos para mejorar sus productos: para lo sensible usá `#privado` (no sale del servidor).

---

## Correr en local

```bash
cp .env.example .env          # completá TELEGRAM_BOT_TOKEN, ALLOWED_TELEGRAM_USER_ID, GEMINI_API_KEY, POSTGRES_PASSWORD
                               # y que DATABASE_URL use la misma contraseña
pnpm install
docker compose up -d db       # sólo Postgres+pgvector, expuesto en 127.0.0.1:5432
pnpm dev                      # migra al arrancar y queda escuchando (long polling)
```

> En Windows con PowerShell bloqueado por ExecutionPolicy usá `pnpm.cmd install`, `pnpm.cmd dev`, etc.

Abrí tu bot en Telegram, mandá `/start` y probá con algo como *"mañana a las 10 llamar a Juan por el presupuesto y comprar pilas"*.

Para probar todo en contenedores como en producción:

```bash
docker compose up -d --build
docker compose logs -f silo
curl http://localhost:3100/health
```

---

## Deploy en servidor propio (Docker Compose / Dockge)

### 1. Clonar el repo en el stack

```bash
git clone https://github.com/kakashii13/silo.git /opt/stacks/silo
```

Dockge detecta `/opt/stacks/silo/docker-compose.yml` automáticamente (si no aparece, *Scan Stacks Folder*).

### 2. Configurar el `.env`

En Dockge abrí el stack **silo** → pestaña **.env** y pegá el contenido de `.env.example` completo con tus valores. Importante:

- `POSTGRES_PASSWORD` alfanumérica (va dentro de la URL de conexión).
- ⚠️ **No uses el carácter `$`** en `POSTGRES_PASSWORD` ni en ningún valor del `.env`: Docker Compose interpreta `$var` como expansión de variable, el valor llega alterado y Postgres rechaza la autenticación.
- `SILO_BIND_HOST` (default `127.0.0.1`): interfaz donde se publica el puerto `3100`. Por defecto sólo es accesible desde el propio servidor; usá `0.0.0.0` o la IP de Tailscale si necesitás llegar desde otro equipo.
- Finales de línea LF en el `.env` (CRLF rompe los valores en Linux).
- `NODE_ENV=production`.
- No hace falta tocar `DATABASE_URL`: el compose la arma apuntando al servicio `db`.

### 3. Levantar

Botón **Deploy** en Dockge (equivale a `docker compose up -d --build`). La primera vez compila la imagen (~1–2 min en hardware modesto). Al arrancar Silo:

1. corre las migraciones (`schema_migrations`),
2. crea las colas y cron de pg-boss,
3. registra los comandos del bot y empieza el long polling.

Consumo esperado en reposo: Postgres ~60–120 MB, Silo ~90–150 MB (ambos con `mem_limit: 256m`).

### 4. Monitoreo con Uptime Kuma

Nuevo monitor:

- **Tipo**: HTTP(s) — *o* HTTP(s) - Keyword con keyword `"status":"ok"`
- **URL**: `http://127.0.0.1:3100/health` si Kuma corre con `network_mode: host`. Si Kuma corre en una red bridge, Silo publicado en `127.0.0.1` no le es accesible: poné `SILO_BIND_HOST=0.0.0.0` (o la IP de Tailscale) y usá `http://<ip-del-servidor>:3100/health`.
- **Intervalo**: 60 s

`/health` responde `200 {"status":"ok","db":true,"queue":true,...}` si Postgres y la cola responden, y `503` si algo falla.

### 5. Webhook (opcional)

Long polling es lo recomendado (no necesita dominio ni abrir puertos). Si algún día querés webhook (ej. con Cloudflare Tunnel, Tailscale Funnel o un reverse proxy con HTTPS):

```env
TELEGRAM_MODE=webhook
TELEGRAM_WEBHOOK_URL=https://silo.tu-dominio.com
TELEGRAM_WEBHOOK_SECRET=un-secreto-largo
```

Silo registra `https://…/telegram/webhook` con ese secreto al arrancar.

### 6. IA local con Ollama (opcional)

```bash
docker compose --profile local-ai up -d
docker compose exec ollama ollama pull qwen2.5:1.5b
docker compose exec ollama ollama pull nomic-embed-text
```

y en `.env`: `LLM_PROVIDER=ollama`, `OLLAMA_BASE_URL=http://ollama:11434/v1`, `OLLAMA_MODEL=qwen2.5:1.5b`. En servidores con poca RAM (< 4 GiB) sólo entran modelos muy chicos y la calidad baja bastante; los audios e imágenes se guardan crudos como *para revisar* (no hay STT local en esta fase).

### Actualizar

```bash
cd /opt/stacks/silo && git pull && docker compose up -d --build
```

(o en Dockge **Update** / **Deploy**, que hace el rebuild). Las migraciones nuevas se aplican solas.

---

## Guía rápida de uso diario

### Capturar

Mandá lo que sea, como te salga:

- *"mañana 9 llamar al contador por ganancias"* → ⏰ tarea de trabajo con recordatorio
- *nota de voz* → se transcribe y clasifica
- *foto de un ticket / captura de pantalla* → se describe y extrae el texto
- *PDF* → se extrae el texto y se resume
- *link* → se baja el artículo y se guarda un resumen buscable
- *mensaje reenviado* → se guarda con su origen

Si mandás varias cosas seguidas (texto + foto + audio, o un álbum), Silo espera 8 segundos y las junta en **una sola captura**. Si una captura tiene varias cosas independientes ("comprar pan y mandarle el informe a Ana"), se separa en **varios ítems**.

Primero ves `⏳ Procesando...` y a los segundos se convierte en el recibo:

```
✅ Llamar al contador por ganancias
💼 Trabajo · 📌 Tarea · 🗓 mañana 09:00
[💼⇄🏠] [📌 Tipo] [⏰ Fecha]
[📅 GCal] [✅ Hecho] [🗑️]
```

Si Silo duda (confianza < 0.75) o falta una fecha clara, lo guarda igual como **🟡 para revisar** con botones rápidos (`[💼 Trabajo] [🏠 Personal]` o `[Hoy 18h] [Mañana 9h] [Lunes 9h] [Sin fecha]`). Nunca se pierde nada.

### Atajos (opcionales)

| Atajo | Efecto |
|---|---|
| `w:` / `p:` | trabajo / personal |
| `t:` `r:` `i:` `n:` `d:` | tarea, recordatorio, idea, nota, doc |
| `#privado` | se guarda crudo, **no** se envía a la IA externa, queda para revisar |

Se combinan: `w: t: revisar contrato de ACME`.

### Corregir

- **Un toque**: botones del recibo (ámbito, tipo, fecha, hecho, eliminar/deshacer).
- **Respondiendo al recibo** con lenguaje natural: *"es personal y pasalo al viernes 10hs"*, *"prioridad alta"*, *"agregá que traiga los papeles"*.

Cada corrección se guarda y se usa como ejemplo para que la próxima clasificación salga mejor.

### Recordatorios y rituales

- Los recordatorios salen agrupados con `[✅ Hecho] [⏰ +2h] [📅 Mañana 9h] [📆 +1 sem]`.
- Los de **trabajo** sólo llegan en horario laboral (08:30–19:30, lun–vie); los **personales** no llegan de noche (23:00–07:30).
- **08:30** briefing: vencidos + hoy, separado Trabajo (días hábiles) / Personal, y cuántos quedan para revisar.
- **19:00** cierre: sólo si quedaron capturas del día para revisar.
- **03:00** backup JSON automático (se guardan los últimos 14 días).
- **Domingos 18:00** revisión semanal (`WEEKLY_REVIEW_CRON`): logros de la semana, vencidas, estancadas, para revisar, sin proyecto y proyectos sin movimiento. Respeta `/silencio`; `WEEKLY_REVIEW_CRON=off` la desactiva.

### Comandos

| Comando | Qué hace |
|---|---|
| `/hoy` | vencidos + hoy, Trabajo / Personal |
| `/pendientes [trabajo\|personal]` | tareas y recordatorios abiertos |
| `/revisar` | capturas para confirmar, con botones |
| `/semanal [trabajo\|personal]` | revisión semanal: logros, vencidas, estancadas y proyectos quietos |
| `/buscar <texto>` | búsqueda híbrida (palabras + significado) |
| `/preguntar <pregunta>` o empezar con `¿` | respuesta citando tus notas `[1] [2]` |
| `/proyectos` | lista de proyectos |
| `/proyecto nuevo trabajo Migración ERP [erp,sap]` | crea proyecto con alias |
| `/silencio 2` · `/silencio 0` | pausa avisos 2 h · reactivar |
| `/ayuda` | ayuda |

---

## Configuración

Todas las variables están documentadas en [`.env.example`](.env.example). Las más importantes:

| Variable | Default | Descripción |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | — | token de @BotFather (obligatorio) |
| `ALLOWED_TELEGRAM_USER_ID` | — | tu id de Telegram (obligatorio) |
| `LLM_PROVIDER` | `gemini` | `gemini` \| `ollama` \| `openai-compatible` |
| `GEMINI_API_KEY` | — | obligatorio con gemini |
| `GEMINI_MODEL` | `gemini-3.5-flash` | modelo de chat/multimodal |
| `GEMINI_FALLBACK_MODELS` | `gemini-3.5-flash-lite,gemini-3.1-flash-lite` | modelos de fallback (coma) ante 503/429/timeout; vacío = sin fallback |
| `LLM_TIMEOUT_MS` | `30000` | timeout por intento al LLM (multimodal: mínimo 60000) |
| `TIMEZONE` | `America/Argentina/Buenos_Aires` | zona para fechas y cron |
| `WEEKLY_REVIEW_CRON` | `0 18 * * 0` | revisión semanal por Telegram (en `TIMEZONE`); `off` o vacío la desactiva |
| `WORK_HOURS_START/END`, `WORK_DAYS` | `08:30`/`19:30`, `1,2,3,4,5` | horario laboral |
| `BURST_WINDOW_MS` | `8000` | ventana de agrupación de ráfagas |
| `CONFIDENCE_THRESHOLD` | `0.75` | debajo → *para revisar* |
| `PORT` | `3100` | HTTP (`/health`) |
| `SILO_PORT` | `3100` | puerto publicado en el host |
| `SILO_BIND_HOST` | `127.0.0.1` | interfaz del host donde se publica `SILO_PORT` (`0.0.0.0` = toda la red) |
| `WEB_AUTH_MODE` | `off` | Web App (PWA): `off` \| `token` \| `cloudflare` \| `none` (ver abajo) |
| `WEB_TOKEN` | — | obligatorio con `token` (mín. 16 caracteres) |
| `CF_ACCESS_TEAM_DOMAIN` | — | obligatorio con `cloudflare` (ej. `miequipo.cloudflareaccess.com`) |
| `CF_ACCESS_AUD` | — | obligatorio con `cloudflare`: *Application Audience (AUD) Tag* |
| `CF_ACCESS_ALLOWED_EMAILS` | vacío | emails permitidos (coma); vacío = cualquiera que Access autorice |

### Web App (PWA)

Silo sirve una Web App instalable (React + TypeScript + Vite + Tailwind, compilada a archivos estáticos con nombres hasheados que Hono sirve desde `dist/web`) con 7 vistas — **Hoy**, **Tareas** (agrupaciones por prioridad, proyecto, fecha o estado y filtros combinables), **Biblioteca** (Notas, Docs e Ideas con filtros, etiquetas, lista/grilla y paginación), **Buscar** (búsqueda híbrida + preguntar con RAG), **Revisar**, **Mapa** (grafo de conocimiento) y **Semanal** (revisión semanal guiada: KPIs, vencidas, para revisar, estancadas, sin proyecto, salud de proyectos y logros, todo accionable en el lugar) —, una **paleta de comandos** (`Ctrl/⌘ + K`: vistas, proyectos, ítems, acciones, preguntar o buscar), **acciones en lote** (modo *Seleccionar* en Tareas, Biblioteca, hub de proyecto y Semanal: mover de proyecto heredando el ámbito, ámbito, tipo, prioridad, etiquetas, hecho y archivar, con *Deshacer*), un **sidebar con proyectos** y contadores, un **hub por proyecto** (`#proyecto/:slug`: tareas, notas y docs, actividad y mapa) y una **página completa por ítem** (`#item/:id`) con lectura Markdown/GFM, checklists interactivos, índice automático, modos Leer / Editar / Dividida, propiedades y relacionados. Captura con IA (`N`), creación directa sin IA (`C`), atajos `1`–`7`, `/`, `Esc`, `Ctrl/⌘ + K` y `Ctrl/⌘ + S`. Las dependencias del frontend son sólo de build (`devDependencies`): el contenedor final no carga React ni Vite en memoria.

Es **fail-closed**: con `WEB_AUTH_MODE=off` (default) no se monta nada y `/api/*` devuelve 404. Para activarla:

- **`cloudflare`** (recomendado si ya publicás Silo por un Cloudflare Tunnel): creá una aplicación *Self-hosted* en Cloudflare Zero Trust → Access para el hostname de Silo, con una política que sólo te incluya a vos. Copiá el *AUD tag* a `CF_ACCESS_AUD` y el dominio del team a `CF_ACCESS_TEAM_DOMAIN`. Silo verifica la firma RS256 del JWT `Cf-Access-Jwt-Assertion` contra `https://<team>/cdn-cgi/access/certs` (cache 10 min), además de `iss`, `aud`, `exp` y la lista opcional de emails; sin JWT válido, hasta el HTML responde 401. **Excluí `/telegram/webhook` y `/health` de la aplicación de Access** (con una app *Bypass* para esas rutas) para que Telegram y Uptime Kuma sigan llegando.
- **`token`**: definí `WEB_TOKEN` (ej. `openssl rand -hex 32`). El shell carga y pide el token; la sesión es una cookie `HttpOnly; SameSite=Lax` (`Secure` detrás de HTTPS) derivada por HMAC, nunca el token en sí. También acepta `Authorization: Bearer <token>`.
- **`none`**: sin autenticación; sólo para puertos ligados a `127.0.0.1` o a Tailscale.

Las mutaciones exigen el header `X-Requested-With: fetch` (o Bearer) como defensa CSRF; todas las respuestas llevan CSP estricta (`script-src 'self'`), `X-Frame-Options: DENY`, `nosniff` y `Referrer-Policy: no-referrer`, y `/api/*` va con `Cache-Control: no-store`. Las capturas hechas desde la web se procesan igual que las de Telegram pero no generan recibo en el chat.

> ⚠️ No uses el carácter `$` en ningún valor del `.env` (sobre todo `POSTGRES_PASSWORD`): Docker Compose lo interpreta como expansión de variable y rompe la autenticación con Postgres.

---

## Desarrollo y tests

```bash
pnpm install
pnpm typecheck   # tsc estricto, 0 errores
pnpm test        # vitest: atajos, ráfagas, RRF, horarios, prompts, pipeline, correcciones, dispatcher…
pnpm build       # compila el backend a dist/, copia las migraciones SQL y el frontend a dist/web
pnpm migrate     # corre migraciones sin levantar el bot
pnpm dev:web     # Vite con hot reload en :5173 (proxy de /api y /health a :3100)
```

`pnpm test` sirve el frontend compilado: corré `pnpm build` (o `pnpm build:web`) antes.

Los tests no necesitan red ni base: usan fakes en memoria del `Store`, del `Messenger` (Telegram) y del servicio de IA.

---

## Decisiones técnicas

- **Todo en Postgres**: datos, cola y cron (pg-boss), búsqueda full-text (`tsvector` español generado) y vectorial (`pgvector` HNSW coseno). Un solo servicio que respaldar y monitorear; sin Redis.
- **`vector(768)`**: compatible con Gemini (`outputDimensionality: 768`), `nomic-embed-text` y OpenAI con `dimensions`. Si un proveedor devuelve otra dimensión, el embedding se omite (con warning) y la búsqueda degrada a full-text.
- **Búsqueda híbrida con RRF** (`k=60`): fusiona posiciones, no puntajes, así no hay que calibrar `ts_rank` contra coseno. Si no hay embeddings → full-text; si full-text no encuentra nada → `ILIKE`.
- **Salida estructurada con Zod** vía `generateText({ output: Output.object(...) })` (AI SDK v7; `generateObject` está deprecado).
- **Fechas en hora local**: el LLM devuelve `YYYY-MM-DDTHH:mm` sin offset y Silo lo interpreta en `TIMEZONE` con luxon. Evita errores de offset del modelo.
- **Nunca se pierde una captura**: primero se persiste `raw_captures` + archivos, después se encola. El job es idempotente (no duplica ítems en reintentos), reintenta 3 veces con backoff y en el último fallo crea un ítem *para revisar* con el texto original.
- **Privacidad**: `#privado` no se manda a la IA externa (ni para clasificar, ni para embeddings, ni en el contexto de `/preguntar`, ni en ediciones por reply). Tampoco se descargan sus links.
- **Liviano**: `linkedom` en vez de jsdom, `unpdf` (PDF.js puro JS) en vez de binarios, `NODE_OPTIONS=--max-old-space-size=192`, pool de 5 conexiones + 3 de pg-boss.
- **Testeable**: la lógica vive en funciones puras o con dependencias inyectadas (`Store`, `Messenger`, `AiService`).

---

## Backups y restauración

- Automático: `data/backups/silo-AAAA-MM-DD.json` (todas las tablas excepto los vectores, que se regeneran). Se conservan los últimos `BACKUP_RETENTION_DAYS`.
- Los archivos originales están en `data/uploads/`.
- Backup completo de Postgres cuando quieras:

```bash
docker compose exec db pg_dump -U silo silo | gzip > silo-$(date +%F).sql.gz
```

Para un respaldo fuera del servidor, sincronizá `/opt/stacks/silo/data/backups` y `data/uploads` (ej. con `rclone` o `restic`).

---

## Problemas comunes

| Síntoma | Causa probable |
|---|---|
| El bot no responde | `ALLOWED_TELEGRAM_USER_ID` incorrecto (mirá los logs: "Update de usuario no autorizado") o token inválido |
| `Configuración inválida` al arrancar | falta alguna variable obligatoria; el mensaje dice cuál |
| `/health` en 503 | Postgres caído o sin espacio; `docker compose logs db` |
| `EACCES` al guardar archivos | permisos de `data/uploads`; el servicio `init-perms` los corrige al hacer deploy |
| Todo queda "para revisar" | la IA está fallando (cuota, key); revisá logs de `silo` |
| `409 Conflict: terminated by other getUpdates` | hay otra instancia del bot corriendo con el mismo token (ej. `pnpm dev` en tu PC y la instancia en tu servidor) |

---

## Licencia

[MIT](LICENSE) © 2026 kakashi
