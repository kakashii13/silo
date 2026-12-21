#!/usr/bin/env bash
# Respaldo integral y privado de Silo en el servidor:
#   - PostgreSQL completo (public, compras, finanzas, pgboss) con pg_dump -Fc desde una instantánea
#     REPEATABLE READ exportada, más el conteo exacto de filas de cada tabla en ESA MISMA instantánea;
#   - roles/globales (sin contraseñas);
#   - adjuntos (data/uploads) con SHA-256 por archivo;
#   - docker-compose.yml y, si SILO_BACKUP_INCLUDE_ENV=1, el .env (dentro del archivo cifrado).
# Todo se empaqueta en un único silo-<UTC>.tar.zst.gpg (AES-256, clave simétrica en archivo local)
# bajo $SILO_BACKUP_ROOT/archives y se rota (diarios/semanales/mensuales). Nada sale de la máquina.
#
# Uso: silo-backup.sh [--no-prune]
# Config: ~/.config/silo-backup/silo-backup.conf (ver silo-backup.conf.example)
SILO_LOG_TAG=silo-backup
# shellcheck source=../lib/common.sh
source "$(dirname "$(readlink -f "$0")")/../lib/common.sh"
# shellcheck source=../lib/prune.sh
source "$(dirname "$(readlink -f "$0")")/../lib/prune.sh"

PRUNE=1
case "${1:-}" in
  --no-prune) PRUNE=0 ;;
  "") ;;
  -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
  *) die "argumento desconocido: $1" ;;
esac

load_config
require_cmds docker gpg gpgconf zstd tar sha256sum jq flock find stat df
check_key_file
take_lock

ensure_private_dir "$SILO_BACKUP_ROOT"
ensure_private_dir "$SILO_ARCHIVE_DIR"

STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
NAME="silo-$STAMP.tar.zst.gpg"
WORK=""
SNAP_PID=""
OUT_TMP=""
FAIL_MSG="falló (ver log)"

on_exit() {
  local rc=$?
  set +e
  [[ -n "$SNAP_PID" ]] && kill "$SNAP_PID" 2>/dev/null
  [[ -n "$WORK" && -d "$WORK" ]] && rm -rf "$WORK"
  [[ -n "$OUT_TMP" && -f "$OUT_TMP" ]] && rm -f "$OUT_TMP"
  gpg_tmp_cleanup
  if (( rc != 0 )); then
    jq -n --arg s fail --arg started "$STARTED_AT" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      --arg msg "$FAIL_MSG" --argjson rc "$rc" \
      '{status:$s, started_at:$started, finished_at:$at, exit_code:$rc, message:$msg}' | write_state last-backup
    log "respaldo FALLIDO (rc=$rc): $FAIL_MSG"
  fi
}
trap on_exit EXIT

# ---------------------------------------------------------------------------
# Chequeos previos
# ---------------------------------------------------------------------------
FAIL_MSG="chequeos previos"
[[ "$(docker inspect -f '{{.State.Running}}' "$SILO_DB_CONTAINER" 2>/dev/null)" == true ]] \
  || die "el contenedor $SILO_DB_CONTAINER no está corriendo"
[[ -d "$SILO_STACK_DIR/data/uploads" ]] || die "no existe $SILO_STACK_DIR/data/uploads"
FREE=$(free_mb "$SILO_BACKUP_ROOT")
(( FREE >= SILO_BACKUP_MIN_FREE_MB )) || die "poco espacio libre en $SILO_BACKUP_ROOT: ${FREE} MB < ${SILO_BACKUP_MIN_FREE_MB} MB"

WORK=$(mktemp -d "$SILO_BACKUP_ROOT/.work.XXXXXX")
P="$WORK/payload"
mkdir -p "$P/db" "$P/stack"
gpg_tmp_home

# ---------------------------------------------------------------------------
# 1) Instantánea consistente: una sesión psql abre REPEATABLE READ, exporta el snapshot,
#    cuenta filas y lista adjuntos; pg_dump usa ese mismo snapshot.
# ---------------------------------------------------------------------------
FAIL_MSG="instantánea / conteo de filas"
log "abriendo instantánea en $SILO_DB_CONTAINER"
coproc SNAP { db_exec_in sh -c 'exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'; }
SNAP_IN=${SNAP[1]}
SNAP_OUT=${SNAP[0]}

printf '%s\n' "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;" "SELECT pg_export_snapshot();" >&"$SNAP_IN"
read -r -t 60 SNAPSHOT <&"$SNAP_OUT" || die "no se pudo exportar el snapshot"
[[ "$SNAPSHOT" =~ ^[0-9A-Fa-f-]+$ ]] || die "snapshot inesperado"

{
  printf '%s\n' "SELECT current_user || chr(9) || current_database() || chr(9) || current_setting('server_version');"
  printf '%s\n' '\echo __COUNTS__'
  printf '%s\n' "$COUNT_TABLES_SQL"
  printf '%s\n' '\echo __PATHS__'
  printf '%s\n' "SELECT storage_path FROM public.attachments WHERE storage_path IS NOT NULL AND storage_path <> '' ORDER BY 1;"
  printf '%s\n' '\echo __END__'
} >&"$SNAP_IN"

section=meta
: >"$P/db/table-counts.tsv"
: >"$P/db/attachment-paths.txt"
DB_META=""
while IFS= read -r -t 300 line <&"$SNAP_OUT"; do
  case "$line" in
    __COUNTS__) section=counts; continue ;;
    __PATHS__) section=paths; continue ;;
    __END__) section=end; break ;;
  esac
  [[ -z "$line" ]] && continue
  case "$section" in
    meta) DB_META=$line ;;
    counts) printf '%s\n' "$line" >>"$P/db/table-counts.tsv" ;;
    paths) printf '%s\n' "$line" >>"$P/db/attachment-paths.txt" ;;
  esac
done
[[ "$section" == end ]] || die "la sesión de instantánea terminó antes de tiempo"
IFS=$'\t' read -r DB_ROLE DB_NAME DB_VERSION <<<"$DB_META"
[[ -n "$DB_ROLE" && -n "$DB_NAME" ]] || die "no se pudo leer rol/base"
N_TABLES=$(wc -l <"$P/db/table-counts.tsv")
(( N_TABLES > 0 )) || die "no se contó ninguna tabla"

FAIL_MSG="pg_dump"
log "pg_dump de $DB_NAME ($N_TABLES tablas) con snapshot exportado"
db_exec sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -Z0 --snapshot="$1"' sh "$SNAPSHOT" >"$P/db/silo.dump"
PG_DUMP_VERSION=$(db_exec pg_dump --version)

FAIL_MSG="pg_dumpall --globals-only"
db_exec sh -c 'exec pg_dumpall -U "$POSTGRES_USER" --globals-only --no-role-passwords' >"$P/db/globals.sql"

printf '%s\n' "COMMIT;" '\q' >&"$SNAP_IN"
exec {SNAP_IN}>&-
wait "$SNAP_PID" 2>/dev/null || true
SNAP_PID=""

# ---------------------------------------------------------------------------
# 2) Validación del dump: el TOC se lee y trae las tablas sentinela con datos.
# ---------------------------------------------------------------------------
FAIL_MSG="validación del dump"
db_exec_in pg_restore -l <"$P/db/silo.dump" >"$WORK/toc.txt"
N_DATA=$(grep -c ' TABLE DATA ' "$WORK/toc.txt" || true)
(( N_DATA >= N_TABLES )) || die "el TOC trae $N_DATA TABLE DATA y se contaron $N_TABLES tablas"
for t in "${REQUIRED_TABLES[@]}"; do
  grep -q " TABLE DATA ${t%%.*} ${t#*.} " "$WORK/toc.txt" || die "falta $t en el dump"
done
log "dump ok: $(du -h "$P/db/silo.dump" | cut -f1), $N_DATA tablas con datos"

# ---------------------------------------------------------------------------
# 3) Adjuntos y archivos del stack
# ---------------------------------------------------------------------------
FAIL_MSG="adjuntos"
MISSING=0
while IFS= read -r rel; do
  [[ -f "$SILO_STACK_DIR/data/$rel" ]] || MISSING=$((MISSING + 1))
done <"$P/db/attachment-paths.txt"
N_PATHS=$(wc -l <"$P/db/attachment-paths.txt")
(( MISSING == 0 )) || log "AVISO: $MISSING de $N_PATHS adjuntos referenciados en la base no existen en disco"

cp "$SILO_STACK_DIR/docker-compose.yml" "$P/stack/docker-compose.yml"
INCLUDE_ENV=false
if [[ "$SILO_BACKUP_INCLUDE_ENV" == 1 && -f "$SILO_STACK_DIR/.env" ]]; then
  cp "$SILO_STACK_DIR/.env" "$P/stack/silo.env"
  chmod 600 "$P/stack/silo.env"
  INCLUDE_ENV=true
fi

FAIL_MSG="sumas SHA-256"
(
  cd "$P" || exit 1
  find db stack -type f -print0 | sort -z | xargs -0 sha256sum
  cd "$SILO_STACK_DIR/data" || exit 1
  find uploads -type f -print0 | sort -z | xargs -0 -r sha256sum
) >"$WORK/SHA256SUMS"
mv "$WORK/SHA256SUMS" "$P/SHA256SUMS"
UP_FILES=$(find "$SILO_STACK_DIR/data/uploads" -type f | wc -l)
UP_BYTES=$(du -sb "$SILO_STACK_DIR/data/uploads" | cut -f1)

jq -n \
  --argjson fv "$SILO_BACKUP_FORMAT_VERSION" \
  --arg created "$STARTED_AT" --arg stamp "$STAMP" --arg host "$(hostname)" \
  --arg stack "$SILO_STACK_DIR" --arg container "$SILO_DB_CONTAINER" \
  --arg db "$DB_NAME" --arg role "$DB_ROLE" --arg ver "$DB_VERSION" --arg pgdump "$PG_DUMP_VERSION" \
  --arg image "$(docker inspect -f '{{.Config.Image}}' "$SILO_DB_CONTAINER")" \
  --arg snapshot "$SNAPSHOT" \
  --argjson ntables "$N_TABLES" --argjson ndata "$N_DATA" \
  --argjson upfiles "$UP_FILES" --argjson upbytes "$UP_BYTES" \
  --argjson npaths "$N_PATHS" --argjson missing "$MISSING" \
  --argjson env "$INCLUDE_ENV" \
  --rawfile counts "$P/db/table-counts.tsv" \
  '{
     format_version: $fv, created_at: $created, stamp: $stamp, host: $host,
     source: {stack_dir: $stack, container: $container, image: $image, database: $db, role: $role,
              server_version: $ver, pg_dump: $pgdump, snapshot: $snapshot},
     tables: ($counts | split("\n") | map(select(length > 0) | split("\t") | {key: .[0], value: (.[1] | tonumber)}) | from_entries),
     table_count: $ntables, toc_table_data: $ndata,
     uploads: {files: $upfiles, bytes: $upbytes},
     attachments: {with_storage_path: $npaths, missing_on_disk: $missing},
     includes_env: $env
   } | .total_rows = ([.tables[]] | add)' >"$P/manifest.json"

# ---------------------------------------------------------------------------
# 4) Empaquetar + comprimir + cifrar, y comprobar que se descifra entero.
# ---------------------------------------------------------------------------
FAIL_MSG="empaquetado/cifrado"
OUT_TMP="$SILO_ARCHIVE_DIR/.$NAME.partial"
tar -C "$P" -cf - manifest.json SHA256SUMS db stack -C "$SILO_STACK_DIR/data" uploads \
  | zstd -q -T1 -"$SILO_BACKUP_ZSTD_LEVEL" \
  | gpg_encrypt "$OUT_TMP"

FAIL_MSG="prueba de descifrado"
gpg_decrypt "$OUT_TMP" | zstd -dcq | tar -tf - >"$WORK/list.txt"
grep -qx 'manifest.json' "$WORK/list.txt" || die "el archivo cifrado no trae manifest.json"
grep -qx 'db/silo.dump' "$WORK/list.txt" || die "el archivo cifrado no trae db/silo.dump"

chmod 600 "$OUT_TMP"
mv "$OUT_TMP" "$SILO_ARCHIVE_DIR/$NAME"
OUT_TMP=""
( cd "$SILO_ARCHIVE_DIR" && sha256sum "$NAME" >"$NAME.sha256" && chmod 600 "$NAME.sha256" )
SIZE=$(stat -c %s "$SILO_ARCHIVE_DIR/$NAME")
TOTAL_ROWS=$(jq '.total_rows' "$P/manifest.json")

STATE_JSON=$(jq -n --arg s ok --arg started "$STARTED_AT" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg archive "$NAME" --argjson size "$SIZE" --argjson tables "$N_TABLES" --argjson rows "$TOTAL_ROWS" \
  --argjson upfiles "$UP_FILES" --argjson missing "$MISSING" \
  '{status:$s, started_at:$started, finished_at:$at, archive:$archive, size_bytes:$size,
    tables:$tables, total_rows:$rows, upload_files:$upfiles, attachments_missing_on_disk:$missing}')
printf '%s\n' "$STATE_JSON" | write_state last-backup-ok
printf '%s\n' "$STATE_JSON" | write_state last-backup
log "respaldo OK: $NAME ($(numfmt --to=iec "$SIZE"), $N_TABLES tablas, $TOTAL_ROWS filas, $UP_FILES adjuntos)"

if (( PRUNE )); then
  FAIL_MSG="rotación"
  prune_archives 0
fi
