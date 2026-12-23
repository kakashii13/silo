# 🗺️ Roadmap de Silo

Silo es un asistente personal para recordar, organizar y delegar trabajo con seguimiento verificable.

## Estado actual

Corte del 22 de diciembre de 2026. Rama de trabajo `encargos-piloto`. Ver [guía de orquestación](../CLAUDE.md).

| Componente | Estado comprobado o último despliegue conocido |
|---|---|
| Versión activa | Interfaz y servidor de 331988b desde el 21 de diciembre, saludable. Conserva los valores privados de Finanzas de la instalación. |
| IA | Telemetría 009, presupuesto 010 y valoraciones 011 disponibles. Tope de USD 3/mes apagado. Falta diagnosticar Flash y contrastar costes. |
| Encargos | Comparación con catálogo ficticio en web y Telegram, en producción con las migraciones 012 y 013. Sin compras ni precios en vivo. |
| Encargos entre canales | En producción: un pedido por mensaje de origen, botones para elegir el ámbito en Telegram, y reintento web sin duplicar. Prueba real confirmada el 22 de diciembre con un encargo completado desde Telegram. Ver [Encargos](ENCARGOS.md#encargos-en-telegram). |
| Integraciones | En Git, sin conectar, están el adaptador de tiendas y el contrato de agentes de prueba. |
| Panel contextual | Respuestas locales con fuentes de la selección. El hilo del Asistente se pierde al salir. Hoy y Telegram ya comparten [memoria opcional por perfil y ámbito](GOOGLE.md#memoria-opcional). |

**Próxima entrega.** Poder conversar con Silo en lenguaje natural, retomar el hilo desde otro dispositivo y resolver una tarea cotidiana sin perder la rapidez de los recordatorios. Ver el [plan operativo](ROADMAP-ASISTENTE.md#próxima-entrega-propuesta).

### Prioridades de producto · 22 de diciembre

1. **Silo conversacional.** Responder preguntas generales y sobre datos propios, entender repreguntas y continuar en el Asistente web lo iniciado en Telegram. Reutilizar la memoria voluntaria de Hoy.
2. **Silo conectado.** Ampliar las consultas de Gmail, Calendar y Drive al contenido autorizado. Incorporar búsqueda web e investigación de productos, viajes y servicios con fuentes y fechas.
3. **Silo proactivo.** Preparar un resumen diario, seguir compromisos propios y respuestas pendientes de terceros, ayudar a planificar y enriquecer la revisión semanal. Respetar preferencias y evitar avisos repetidos.
4. **Silo autónomo.** Ampliar Encargos con investigaciones en segundo plano, agentes especializados y automatizaciones recurrentes sujetas a permisos, límites y confirmaciones.

Quedan en pausa el comparador específico de tres tiendas, los módulos independientes y los rediseños amplios. Se mantienen Asistente, Hoy, Actividad y Memoria, con un solo detalle por encargo.

**Validación de referencia.** Pasaron 831 pruebas con PostgreSQL 17, con Telegram y la red simulados. La auditoría con datos sintéticos cubrió 84 casos en cuatro anchos y ambos temas, sin desbordes, títulos principales duplicados ni errores de consola. Quedan 16 casos con algún objetivo táctil inferior a 44 px, incluidos enlaces. Falta un teléfono físico. La [auditoría inicial](AUDITORIA-31.md) describe la situación anterior.

Las secciones de sprints que siguen conservan el historial. Para decidir el próximo trabajo, usar este corte y el plan operativo.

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

### Etapa 4 — Identidad y experiencia móvil

- [x] Aplicar la propuesta provisional M2 Esfera. La PWA usa ocho franjas, el favicon usa tres y las fuentes Inter y Space Grotesk se sirven localmente.
- [ ] Validar la instalación, los íconos y la legibilidad de ambos temas en Android, en orientación horizontal y vertical.
- [x] Preparar el [primer avatar del búho de Silo](brand/silo-buho.png) con la paleta y las franjas de M2 Esfera.
- [ ] Probar el recorte circular del búho a 32 y 48 px y decidir si será la cara del bot.
- [ ] Revisar el símbolo a tamaños pequeños antes de definir la identidad final. Actualizar el avatar de Telegram cuando se apruebe.


- [ ] Pulido PWA y móvil (gestos, offline más rico, compartir hacia Silo).
- [ ] Mejoras operativas (monitoreo, mantenimiento de índices, herramientas de limpieza).


## Próximas entregas · 17 de diciembre de 2026

La entrega anterior de telemetría correspondía a fc23583. Pasaron 498 pruebas con PostgreSQL 17. La [auditoría de estabilidad](AUDITORIA-2026-12-17.md) documenta la base de las integraciones.

### Sprint 2.6 · Rendimiento y calidad · Seguimiento

- [x] Registrar cada tarea de IA y sus intentos con duración, causa, tokens y costo estimado. En producción desde el 21 de diciembre (4a43b38). Ver [Sistema](SISTEMA.md).
- [x] Límite mensual de gasto con reserva previa, panel de tareas y telemetría de los comandos manuales. En producción desde el 21 de diciembre (fc23583), con el límite apagado hasta conocer las causas de fallo de Flash.
- [x] Suspender temporalmente los modelos con fallos seguidos.
- [ ] Diagnosticar los tiempos de espera de Gemini Flash. En una prueba con dos fuentes, Flash Lite respondió tras fallar Flash y el total fue de 35,7 s.
- [ ] Comparar Flash y Flash Lite como modelo principal con las mismas consultas. Medir latencia mediana y p95, tokens, costo, reintentos y calidad de las citas.
- [ ] Ajustar la selección de evidencia y el presupuesto de contexto. Objetivo orientativo de 3 a 8 segundos para consultas habituales sin perder precisión.
- [x] Incorporar valoración positiva o negativa por respuesta y un motivo opcional. Migración 011.
- [ ] Validar en móvil las tarjetas, correcciones y creación de tareas con confirmación.

### Navegación de Silo 3

- [x] Cuatro destinos: Asistente (inicio), Hoy, Actividad y Memoria. Revisar y Semanal son pestañas de Hoy; Mapa, de Memoria. Tareas y Encargos, de Actividad. Finanzas y Compras quedan en Espacios, y en móvil dentro de Más.
- [x] Conservar los enlaces anteriores y los atajos 1 a 9. El 0 abre Asistente. Una ruta vacía o desconocida abre Asistente.
- [x] Integrar Asistente y Actividad con las API existentes. El hilo se conserva mientras se permanece en la vista. Los mensajes privados solo se guardan como nota o tarea.
- [x] Base visual V3 compartida: tokens, componentes y temas. Ver la [guía](UI-31.md).
- [x] Llevar a la composición V3 Hoy, Revisar, Semanal, Actividad, Tareas, Encargos, Biblioteca, Mapa, Proyecto e ítem.
- [x] Panel contextual de Silo, sin IA y con respuestas locales. Ver [contexto 3.1](CONTEXTO-31.md).
- [x] Registrar la selección de Proyecto, Encargos e ítem en el panel.
- [x] Finanzas, Compras y Configuración con la composición V3.
- [x] Selección de Finanzas y Compras en el panel, por mes, categoría y producto. Ver [qué responden](CONTEXTO-31.md#finanzas-y-compras).
- [x] Asistente, búsqueda, acceso y modales con los componentes compartidos. El panel responde con datos locales de la selección, sin llamadas a proveedores.
- [ ] Validar en teléfono físico y completar el historial de conversaciones en Memoria.

### Piloto de encargos · Demo web

- [x] Motor persistente, recuperación tras caídas, cancelación, preguntas, edición y rutas de la API. Migración 012. Ver [Sistema](SISTEMA.md#encargos).
- [x] Comparador demo integrado en la web. Prueba de creación, aclaración de moneda y resultado con PostgreSQL.
- [x] Consultar encargos desde Telegram y crear la comparación demo con un pedido inequívoco. En producción desde el 21 de diciembre.
- [ ] Responder, corregir y cancelar encargos desde Telegram.
- [x] Contrato local para delegar un paso en un agente, con adaptador de prueba. Sin conectar. Ver [Sistema](SISTEMA.md#agentes).
- [ ] Mostrar en Hoy los encargos que necesitan atención y permitir descartar los bloqueados y fallidos.
- [x] Adaptador de precios de tres tiendas probado con datos de ejemplo. Sigue desconectado.
- [ ] Validar precios en vivo y distinguir demo y real en cada canal antes de activar.

### Sprint 3 · Asistente proactivo · Propuesta

- [ ] Detectar compromisos y seguirlos entre días, con opción de corregirlos o cerrarlos.
- [ ] Señalar correos importantes posiblemente pendientes de respuesta y proyectos sin actividad.
- [ ] Enriquecer los avisos de reuniones con decisiones, conversaciones y tareas relacionadas.
- [ ] Personalizar el resumen de la mañana con prioridades y bloqueos por proyecto.
- [ ] Permitir elegir avisos, horarios y ámbito. Respetar silencios y evitar duplicados.

### Sprint 1 · Consolidación

- [x] La suite completa (364 pruebas) pasó en local con PostgreSQL 17.
- [x] La aplicación OAuth pasó a producción en Google Auth Platform. Tres cuentas se volvieron a autorizar y Google no informó caducidad semanal.
- [ ] Comprobar el acceso de las tres cuentas al octavo día desde la reautorización.
- [x] Ellie ejecuta la imagen del commit dea1bc1, compilada desde un archivo limpio de Git. El ciclo de dispatch-reminders iniciado a las 21:29 del 17 de diciembre terminó correctamente.
- [ ] Confirmar en producción que un envío lento a Telegram no supere la reserva de recordatorios (2 min) ni la de resúmenes (3 min). El cliente del mensajero corta las llamadas a los 45 segundos.

### Versión 1.0 · Orden de cierre

- [x] Renovar sin ampliar los servicios elegidos y comprobar las cuatro combinaciones de escritura de Gmail y Calendar.
- [x] Verificar con pruebas automatizadas el cambio de ámbito en consultas, repreguntas, borradores y avisos con dos cuentas de prueba.
- [x] Simular fallos de Telegram y reinicios, comprobar el reintento y evitar duplicar el historial web.
- [x] Consultar recursos, respaldos, permisos registrados, entregas y consumo estimado de IA en [Sistema](SISTEMA.md).
- [ ] Medir latencia por operación y contrastar la estimación con la facturación antes de ampliar la indexación.
- [ ] Comprobar durante una semana las entregas reales y la ausencia de duplicados en ambos canales.

El detalle de las entregas sigue abajo. Silo ya identifica compromisos al preguntar. El seguimiento automático queda propuesto para el Sprint 3.

### Prioridad 1 · Conexiones estables y permisos

- [ ] Validar las integraciones en una instalación nueva con cuentas de prueba.
- [ ] Resolver la caducidad de siete días de OAuth en modo de prueba. La aplicación ya está en producción y las tres cuentas se renovaron. Falta comprobar el acceso al octavo día.
- [ ] Validar en Google con permisos independientes la edición de un evento de prueba y la creación de un borrador sin envío. Confirmar que denegar un permiso no interrumpa la lectura.
- [x] Detectar autorizaciones vencidas o revocadas por cuenta y ofrecer reconexión sin afectar las demás.
- [ ] Verificar aislamiento entre Personal y Trabajo en la web, Telegram, el historial y los avisos programados.

### Prioridad 2 · Asistente y organización diaria

- [ ] Extender los filtros de fecha a Telegram, Mapa y búsqueda híbrida. Aplicarlos antes de paginar y respetar la zona horaria del servidor.
- [x] Ampliar la búsqueda de Gmail más allá de los cinco mensajes recientes por cuenta. Indicar cuándo se usó un extracto o se omitieron mensajes y permitir cargar más conversaciones.
- [x] Memoria voluntaria por ámbito, historial cifrado compartido entre web y Telegram, repreguntas y preferencias de estilo. Ver [uso y límites](GOOGLE.md).
- [x] Sprint 2.4 · Priorizar evidencia, validar citas, reintentar síntesis inválidas y agrupar avisos técnicos.
- [x] Sprint 2.5 · Agrupar respuestas combinadas con IA por proyecto, distinguir compromisos e inferencias, corregir estados en memoria cifrada y confirmar la creación de tareas desde la web.
- [x] Combinar notas, tareas, correos, eventos y metadatos de Drive con referencias en Hoy, Buscar y Telegram. Las sugerencias son de solo lectura.
- [ ] Completar la sincronización de Calendar con proyectos y tareas de Silo. Resolver cambios simultáneos, cancelaciones y recurrencias sin duplicar recordatorios.
- [ ] Validar los resúmenes y avisos programados durante una semana. Probar silencios, reintentos, reinicios y prevención de duplicados con los informes existentes.
- [ ] Probar el dashboard en una tablet Android real. Revisar dictado, lectura, pantalla completa, modo nocturno y recuperación al perder conexión.

### Prioridad 3 · Conocimiento y voz

- [ ] Permitir elegir carpetas de Drive para indexar documentos y PDF. Actualizar solo archivos modificados, citar el original y retirar el contenido si se pierde el acceso.
- [ ] Medir consumo de RAM, tiempos de respuesta y uso de IA por servicio. Implementar límites configurables antes de ampliar la indexación.
- [ ] Evaluar una aplicación Android con activación por voz. Medir batería y compatibilidad con el asistente del dispositivo antes de habilitar escucha en segundo plano.

Google Tasks y Home Assistant quedan fuera del alcance actual.

## Asistente personal

[Plan de consumo, proactividad y automatización](ROADMAP-ASISTENTE.md)
