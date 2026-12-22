# Auditoría Responsive y de Accesibilidad (`tools/ui-audit`)

Herramienta aislada fuera del runtime de Silo para verificar desbordes horizontales, jerarquía de encabezados, etiquetas de accesibilidad, tamaño de objetivos táctiles en móvil, diálogos y errores de consola en las 15 vistas, modales y configuración.

- **Sin datos reales**: usa únicamente fixtures sintéticos locales en [`fixtures.mjs`](./fixtures.mjs).
- **Sin dependencias globales ni externas**: usa Node 22 (`WebSocket` nativo + `http`) y un navegador Chromium/Chrome/Edge local vía CDP ([`cdp.mjs`](./cdp.mjs)).
- **Sin tocar producción**: sirve `dist/web/` y `/api/*` en `127.0.0.1` con puerto efímero.

## Uso (antes y después de la segunda ronda)

1. Compilar el frontend:
   ```powershell
   pnpm build:web
   ```
2. Ejecutar la auditoría (por defecto guarda `tools/ui-audit/report.json`):
   ```powershell
   node tools/ui-audit/run-audit.mjs --out tools/ui-audit/report-before.json
   ```
3. Luego de aplicar cambios en segunda ronda, recompilar y volver a correr:
   ```powershell
   pnpm build:web
   node tools/ui-audit/run-audit.mjs --out tools/ui-audit/report-after.json
   ```

## Viewports evaluados

- `mobile-360` (`360×740`, touch)
- `mobile-390` (`390×844`, touch)
- `tablet-768` (`768×1024`)
- `desktop-1280` (`1280×800`)

## Qué mide

- **Desbordes**: `scrollWidth > clientWidth` a nivel documento y elementos visibles fuera del viewport (`left < -2` o `right > innerWidth + 2`) fuera de contenedores con scroll horizontal intencional.
- **Accesibilidad**: cantidad de `<h1>` visibles, saltos de nivel en encabezados (`h1 -> h3`), controles interactivos sin nombre accesible, objetivos táctiles `< 36×36px` en móvil, y `role="dialog"` / `aria-modal="true"` / desborde en modales.
- **Estabilidad**: errores de consola (`console.error`) y excepciones no capturadas (`Runtime.exceptionThrown`).

Usar --light para iniciar la sesión de prueba con el tema claro. Los avisos de tamaño menor a 44 px incluyen enlaces de texto y requieren revisión manual.
