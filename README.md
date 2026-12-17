# Silo

Silo convierte mensajes de Telegram en tareas, recordatorios y notas que podés buscar desde el chat o la web. Podés enviar texto, audios, fotos, enlaces y PDF.

Por ejemplo, si mandás *«Mañana a las 10 llamá al dentista y guardá la idea de armar una huerta»*, Silo puede separar el recordatorio de la idea.

[Instalación](#instalación) · [Uso diario](#guía-rápida-de-uso-diario) · [Configuración](#configuración) · [Arquitectura](docs/ARQUITECTURA.md) · [Roadmap](docs/ROADMAP.md)

## Instalación

Necesitás Git, Docker con Compose v2 o posterior y una cuenta de Telegram. Podés usar tu computadora o un servidor. Con la configuración inicial, Silo consulta Telegram mediante *polling*. No necesitás un dominio ni abrir puertos de entrada para recibir mensajes.

### 1. Prepará el proyecto

```bash
git clone https://github.com/kakashii13/silo.git
cd silo
cp .env.example .env
```

### 2. Completá el archivo `.env`

| Variable | Qué poner |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | El token que te entrega [@BotFather](https://t.me/BotFather) al crear un bot con `/newbot`. |
| `ALLOWED_TELEGRAM_USER_ID` | Tu ID numérico de Telegram. Podés consultarlo con [@userinfobot](https://t.me/userinfobot). |
| `POSTGRES_PASSWORD` | Una contraseña nueva. Podés generarla con `openssl rand -hex 32` para usarla directamente en la URL de conexión que arma Compose. |
| `GEMINI_API_KEY` | Una clave de [Google AI Studio](https://aistudio.google.com/apikey) si usás Gemini, el proveedor predeterminado. |
| `TIMEZONE` | Tu zona horaria para los recordatorios y resúmenes. |

Guardá las claves en privado. Con Compose, dejá `DATABASE_URL` como está.

**Dónde se procesan los datos.** Los mensajes del bot pasan por Telegram. Con Gemini, Silo envía el contenido al proveedor para procesarlo. Podés marcar una captura con `#privado` para excluirla de la IA o configurar [Ollama](#ia-local-con-ollama) antes de iniciar.

### 3. Iniciá Silo

```bash
docker compose up -d --build
docker compose ps
```

Silo prepara la base de datos al arrancar. Cuando esté listo, abrí [el estado del servicio](http://127.0.0.1:3100/health) desde el equipo donde corre Silo. Si algo falla, consultá `docker compose logs --tail=100 silo db`.

Mandá `/start` al bot, después *«Mañana a las 10 llamar al dentista»* y esperá la confirmación. La página principal devuelve 404 mientras la web esté desactivada.

### Activar la web

La web es opcional. Para usarla, cambiá `WEB_AUTH_MODE` a `token` en `.env` y asigná a `WEB_TOKEN` un secreto nuevo con al menos 16 caracteres. Podés generar otro con `openssl rand -hex 32`.

Ejecutá `docker compose up -d silo`, abrí [Silo](http://127.0.0.1:3100) en el mismo equipo e ingresá el token. Desde ahí podés revisar tareas, organizar proyectos y buscar notas. Las capturas web no generan un recibo en Telegram.

Si Silo corre en otro equipo con SSH, ejecutá en tu computadora el siguiente comando con tu usuario y servidor. Dejá la conexión abierta y usá el mismo enlace local.

```bash
ssh -N -L 3100:127.0.0.1:3100 usuario@servidor
```

Para publicar la web en un dominio, configurá HTTPS en un proxy inverso y mantené la autenticación activa. Consultá los [modos de acceso](#acceso-web).

### Actualizar

Desde la carpeta del proyecto, ejecutá `docker compose stop` y guardá una copia de `data/` antes de actualizar.

```bash
git pull --ff-only
docker compose up -d --build
```

Las migraciones se aplican al arrancar.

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

### Acceso web

- `off` desactiva la web y la API. Es el valor inicial.
- `token` usa el secreto de `WEB_TOKEN`.
- `cloudflare` requiere una aplicación de Cloudflare Access. Configurá el dominio del equipo y el identificador AUD en las variables de la tabla.
- `none` permite el acceso sin autenticación. Reservalo para pruebas locales aisladas.

### Webhook de Telegram

Si preferís recibir mensajes por webhook, publicá la ruta `/telegram/webhook` por HTTPS y configurá la URL base y un secreto aleatorio en `.env`. Telegram debe poder acceder a esa ruta sin iniciar sesión en la web.

```env
TELEGRAM_MODE=webhook
TELEGRAM_WEBHOOK_URL=https://silo.tu-dominio.com
TELEGRAM_WEBHOOK_SECRET=reemplazar-por-un-secreto-aleatorio
```

Silo registra `https://…/telegram/webhook` con ese secreto al arrancar.

### IA local con Ollama

Para usar el servicio incluido en Compose, configurá estas variables en lugar de la clave de Gemini.

```env
LLM_PROVIDER=ollama
OLLAMA_BASE_URL=http://ollama:11434/v1
OLLAMA_MODEL=qwen2.5:1.5b
OLLAMA_EMBEDDING_MODEL=nomic-embed-text
```

```bash
docker compose --profile local-ai up -d ollama
docker compose exec ollama ollama pull qwen2.5:1.5b
docker compose exec ollama ollama pull nomic-embed-text
docker compose --profile local-ai up -d --build
```

Con esta configuración los audios e imágenes quedan pendientes de revisión.

## Desarrollo y tests

Para ejecutar Silo fuera del contenedor necesitás Node.js 22 y pnpm 10. Completá `.env` como en la instalación y ajustá `DATABASE_URL` con la contraseña y el puerto local de Postgres. Si ya levantaste el bot con Compose, detenelo con `docker compose stop silo` para evitar dos instancias con el mismo token.

```bash
docker compose up -d db
pnpm install
pnpm dev
```

```bash
pnpm typecheck   # verifica los tipos
pnpm build       # compila el backend a dist/, copia las migraciones SQL y el frontend a dist/web
pnpm test        # vitest: atajos, ráfagas, RRF, horarios, prompts, pipeline, correcciones, dispatcher…
pnpm migrate     # corre migraciones sin levantar el bot
pnpm dev:web     # Vite con hot reload en :5173 (proxy de /api y /health a :3100)
```

`pnpm test` sirve el frontend compilado: corré `pnpm build` (o `pnpm build:web`) antes.

Los tests no necesitan red ni base: usan fakes en memoria del `Store`, del `Messenger` (Telegram) y del servicio de IA.

---

## Copias de seguridad

- Automático: `data/backups/silo-AAAA-MM-DD.json` (todas las tablas excepto los vectores, que se regeneran). Se conservan los últimos `BACKUP_RETENTION_DAYS`.
- Los archivos originales están en `data/uploads/`.
- Backup completo de Postgres cuando quieras:

```bash
docker compose exec -T db pg_dump -U silo silo | gzip > silo-$(date +%F).sql.gz
```

Para un respaldo fuera del servidor, sincronizá `data/backups` y `data/uploads` (ej. con `rclone` o `restic`).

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
