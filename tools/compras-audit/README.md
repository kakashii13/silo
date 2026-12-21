# compras-audit · conciliación Nutrify SQLite → Silo PostgreSQL (`compras`)

Herramienta independiente y **solo lectura** para verificar la migración de Compras. No importa nada,
no reimplementa el importador (`src/compras/importer.ts`) y no modifica archivos fuera de esta carpeta.
Node 22 y dependencias ya presentes (`node:sqlite`, `pg`, `tsx` solo para las pruebas).

## Qué hace

1. **Manifiesto de origen**: lee la copia SQLite con `readOnly: true`, `PRAGMA query_only` y una única transacción de lectura.
2. **Manifiesto de destino**: lee `compras.*` filtrando por `owner` en
   `BEGIN … REPEATABLE READ READ ONLY`. Verifica `transaction_read_only = on` y termina siempre con `ROLLBACK`.
   Todas las columnas salen como texto (`::text`, `to_char`). Así no depende de los parsers de node-pg,
   que convierten `DATE` a `Date` en hora local y pueden correr un día.
3. **Comparación** fila por fila, por **clave de origen**:
   - faltantes, sobrantes y cambios campo por campo;
   - relaciones (`ticket_id`, `product_id`, …) traducidas de id físico a `source_id`;
   - sobrantes que **duplican el contenido** de otra fila con otro id;
   - totales en centavos, globales y por ticket: cantidad de líneas, suma de importes, suma de cantidades y digest de líneas.

   **Que el total coincida no alcanza para dar OK.**
4. **Ensayo de restauración**: hace una copia con `VACUUM INTO` desde una conexión de solo lectura y la
   restaura en un temporal. Corre `integrity_check` y `foreign_key_check`, exige que el manifiesto sea
   idéntico y que el sha256 del original no cambie.

### Exactitud

- Importes (`money`, escala 2) en **centavos enteros** con BigInt. El REAL de SQLite se toma desde su
  representación decimal más corta (`String(n)`) y el NUMERIC de PG desde su texto exacto. No se usa aritmética float.
- Si un valor de origen tiene más decimales de los que admite el destino (p. ej. `850.005`), aparece el error
  `precision_excede_destino`. No se presume el redondeo. Solo `per_base` (dato derivado) admite redondeo, que se informa como `info`.
- Cantidades fraccionarias en milésimas (`dec3`). Los EAN se tratan como texto (conservan ceros a la izquierda).
- Fechas comerciales como `YYYY-MM-DD`. Si el origen trae hora en una columna `DATE` de destino, aparece el aviso `perdida_en_destino`.
- Timestamps en ISO UTC. El texto SQLite sin zona se toma como UTC (`datetime('now')`).

### Reproducibilidad

`digest` = sha256 del JSON canónico (claves ordenadas, filas ordenadas por clave). `generatedAt` y `meta`
quedan fuera del digest. La misma base da el mismo digest, aunque las filas se hayan insertado en otro orden físico (está probado).
Por defecto los textos se guardan como hash (`h:…`) para no volcar datos en los manifiestos. `--plain` los
incluye en claro. Los dos manifiestos de una comparación tienen que usar el mismo modo.

## Contrato explícito

[`lib/contract.mjs`](lib/contract.mjs) declara, para cada tabla, su clave de origen y el tipo canónico de cada campo.

- Origen: Nutrify `user_version = 2`.
- Destino: `src/db/migrations/005_compras.sql`, con `source_id`, `owner`, NUMERIC(…,2|3|4), DATE y TIMESTAMPTZ.
- Antes de leer datos se valida el esquema destino: columnas, tipos y escala NUMERIC.
  - `schema` lo hace en forma estática contra el `.sql`.
  - `dest` lo hace en vivo con `information_schema`.
- **Si no cumple, el veredicto es `CONTRATO` (salida 2) y no se consultan ni comparan datos.**
- Tablas de origen fuera del contrato: `modules`. Se informan con su conteo (`Tablas fuera del contrato`), no se omiten en silencio.

Cuando el destino cambie de forma, se adapta el contrato. Si no hay acceso directo, se exporta un
**volcado adaptado** y se compara con `dest --dump`:

```json
{ "format": "compras-audit-dest-dump", "version": 1,
  "tables": { "tickets": [ { "_dest_id": "1001", "id": "<source_id>", "store_code": "…", "total": "1850.00", … } ], … } }
```

En el volcado, `id` es el id de origen, `_dest_id` es el id físico, y las referencias (`ticket_id`, `product_id`, …) son ids físicos de destino.

## Uso (desde la raíz del repositorio)

```powershell
node tools/compras-audit/cli.mjs schema                                   # contrato vs 005_compras.sql
node tools/compras-audit/cli.mjs drill  --sqlite C:\ruta\copia.db         # ensayo copia/restauración
node tools/compras-audit/cli.mjs source --sqlite C:\ruta\copia.db --out m-src.json
$env:DATABASE_URL = '…'   # base de PRUEBA; la herramienta nunca escribe
node tools/compras-audit/cli.mjs dest   --owner compras:v1:<hash> --out m-dst.json
node tools/compras-audit/cli.mjs compare m-src.json m-dst.json --json informe.json
```

- Salidas: `0` conciliado, `1` diferencias o anomalías de severidad error, `2` contrato o uso.
- Los archivos `--out` y `--json` se crean con `wx`: **nunca se sobrescriben**.
- `DATABASE_URL` se toma solo del entorno, no de la línea de comandos.

## Pruebas

```powershell
cd silo
node --import tsx --test tools/compras-audit/test/audit.test.mjs
```

Usan únicamente datos ficticios, generados con las `MIGRATIONS` de [`test/legacy-schema.mjs`](test/legacy-schema.mjs) en directorios
temporales que se borran al terminar. El **importador real** corre contra un doble de PostgreSQL
([`test/capture-pg.mjs`](test/capture-pg.mjs)) que captura sus `INSERT … ON CONFLICT`, aplica `COMMIT` o `ROLLBACK`
y responde a las consultas del lector de destino. Los ids físicos empiezan en 1000, así que la traducción de relaciones se pone a prueba de verdad.

| Grupo | Casos |
|---|---|
| Canonicalización | centavos exactos, `0.1+0.2` no exacto, notación exponencial, redondeo de per_base |
| Contrato | 005 cumple; detecta columna faltante, escala NUMERIC y tipo distintos; SELECT por owner y solo texto |
| Reproducible | mismo digest con distinto orden físico; modo hash no expone textos; tabla `modules` informada |
| Positivo | importador real → lector READ ONLY → OK con total $7.260,45; doble importación sin cambios |
| Negativos | línea faltante compensada (**total igual → DIFERENCIAS**); productos intercambiados entre líneas; ticket duplicado con otro `source_id`; 1 centavo; qty 0.734→0.73; fila sin `source_id`; relación huérfana; importe con 3 decimales; líneas que no suman `lines_total`; colisión `AZÚCAR`/`azúcar` (NOCASE ASCII vs `lower()`); hora descartada en `observed_at`; importación interrumpida (rollback total → todo faltante); esquema destino incompleto → CONTRATO sin leer datos; origen `user_version 1` → CONTRATO |
| Restauración | positivo completo; copia corrupta → falla integridad; copia alterada → manifiesto distinto; origen intacto en todos |
| CLI | source/dest(dump)/compare con salidas 0 y 1, `--json`, no sobrescribe; drill; schema |

### Ejecución verificada (2026-12-20, Node v22.14.0, Windows)

- `node --import tsx --test tools/compras-audit/test/audit.test.mjs` → **29/29 OK** (~3 s).
- `schema` → «El esquema cumple el contrato» (134 columnas).
- Mutaciones manuales (revertidas): en cada caso fallan las pruebas correspondientes.
  - ignorar relaciones → 8 fallos;
  - no marcar decimales excedentes → 5;
  - ignorar cambios de campo → 4;
  - ignorar integridad → 1.
- Demo CLI con línea perdida y compensada: total $7.260,45 = $7.260,45, veredicto `DIFERENCIAS`. Detalle:
  - `falta ["2"]`;
  - `~ ["1"]: amount "85000" -> "185000"`;
  - ticket 1 con `lines 2 -> 1`;
  - salida 1.

## Limitaciones (leer antes de usar en el corte)

- **No se ejecutó contra un PostgreSQL real**: no hay servidor local y Docker no estaba corriendo.
  - El SQL del lector (`to_char`, `SHOW transaction_read_only`, `information_schema`) se verificó por forma, no ejecutándolo.
  - La coerción de tipos de PG (escala NUMERIC, booleanos, `jsonb::text`) está emulada en el doble.
  - Primer paso pendiente: correr `dest` contra una base PG **de prueba** con `005_compras.sql` aplicado y una importación de datos ficticios.
- El doble de PG solo entiende el patrón `INSERT … ON CONFLICT` del importador actual. No es un motor SQL:
  si el importador cambia de forma, el doble puede necesitar ajustes.
- La comparación de textos es exacta: si el importador normaliza (p. ej. `trim()` del nombre), aparece como diferencia. Es deliberado.
- Los timestamps (`created_at`, `imported_at`, …) se comparan:
  - si el importador usa `now()` por falta de valor en origen, aparecerá como diferencia;
  - el hash de contenido usado para detectar duplicados excluye timestamps e `id`.
- `VACUUM INTO` sobre una base en WAL con un escritor activo da una copia consistente del último commit. El ensayo no detiene ni coordina al escritor.
  - Para el corte vale lo que dice `auditoria-silo.md`: congelar escrituras, copiar y verificar.
  - Si la base está en WAL y el directorio no admite crear `-shm`, abrir en solo lectura puede fallar.
- Solo cubre las tablas de Compras. Correo/finanzas, autenticación y CSRF quedan fuera.
- No se tocaron datos reales, SSH ni credenciales. Las cifras de la auditoría (188 productos, 3 tickets, $1.264.661,75)
  **no se verificaron**: hay que correr `source` sobre la copia real y compararlas.

## Observaciones sobre el importador (no modificado)

- `toNumericMoney` redondea en silencio los importes con más de 2 decimales. Esta herramienta lo marca como error.
- `cleanDate` descarta la hora de `prices.observed_at` (`DATE` en destino). La auditoría pide preservar la «hora de
  cotización»: solo se conserva en `fetched_at`. Hay que confirmar si eso alcanza.
- La tabla `modules` de Nutrify no se migra.
