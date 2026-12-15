# 🗺️ Roadmap de Silo

Estado del proyecto y plan de trabajo. Silo es un segundo cerebro personal: capturás desde Telegram (o la Web App) y Silo transcribe, clasifica, recuerda y te deja buscar o preguntar.

Leyenda: `[x]` hecho · `[ ]` pendiente.

---

## ✅ Completado

### Fase 1 — Captura, clasificación y recordatorios

- [x] Bot privado de Telegram (whitelist) con long polling o webhook.
- [x] Captura de texto, notas de voz, fotos, PDFs, links y mensajes reenviados; ventana de ráfagas que agrupa mensajes seguidos en una sola captura.
- [x] Pipeline con IA (salida estructurada con Zod): resumen, ámbito trabajo/personal, tipo (tarea, recordatorio, idea, nota, doc), separación en ítems atómicos, fechas en hora local y proyecto.
- [x] Correcciones con botones y por reply, que alimentan ejemplos para clasificaciones futuras.
- [x] Recordatorios con posponer, briefing diario, cierre del día y modo silencio.
- [x] Búsqueda híbrida (full-text + vectorial con RRF) y `/preguntar` con fuentes citadas.
- [x] Privacidad: `#privado` nunca se envía a IA externa.
- [x] Todo en Postgres (datos, cola y cron con pg-boss, pgvector) y backups automáticos.

### Fase 2 — Web App (PWA)

- [x] PWA instalable con vistas Hoy, Pendientes, Buscar/Preguntar y Revisar, captura rápida y atajos de teclado.
- [x] Autenticación fail-closed: token con cookie HMAC, Cloudflare Access (JWT RS256 verificado contra JWKS) o sin auth para redes privadas.
- [x] Defensa CSRF, CSP estricta (`script-src 'self'`) y headers de seguridad.

### Deep RAG

- [x] Chunking de documentos largos (PDFs y notas) con embeddings por fragmento.
- [x] Búsqueda y respuestas que usan los fragmentos relevantes, con extractos visibles en los resultados.

### Gestión de proyectos

- [x] Crear, editar (nombre, ámbito, alias, descripción), archivar y reactivar proyectos desde la API y la Web App.

### Vínculos y grafo de conocimiento

- [x] Vínculos manuales entre ítems con tipo de relación (relacionado, bloquea, deriva de, parte de) y nota.
- [x] Relacionados automáticos (similitud semántica, personas, etiquetas y proyecto).
- [x] Mapa interactivo (Canvas 2D con simulación de fuerzas, filtros, búsqueda y foco).

### Importador de Notion

- [x] Importación selectiva, de solo lectura e idempotente, con embeddings a ritmo controlado.

---

## 🧭 Silo Web 2.0 — Plan en 4 etapas

### Etapa 1 — Nueva base del frontend y página completa de ítem

- [x] Migración a **React + TypeScript + Vite + Tailwind**, compilado a archivos estáticos con nombres hasheados y servido por Hono (`/assets/*` inmutables). Las dependencias del frontend son sólo de build: cero memoria extra en el servidor.
- [x] Diseño editorial y sereno con tokens CSS compartidos (tema oscuro por defecto, claro y automático), íconos consistentes y layout responsive (sidebar en escritorio, barra inferior en móvil).
- [x] **Página completa de ítem** (`#item/:id`) que reemplaza el panel lateral:
  - [x] Lectura de Markdown GFM (tablas, bloques de código con botón Copiar, citas, enlaces seguros).
  - [x] Checklists interactivos que se guardan al instante (con rollback si falla).
  - [x] Índice automático (TOC) cuando hay tres o más encabezados.
  - [x] Modos **Leer / Editar / Dividida** (editor + vista previa en vivo), `Ctrl/⌘ + S` para guardar.
  - [x] Panel de propiedades (ámbito, tipo, estado, prioridad, proyecto, fecha, etiquetas, personas), adjuntos y Relacionados (vínculos manuales, sugeridos y buscador para vincular).
- [x] Migración completa de **Hoy**, **Pendientes** (con gestión de proyectos), **Revisar**, **Buscar / Preguntar (RAG)** y **Mapa** (cargado de forma diferida).

### Etapa 2 — Navegación de Segundo Cerebro ✅

- [x] API paginada y filtrable (`GET /api/items` con `limit`/`offset`, `total`/`hasMore`/`nextOffset` y filtros combinables: tipos, prioridad, etiqueta, persona, texto y orden) más `GET /api/facets` (etiquetas y personas frecuentes).
- [x] Conteos por proyecto (tareas abiertas, notas y docs, activos) para la navegación (`GET /api/projects?withCounts=true`).
- [x] Creación directa de ítems (`POST /api/items`) sin pasar por la IA, con embeddings y chunks en segundo plano.
- [x] Sidebar con proyectos y contadores, accesos rápidos (Capturar `N` / Nuevo `C`) y drawer en móvil.
- [x] **Hub por proyecto** (`#proyecto/:slug`): tareas, notas y docs, actividad reciente, mapa del proyecto y edición inline.
- [x] Vista **Biblioteca** (`#biblioteca`) para Notas, Docs e Ideas con filtros, nube de etiquetas, orden, lista/grilla y "Cargar más".
- [x] Vista **Tareas** rediseñada (`#tareas`, alias `#pendientes`): agrupaciones por fecha, proyecto, prioridad y estado, filtros combinables y posponer discreto.

### Etapa 3 — Productividad y orden ✅

- [x] Paleta de comandos (`Ctrl/⌘ + K`) para navegar (vistas y proyectos), saltar a ítems (búsqueda por título/resumen en Postgres, sin gastar IA) y ejecutar acciones (capturar, crear, silenciar, tema, ámbito, preguntar con RAG o búsqueda híbrida), 100 % por teclado.
- [x] Acciones en lote (`PATCH /api/items/bulk`): mover de proyecto (heredando el ámbito), cambiar ámbito/tipo/prioridad, agregar o quitar etiquetas, marcar hecho y archivar, con snapshot para **Deshacer**. Modo selección en Tareas, Biblioteca, hub de proyecto y Revisión semanal.
- [x] **Revisión semanal** guiada en la web (`#semanal`: KPIs, vencidas, para revisar, estancadas, sin proyecto, salud de proyectos y logros, accionables en el lugar; "Completar revisión") y resumen semanal por Telegram (`/semanal` y cron `WEEKLY_REVIEW_CRON`, domingos 18:00 por defecto).

### Etapa 4 — Pulido

- [ ] Pulido PWA y móvil (gestos, offline más rico, compartir hacia Silo).
- [ ] Identidad visual definitiva.
- [ ] Mejoras operativas (monitoreo, mantenimiento de índices, herramientas de limpieza).
