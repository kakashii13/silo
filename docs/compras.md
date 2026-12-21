# Módulo Compras en Silo (primera entrega · solo lectura)

Primera entrega aislada para consultar catálogo, lista de compras y tickets dentro de Silo, manteniendo a Nutrify como único escritor hasta completar la validación.

## Arquitectura

- **Esquema PostgreSQL dedicado (`compras`)**: creado por [005_compras.sql](../src/db/migrations/005_compras.sql) mediante el mecanismo estándar [migrate.ts](../src/db/migrate.ts) (bloqueo advisory, transacción por migración y registro en `schema_migrations`).
  - No modifica `public.settings` ni ninguna tabla de `public.*`.
  - No incluye auto-seed.
  - Todas las tablas están aisladas por `owner TEXT NOT NULL` en claves primarias, índices y claves foráneas compuestas.
  - Usa `NUMERIC(12,2)` para importes monetarios, `NUMERIC(14,4)` para `per_base`, `NUMERIC(12,3)` para cantidades fraccionarias, `TEXT` para códigos de barras (`ean`), `DATE` para fechas comerciales locales y `TIMESTAMPTZ` para marcas horarias de cotizaciones.
  - Conserva `source_id` por propietario para reimportar desde SQLite de forma idempotente sin duplicar productos ni tickets (incluso tickets del mismo importe el mismo día).
- **Lógica pura portada de Nutrify**: [text.ts](../src/compras/lib/text.ts), [units.ts](../src/compras/lib/units.ts), [rules.ts](../src/compras/lib/rules.ts) y [compare.ts](../src/compras/lib/compare.ts). Mantiene reglas de tienda/marca fija, cálculo por paquetes enteros y avisos visibles para envíos desconocidos (`shipping_known = false`).
- **API HTTP de solo lectura**: [compras.ts](../src/http/compras.ts), montada en [api.ts](../src/http/api.ts) después de `api.use('*')` para heredar autenticación y protección CSRF.
  - `GET /api/compras`: devuelve resumen, tiendas, categorías, lista con escenarios y presupuesto, catálogo filtrable (`?q=`, `?category=`, `?store=`) y tickets.
  - `GET /api/compras/tickets/:id`: devuelve el detalle de un ticket y sus renglones.
  - Toda mutación (`POST`, `PATCH`, `PUT`, `DELETE`) es rechazada (403 sin CSRF; 405 en modo solo lectura).
  - Todas las respuestas envían `Cache-Control: private, no-store, max-age=0`, `Pragma: no-cache` y `Vary: Cookie, Authorization, Cf-Access-Jwt-Assertion`.
- **Vista React integrada (`#compras`)**: [Compras.tsx](../web/src/views/Compras.tsx), registrada en [router.ts](../web/src/lib/router.ts), [App.tsx](../web/src/App.tsx) (sidebar desktop, drawer y barra móvil en ámbito personal) y [CommandPalette.tsx](../web/src/components/CommandPalette.tsx).

## Configuración y control de acceso

El módulo está **apagado por defecto** (`COMPRAS_ENABLED=false`).

Variables de entorno en [config.ts](../src/config.ts):

| Variable | Por defecto | Descripción |
|---|---|---|
| `COMPRAS_ENABLED` | `false` | Habilita el módulo Compras en `/api/compras`. |
| `COMPRAS_OWNER_EMAIL` | *(vacío)* | Email exacto del propietario para sesiones `WEB_AUTH_MODE=cloudflare`. |
| `COMPRAS_OWNER_KEY` | *(vacío)* | Identificador explícito `compras:v1:<64 hex minúsculas>` del propietario para sesiones `WEB_AUTH_MODE=cloudflare`. Compara `comprasOwnerKey(email)` en tiempo constante sin requerir el email en `.env` ni aceptar tokens ni mapeos arbitrarios. |
| `COMPRAS_OWNER_ID` | *(vacío)* | Clave explícita de propietario en PostgreSQL (si se omite con Cloudflare, se deriva como `compras:v1:<sha256(email)>`). |
| `COMPRAS_ALLOW_TOKEN_OWNER` | `false` | Permite acceso con `WEB_AUTH_MODE=token` **solo** si además se define `COMPRAS_OWNER_ID`. Por defecto los tokens compartidos se rechazan porque no distinguen titulares. |

Reglas de seguridad aplicadas:

1. La identidad `none` siempre se rechaza (`403`).
2. El ámbito elegido en pantalla nunca otorga permisos; la autorización siempre valida al propietario configurado.
3. Si se consulta con `scope=work`, la API rechaza con `403` sin devolver datos y la interfaz ni siquiera consulta el endpoint.
4. Los datos de Compras quedan excluidos de búsqueda global (`/api/search`), asistente IA (`/api/ask`), `/api/overview` y Telegram.

## Importación explícita desde copia SQLite

No existe carga automática ni auto-seed. Para importar una copia consistente de `nutrify.db` en modo solo lectura:

```bash
# 1. Aplicar migraciones (crea el esquema compras)
pnpm migrate

# 2. Simulación con validación y conciliación en centavos (hace ROLLBACK)
pnpm import:compras --sqlite /ruta/a/copia-nutrify.db --owner-email propietario@ejemplo.com --dry-run

# 3. Importación transaccional idempotente (puede repetirse sin duplicar filas)
pnpm import:compras --sqlite /ruta/a/copia-nutrify.db --owner-email propietario@ejemplo.com
```

El importador ([importer.ts](../src/compras/importer.ts)) abre SQLite con `{ readOnly: true }`, valida colisiones case-insensitive en `products.name`, convierte `REAL` a `NUMERIC` con redondeo en centavos, ejecuta todo dentro de una única transacción PostgreSQL (`BEGIN ... COMMIT` / `ROLLBACK` ante cualquier error) e imprime el reporte de conteos y conciliación por ticket.

## Límites de esta primera entrega

- **Solo lectura**: no crea ni edita productos, lista, precios, stock ni tickets desde Silo; Nutrify sigue siendo el único escritor.
- **Sin cotizaciones online ni pagos**: no consulta supermercados externos ni dispara compras o pagos.
- **Sin integración de correo/liquidaciones ni salud**: fuera de alcance de esta entrega.
- **Pruebas sin instancia PostgreSQL local**: las pruebas automatizadas verifican la lógica pura, la autorización HTTP/CSRF, la lectura real de SQLite (`node:sqlite`), la conciliación en centavos y la transaccionalidad/idempotencia contra un doble transaccional de PostgreSQL; la ejecución contra un servidor PostgreSQL real debe validarse en entorno con DB disponible antes de habilitar el módulo.
