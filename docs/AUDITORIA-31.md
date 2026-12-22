# Auditoría UI / Responsive Silo 3.1 (Primera Ronda)

Auditoría de las **15 vistas**, **modales/drawers** y **configuración** de Silo contra el prototipo V3 aprobado (`prototipos/silo-3-v3.html`), combinando inspección de código en `web/src/` y medición automatizada en navegador headless (`chrome-headless-shell.exe`) con fixtures sintéticos locales (`tools/ui-audit/`).

> **Alcance y regla de repositorio público:** este documento no contiene datos reales, nombres personales, montos reales ni credenciales. Toda la verificación automatizada se ejecutó con datos ficticios sobre `dist/web` compilado localmente.

---

## 1. Resumen de evidencias medidas (línea base)

Ejecución de `node tools/ui-audit/run-audit.mjs` sobre `mobile-360` (`360×740`), `mobile-390` (`390×844`), `tablet-768` (`768×1024`) y `desktop-1280` (`1280×800`):

- **82 verificaciones** de vistas y subpestañas + **13 verificaciones** de modales/drawers + **4** de `Login`.
- **Desbordes horizontales (`scrollWidth > clientWidth`)**: **14 fallos** concentrados en:
  - `#finanzas` y sus subpestañas (`movimientos`, `tarjetas`, `inversiones`, `cuentas`): `645px` en viewport `360px` (`+285px`) y `390px` (`+255px`), y `901px` en `tablet-768` (`+133px`).
  - `#compras` y sus subpestañas (`catalogo`, `despensa`, `tickets`, `ajustes`): `418px` en `360px` (`+58px`), `417px` en `390px` (`+27px`), y 6 elementos desbordando a `773px` en `tablet-768`.
- **Accesibilidad**:
  - **Múltiples `<h1>`**: `#item/:id` (`ItemPage`) renderiza `h1=2` en `mobile-360`, `mobile-390` y `tablet-768` (título del ítem + `#` en Markdown).
  - **Controles sin nombre accesible (`unlabeled`)**: `Hoy` (3 `input` sin label en `Station.tsx`), `Finanzas` (`movimientos`: 2, `inversiones`: 1, `cuentas`: 10), `Compras` (`lista`: `input#add-list-qty`, `ajustes`: 14 controles), `SettingsGoogle` (13 controles), `ProjectsManager` (1 `input`).
  - **Objetivos táctiles `< 44×44px` en móvil (`mobile-360` / `mobile-390`)**: 35 páginas con objetivos chicos (hasta 38 en `Hoy`, 29 en `Compras`, 21 en `SettingsGoogle`, 12 en `ProjectsManager`), incluyendo `20×20px` en checkboxes de `ItemCard`, `34×28px` en el selector de ámbito de `TopBar`, `36×36px` en `IconButton` y `28px`/`32px` en `Segmented size="sm"` y `Button size="sm"`.
  - **Modal `dialog#workspace-settings`**: carece de atributo `aria-modal="true"` explícito (`ariaModal: null` en DOM) y `CreateItemModal` excede el alto de `740px` en `mobile-360` (`overflowY: true`).
  - **Resiliencia / acoplamiento**: `Station.tsx` (`Google` dentro de `dialog#workspace-settings`) se monta de forma ansiosa en `App.tsx` aunque el diálogo esté cerrado; si `/api/briefs` devuelve un payload sin `prefs.times`, lanza `TypeError` no capturado y desmonta toda la aplicación.

---

## 2. Matriz priorizada de hallazgos (para Segunda Ronda)

### P0 · Críticos (rompen layout en móvil/tablet o bloquean uso)

| ID | Categoría | Ubicación | Hallazgo concreto y evidencia | Criterio de aceptación (Ronda 2) |
|---|---|---|---|---|
| **P0-1** | Desborde | `web/src/views/Finanzas.tsx`, `web/src/components/ui.tsx` (`Segmented`) | La barra de 6 pestañas (`Resumen`, `Asistente IA`, `Movimientos`, `Tarjetas y Cuotas`, `Inversiones`, `Cuentas e Importar`) usa `Segmented` (`inline-flex` sin `scroll-x` ni wrap) con ancho `629px`. Causa `scrollWidth=645` en `360px`/`390px` y `901px` en `768px` (con sidebar `240px`). | En `360px`, `390px` y `768px`, `scrollWidth === clientWidth` en todas las pestañas de `#finanzas`; el selector de pestañas usa `.scroll-x` o wrap responsive. |
| **P0-2** | Desborde | `web/src/views/Compras.tsx` | En `mobile-360` y `mobile-390`, `#compras` y todas sus pestañas desbordan a `418px`/`417px`. En `tablet-768`, las filas de lista (`Auto / Mercado Norte Demo / Almacén Sur Demo / $`) desbordan a `773px` (`+5px`). | `scrollWidth === clientWidth` en `360px`, `390px` y `768px` en las 5 pestañas de `#compras`, con `overflowingCount === 0`. |
| **P0-3** | Accesibilidad / Estabilidad | `web/src/App.tsx#L251`, `web/src/components/Station.tsx#L823` | `Google` y `BriefOptions` se montan dentro de `dialog#workspace-settings` al iniciar el Shell (incluso cerrados). Un fallo o forma incompleta de `/api/briefs` (`p.times`) rompe toda la app. | Montar el contenido de `dialog#workspace-settings` de forma perezosa (solo cuando el diálogo está abierto) y agregar guardas defensivas en `BriefOptions`. |

### P1 · Altos (accesibilidad, objetivos táctiles, navegación y duplicación frente a V3)

| ID | Categoría | Ubicación | Hallazgo concreto y evidencia | Criterio de aceptación (Ronda 2) |
|---|---|---|---|---|
| **P1-1** | Accesibilidad (táctil) | `web/src/components/ui.tsx`, `web/src/App.tsx`, `web/src/components/ItemCard.tsx` | En `mobile-360` (`<= 480px`), botones de ámbito (`34×28px`), `IconButton` (`36×36px`), `Segmented size="sm"` (`28px` alto), `Button size="sm"` (`32px` alto) y checkboxes de `ItemCard` (`20×20px`) están por debajo del mínimo táctil de `44×44px` (V3 usa `min-height: 40px` en header/composer y `52px` en nav móvil). | En `mobile-360` y `mobile-390`, controles interactivos primarios y de fila alcanzan al menos `44×44px` (o `40×40px` mínimo con área táctil expandida). |
| **P1-2** | Accesibilidad (labels) | `Station.tsx`, `Finanzas.tsx`, `Compras.tsx`, `ProjectsManager.tsx` | Controles `<input>` y `<button>` sin `aria-label` ni `<label>` asociado: `Hoy` (3 inputs), `Finanzas` (`movimientos`: 2, `inversiones`: 1, `cuentas`: 10), `Compras` (`input#add-list-qty` + 14 en `ajustes`), `SettingsGoogle` (13), `ProjectsManager` (1). | `unlabeledCount === 0` en todas las vistas, subpestañas y modales en `run-audit.mjs`. |
| **P1-3** | Accesibilidad (encabezados) | `web/src/views/ItemPage.tsx`, `web/src/components/Markdown.tsx` | `#item/:id` renderiza `h1=2` (`ItemPage` tiene `<h1>` para el título del ítem y el cuerpo Markdown renderiza `# ...` como otro `<h1>`). | En `#item/:id` hay un único `<h1>` visible (`h1Count === 1`); los encabezados dentro de `.prose-silo` arrancan en `h2` o degradan un nivel visual/semántico. |
| **P1-4** | Accesibilidad (modales) | `web/src/App.tsx#L244`, `web/src/components/CreateItemModal.tsx`, `web/src/components/CommandPalette.tsx` | `dialog#workspace-settings` no declara `aria-modal="true"`. `CreateItemModal` tiene `overflowY: true` en `360×740`. En la prueba automatizada, `CommandPalette` no cerró con `Escape` sintético al nivel `window` cuando perdió foco. | Todos los diálogos declaran `aria-modal="true"`, contienen scroll interno (`max-h-[90dvh] overflow-y-auto`) y cierran consistentemente con `Escape`. |
| **P1-5** | Acciones duplicadas | `web/src/App.tsx`, `web/src/views/Hoy.tsx`, `web/src/views/Asistente.tsx` | **Captura/Creación duplicada en 3 lugares simultáneos** en móvil: `TopBar` (`+ Capturar`), `MobileDrawer` (`Capturar` + `Nuevo`) y `Hoy` (`Capturar` + `Nuevo`), además del compositor de `Asistente`. **Búsqueda duplicada**: `TopBar` (lupa móvil → `CommandPalette`), `Sidebar`/`MobileDrawer` (`Buscar… ⌘K`) y vista `#buscar` (`Buscar` / `Preguntar (RAG)`). En V3 existe un único botón de `Buscar` en header que va a `#buscar` y un único compositor principal. | Consolidar el punto de entrada por viewport: evitar repetir `Capturar` + `Nuevo` en `Hoy` cuando ya están en `TopBar`/barra/drawer, y unificar `Buscar` en móvil/desktop. |
| **P1-6** | Incoherencia de navegación | `web/src/lib/navigation.ts`, `web/src/App.tsx` | **Accesos vs V3**: V3 agrupa bajo `ESPACIOS` únicamente `Finanzas` y `Compras` (ocultos en ámbito `Trabajo`), `PROYECTOS` y `SISTEMA` (`Preferencias`). La app actual agrega `Tareas` y `Encargos` bajo `ACCESOS`, dejando `Finanzas` y `Compras` visibles en `All` pero bloqueados con pantalla vacía en `Work`, y oculta `Tareas`/`Encargos`/`Finanzas`/`Compras` detrás de `Más` en móvil sin indicación de ámbito. | Alinear menú lateral y menú `Más` con la taxonomía V3 (`Destinos`, `Espacios` personales, `Proyectos`, `Sistema`) y resolver la convivencia de `Tareas`/`Encargos` con `Actividad`. |
| **P1-7** | Incoherencia de navegación | `web/src/lib/navigation.ts#L45-L56` | **Atajos `0–9` desactualizados**: `0: asistente`, `1: hoy`, `2: tareas`, `3: biblioteca`, `4: buscar`, `5: revisar`, `6: mapa`, `7: semanal`, `8: compras`, `9: finanzas`. **`Actividad` y `Encargos` no tienen atajo**, mientras `Revisar`, `Mapa` y `Semanal` (que ahora son subpestañas de `Hoy` y `Memoria`) conservan atajos dedicados. | Reevaluar atajos para incluir `Actividad` y `Encargos` o documentar claramente el esquema vigente en `CommandPalette` y `Sidebar`. |

### P2 · Medios (brechas funcionales/visuales contra V3 y consistencia)

| ID | Categoría | Ubicación | Hallazgo concreto y evidencia | Criterio de aceptación (Ronda 2) |
|---|---|---|---|---|
| **P2-1** | Brecha vs V3 | `web/src/App.tsx`, `web/src/views/Finanzas.tsx`, `Compras.tsx`, `Proyecto.tsx`, `ItemPage.tsx` | **Falta el drawer contextual `✦ Silo`** (`aside#drawer` en V3): V3 ofrece un panel lateral/inferior persistente con pregunta contextual por vista/ítem (`¿Por qué gasté más?`, `¿Dónde está más barato?`, `¿Qué queda pendiente?`). En la app actual solo existe `#asistente` o la pestaña `Asistente IA` dentro de `Finanzas`. | Definir si en Silo 3.1 se incorpora el drawer contextual `✦ Silo` o se redirige a `#asistente` con contexto prellenado. |
| **P2-2** | Incoherencia de navegación | `web/src/App.tsx#L140`, `web/src/views/Hoy.tsx`, `Proyecto.tsx`, `Semanal.tsx` | **Jerarquía visual de títulos**: `TopBar` renderiza `<h1>` con el nombre de la sección (`Hoy`, `Proyecto`, `Silo`), mientras que `Hoy` (`<h2>` fecha), `Semanal` (`<h2>` `Revisión semanal`) y `Proyecto` (`<h2>` nombre del proyecto) tienen un `<h2>` visualmente más grande (`1.65rem`–`1.85rem`) que el `<h1>` de la barra (`1.15rem`). En V3 no hay `TopBar` con título duplicado: la vista tiene su propio `eyebrow` + `<h1>` (`26px`). | Unificar patrón de cabecera (`eyebrow` + único `<h1>` de página o jerarquía consistente entre `TopBar` y contenido). |
| **P2-3** | Incoherencia de navegación | `web/src/views/Actividad.tsx#L121`, `web/src/views/Encargos.tsx`, `web/src/lib/router.ts` | `Actividad` navega a `#encargos/:area/:id?desde=actividad`, pero `parseHash` ignora query params en `encargos` y el botón "Volver" de `EncargoDetail` siempre va a `#encargos` (no vuelve a `#actividad` ni usa `goBack()`). | Respetar `?desde=actividad` o `goBack()` al volver desde el detalle de un encargo abierto desde `Actividad`. |
| **P2-4** | Accesibilidad / Datos | `web/src/views/Compras.tsx`, `Finanzas.tsx` | En `desktop-1280` `item:edit` se registró `errors=1` y en `encargo-detalle` `errors=1` (`Uncaught (in promise)`) durante la navegación rápida entre vistas con respuestas simuladas. | Revisar cancelación de efectos/promesas al desmontar en `ItemPage` y `Encargos` (`AbortController` o flag de montaje). |

---

## 3. Cobertura de las 15 vistas, modales y configuración

| Elemento | Ruta / Componente | Estado responsive (`360`/`390`/`768`/`1280`) | Desviaciones principales vs V3 / Hallazgos |
|---|---|---|---|
| 1. **Asistente** | `#asistente` (`Asistente.tsx`) | Sin desborde (`0` overflow) | Cercana a V3 (compositor único, chips, decisiones, encargos). Faltan targets `>=44px` en TopBar/chips móviles (`6` targets chicos en `360px`). |
| 2. **Hoy** | `#hoy` (`Hoy.tsx`) | Sin desborde (`0` overflow) | Tablero más denso que V3 (`4` KPIs + banner + `Station` embebida). `3` inputs sin label en `Station` y `38` targets `<44px` en `360px`. Duplica `Capturar`/`Nuevo` respecto a `TopBar`/drawer. |
| 3. **Actividad** | `#actividad` (`Actividad.tsx`) | Sin desborde (`0` overflow) | Paridad conceptual con V3 (`Mi tarea`, `Tu turno`, `En curso`, `Hecho`), pero sin atajo numérico y enlaces a encargos pierden el origen `?desde=actividad`. `23` targets `<44px` en móvil. |
| 4. **Memoria** | `#biblioteca` (`Biblioteca.tsx`) | Sin desborde (`0` overflow) | Equivalente a `Memoria` en V3, con filtros de fecha/proyecto/orden/tags y `BulkBar`. `27` targets `<44px` en móvil. |
| 5. **Buscar** | `#buscar` (`Buscar.tsx`) | Sin desborde (`0` overflow) | Combina búsqueda híbrida + RAG. Coexiste con `CommandPalette` (`⌘K`) sin unificación clara en móvil. `25` targets `<44px` en móvil. |
| 6. **Tareas** | `#tareas` (`Pendientes.tsx`) | Sin desborde (`0` overflow) | Vista ausente en V3 (donde vive dentro de `Hoy` + `Actividad`). `30` targets `<44px` en móvil. |
| 7. **Revisar** | `#revisar` (`Revisar.tsx`) | Sin desborde (`0` overflow) | Subpestaña de `Hoy`. Buena adaptación móvil, `22` targets `<44px`. |
| 8. **Semanal** | `#semanal` (`Semanal.tsx`) | Sin desborde (`0` overflow) | Subpestaña de `Hoy`. En V3 es una subvista simple dentro de `Hoy`. `24` targets `<44px` en móvil. |
| 9. **Mapa** | `#mapa` (`Mapa.tsx`) | Sin desborde (`0` overflow) | Subpestaña de `Memoria` (canvas). Ausente en V3. `17` targets `<44px` en móvil. |
| 10. **Encargos** | `#encargos` (`Encargos.tsx`) | Sin desborde (`0` overflow) | Lista + detalle. En `encargo-detalle` hay `7` targets `<44px` y 1 error de promesa al desmontar rápido. |
| 11. **Finanzas** | `#finanzas` (`Finanzas.tsx`) | **Desborde crítico** (`645px` en `360`/`390`, `901px` en `768`) | Barra `Segmented` de 6 pestañas desborda; `13` inputs/botones sin label en `movimientos`/`inversiones`/`cuentas`. |
| 12. **Compras** | `#compras` (`Compras.tsx`) | **Desborde crítico** (`418px` en `360`, `417px` en `390`, `773px` en `768`) | Filas/controles desbordan en las 5 pestañas; `15` inputs sin label (`input#add-list-qty` + `ajustes`); `29` targets `<44px` en móvil. |
| 13. **Proyecto** | `#proyecto/:slug` (`Proyecto.tsx`) | Sin desborde (`0` overflow) | Hub completo con 4 pestañas (`Tareas`, `Notas`, `Todos`, `Mapa`) frente a la lista simple de V3. |
| 14. **Ítem** | `#item/:id` (`ItemPage.tsx`) | Sin desborde (`0` overflow) | **`h1=2`** (título + `#` en Markdown), `6` targets `<44px` en móvil (`Volver`, `Leer`/`Editar`, `Hecho`). |
| 15. **Login** | `Login.tsx` | Sin desborde (`0` overflow) | Cumple en `360`–`1280`; `1` target `<44px` en móvil (`Button` de `36px`). |
| **Modales y Config** | `CaptureModal`, `CreateItemModal`, `CommandPalette`, `ProjectsManager`, `MobileDrawer`, `SilenceMenu`, `dialog#workspace-settings` | Sin desborde horizontal (`0`) | `dialog#workspace-settings` sin `aria-modal="true"` y montaje ansioso de `Station`; `13` inputs sin label en `SettingsGoogle`; `1` input sin label en `ProjectsManager`; `CreateItemModal` excede alto en `360×740` (`overflowY: true`). |

---

## 4. Método reproducible de verificación responsive (antes y después de Segunda Ronda)

Se deja aislada en [`tools/ui-audit/`](../tools/ui-audit/README.md) una herramienta sin dependencias globales ni servicios externos que levanta `dist/web` + fixtures sintéticos locales ([`fixtures.mjs`](../tools/ui-audit/fixtures.mjs)) y audita los 4 viewports vía CDP ([`cdp.mjs`](../tools/ui-audit/cdp.mjs), [`run-audit.mjs`](../tools/ui-audit/run-audit.mjs)).

### Cómo ejecutar antes y después de la Segunda Ronda

```powershell
# 1. Compilar el frontend actual
pnpm build:web

# 2. Capturar línea base (antes de Segunda Ronda)
node tools/ui-audit/run-audit.mjs --out tools/ui-audit/report-before.json

# 3. (Después de aplicar cambios en Segunda Ronda) recompilar y re-auditar
pnpm build:web
node tools/ui-audit/run-audit.mjs --out tools/ui-audit/report-after.json
```

La comparación entre `report-before.json` y `report-after.json` permite verificar objetivamente que `overflowFailures`, `multipleH1`, `unlabeledCount`, `smallTargetPages` y `consoleErrors` bajen a `0` sin introducir regresiones en las vistas que hoy pasan.

---

## 5. Límites de esta auditoría

- **Fixtures sintéticos**: las métricas se midieron con datos ficticios locales (`tools/ui-audit/fixtures.mjs`), sin conexión a PostgreSQL, Telegram ni APIs reales de Google o IA.
- **Estados dinámicos no cubiertos**: no se probaron estados de red lenta, errores 500 por vista, carga masiva de cientos de ítems en `Biblioteca`/`Tareas`, ni interacción de arrastre/zoom en el canvas de `Mapa`.
- **Contraste y lectores de pantalla**: las comprobaciones de accesibilidad automatizadas cubren jerarquía de encabezados, nombres accesibles, atributos de diálogo y tamaño táctil; no reemplazan una revisión manual de contraste WCAG ni pruebas con lector de pantalla (NVDA/VoiceOver).
