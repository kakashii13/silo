#!/usr/bin/env bash
# Prueba de restauración real de un respaldo de Silo en una base AISLADA:
#   1. comprueba la suma del archivo, lo descifra y valida cada SHA-256 interno (dump, adjuntos, stack);
#   2. levanta un Postgres desechable (misma imagen que producción) SIN red (--network none),
#      con volumen anónimo y límite de memoria;
#   3. restaura globals + dump con pg_restore --exit-on-error;
#   4. compara el conteo exacto de filas de cada tabla contra el manifiesto (tomado en la misma instantánea
#      que el dump), revisa esquemas compras/finanzas, extensiones y que cada adjunto referenciado exista;
#   5. borra contenedor, volumen y archivos descifrados, y deja el resultado en last-verify.json.
# Producción no se toca: este script nunca se conecta a silo-db-1 ni al stack.
#
# Uso: silo-backup-verify.sh [--keep] [ARCHIVO]
#   ARCHIVO  nombre en archives/ o ruta; por defecto el más nuevo.
#   --keep   deja el contenedor aislado corriendo para inspeccionarlo (se imprime cómo entrar y borrarlo).
SILO_LOG_TAG=silo-backup-verify
# shellcheck source=../lib/common.sh
source "$(dirname "$(readlink -f "$0")")/../lib/common.sh"

KEEP=0
ARG=""
while (( $# )); do
  case "$1" in
    --keep) KEEP=1 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    -*) die "opción desconocida: $1" ;;
    *) [[ -z "$ARG" ]] || die "sobra el argumento $1"; ARG=$1 ;;
  esac
  shift
done

load_config
require_cmds docker gpg gpgconf zstd tar sha256sum jq flock diff sort
check_key_file
take_lock

STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
ARCHIVE=$(resolve_archive "$ARG")
NAME=$(basename "$ARCHIVE")
CNAME="silo-restore-verify-$(date -u +%Y%m%d%H%M%S)-$$"
WORK=""
STARTED_CONTAINER=0
FAIL_MSG="falló (ver log)"

on_exit() {
  local rc=$?
  set +e
  if (( STARTED_CONTAINER )); then
    if (( KEEP && rc == 0 )); then
      log "contenedor aislado conservado: $CNAME (sin red)."
      log "  entrar:  docker exec -it $CNAME psql -U ${DB_ROLE:-silo} -d ${DB_NAME:-silo}"
      log "  borrar:  docker rm -f -v $CNAME"
    else
      docker rm -f -v "$CNAME" >/dev/null 2>&1
    fi
  fi
  [[ -n "$WORK" && -d "$WORK" ]] && rm -rf "$WORK"
  gpg_tmp_cleanup
  if (( rc != 0 )); then
    jq -n --arg s fail --arg archive "$NAME" --arg started "$STARTED_AT" \
      --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg msg "$FAIL_MSG" --argjson rc "$rc" \
      '{status:$s, archive:$archive, started_at:$started, finished_at:$at, exit_code:$rc, message:$msg}' \
      | write_state last-verify
    log "verificación FALLIDA (rc=$rc): $FAIL_MSG"
  fi
}
trap on_exit EXIT

# ---------------------------------------------------------------------------
# 1) Descifrar y validar sumas
# ---------------------------------------------------------------------------
FAIL_MSG="descifrado / sumas"
ensure_private_dir "$SILO_BACKUP_ROOT"
FREE=$(free_mb "$SILO_BACKUP_ROOT")
(( FREE >= SILO_BACKUP_MIN_FREE_MB )) || die "poco espacio libre: ${FREE} MB"
WORK=$(mktemp -d "$SILO_BACKUP_ROOT/.work-verify.XXXXXX")
X="$WORK/x"
gpg_tmp_home
log "verificando $NAME"
extract_verified "$ARCHIVE" "$X"
M="$X/manifest.json"
DB_ROLE=$(jq -r '.source.role' "$M")
DB_NAME=$(jq -r '.source.database' "$M")
[[ "$DB_ROLE" =~ ^[A-Za-z_][A-Za-z0-9_]*$ && "$DB_NAME" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || die "rol/base inválidos en el manifiesto"
for t in "${REQUIRED_TABLES[@]}"; do
  jq -e --arg t "$t" '.tables | has($t)' "$M" >/dev/null || die "el manifiesto no trae $t"
done
log "sumas ok: $(jq -r '"\(.table_count) tablas, \(.total_rows) filas, \(.uploads.files) adjuntos, creado \(.created_at)"' "$M")"

# ---------------------------------------------------------------------------
# 2) Postgres desechable y aislado
# ---------------------------------------------------------------------------
FAIL_MSG="arranque de Postgres aislado"
docker image inspect "$SILO_RESTORE_IMAGE" >/dev/null 2>&1 \
  || die "no está la imagen $SILO_RESTORE_IMAGE localmente (no se descarga sola: docker pull $SILO_RESTORE_IMAGE)"
docker run -d --name "$CNAME" \
  --network none \
  --memory "$SILO_RESTORE_MEMORY" \
  --label org.silo.backup=verify \
  -e POSTGRES_USER="$DB_ROLE" \
  -e POSTGRES_DB="$DB_NAME" \
  -e POSTGRES_PASSWORD="$(head -c 32 /dev/urandom | sha256sum | cut -c1-40)" \
  "$SILO_RESTORE_IMAGE" \
  postgres -c fsync=off -c synchronous_commit=off -c full_page_writes=off \
           -c shared_buffers=64MB -c maintenance_work_mem=64MB -c max_wal_size=512MB >/dev/null
STARTED_CONTAINER=1

# El entrypoint arranca primero un servidor temporal sólo por socket; el definitivo escucha en 127.0.0.1.
ready=0
for _ in $(seq 1 120); do
  if docker exec "$CNAME" pg_isready -q -h 127.0.0.1 -U "$DB_ROLE" -d "$DB_NAME" </dev/null 2>/dev/null; then ready=1; break; fi
  [[ "$(docker inspect -f '{{.State.Running}}' "$CNAME" 2>/dev/null)" == true ]] || break
  sleep 1
done
(( ready )) || { docker logs --tail 30 "$CNAME" >&2 || true; die "el Postgres aislado no arrancó"; }

cpsql() { docker exec "$CNAME" psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$DB_ROLE" -d "$DB_NAME" "$@" </dev/null; }
cpsql_in() { docker exec -i "$CNAME" psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$DB_ROLE" -d "$DB_NAME"; }

# ---------------------------------------------------------------------------
# 3) Restaurar
# ---------------------------------------------------------------------------
FAIL_MSG="restauración de globales"
# Los roles ya creados por la imagen dan "already exists"; cualquier otro error es fatal.
docker exec -i "$CNAME" psql -X -q -U "$DB_ROLE" -d postgres <"$X/db/globals.sql" >/dev/null 2>"$WORK/globals.err" || true
if grep -E 'ERROR' "$WORK/globals.err" | grep -v 'already exists' >"$WORK/globals.fatal"; then
  head -5 "$WORK/globals.fatal" >&2
  die "errores al aplicar globals.sql"
fi

FAIL_MSG="pg_restore"
T0=$(date +%s)
docker exec -i "$CNAME" pg_restore -U "$DB_ROLE" -d "$DB_NAME" --exit-on-error <"$X/db/silo.dump"
RESTORE_S=$(( $(date +%s) - T0 ))
log "pg_restore ok en ${RESTORE_S}s"

# ---------------------------------------------------------------------------
# 4) Comprobaciones
# ---------------------------------------------------------------------------
FAIL_MSG="conteo de filas"
printf '%s\n' "$COUNT_TABLES_SQL" | cpsql_in | sed '/^$/d' | sort >"$WORK/restored.tsv"
sort "$X/db/table-counts.tsv" >"$WORK/expected.tsv"
if ! diff -u "$WORK/expected.tsv" "$WORK/restored.tsv" >"$WORK/counts.diff"; then
  head -40 "$WORK/counts.diff" >&2
  die "los conteos de filas restaurados no coinciden con el manifiesto"
fi
N_TABLES=$(wc -l <"$WORK/restored.tsv")
TOTAL_ROWS=$(awk -F'\t' '{s += $2} END {print s + 0}' "$WORK/restored.tsv")

FAIL_MSG="esquemas / extensiones"
for s in "${REQUIRED_SCHEMAS[@]}"; do
  [[ "$(cpsql -c "SELECT count(*) FROM pg_namespace WHERE nspname = '$s'")" == 1 ]] || die "falta el esquema $s"
done
for e in vector pgcrypto; do
  [[ "$(cpsql -c "SELECT count(*) FROM pg_extension WHERE extname = '$e'")" == 1 ]] || die "falta la extensión $e"
done
# Una consulta real por módulo (no sólo que existan las tablas).
cpsql -c "SELECT count(*) FROM compras.tickets t LEFT JOIN compras.ticket_lines l ON l.ticket_id = t.id" >/dev/null
cpsql -c "SELECT count(*) FROM finanzas.transactions" >/dev/null
cpsql -c "SELECT count(*) FROM public.items i LEFT JOIN public.attachments a ON a.item_id = i.id" >/dev/null

FAIL_MSG="adjuntos"
cpsql -c "SELECT storage_path FROM public.attachments WHERE storage_path IS NOT NULL AND storage_path <> '' ORDER BY 1" \
  | sed '/^$/d' >"$WORK/paths.txt"
diff -q <(sort "$X/db/attachment-paths.txt") <(sort "$WORK/paths.txt") >/dev/null \
  || die "las rutas de adjuntos restauradas no coinciden con el manifiesto"
MISSING=0
while IFS= read -r rel; do
  [[ "$rel" != *..* && -f "$X/$rel" ]] || MISSING=$((MISSING + 1))
done <"$WORK/paths.txt"
EXPECTED_MISSING=$(jq '.attachments.missing_on_disk' "$M")
(( MISSING <= EXPECTED_MISSING )) || die "faltan $MISSING adjuntos en el respaldo (el manifiesto esperaba $EXPECTED_MISSING)"
N_PATHS=$(wc -l <"$WORK/paths.txt")

jq -n --arg s ok --arg archive "$NAME" --arg started "$STARTED_AT" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --arg created "$(jq -r '.created_at' "$M")" --argjson secs "$RESTORE_S" \
  --argjson tables "$N_TABLES" --argjson rows "$TOTAL_ROWS" \
  --argjson paths "$N_PATHS" --argjson missing "$MISSING" \
  --argjson upfiles "$(jq '.uploads.files' "$M")" \
  '{status:$s, archive:$archive, backup_created_at:$created, started_at:$started, finished_at:$at,
    restore_seconds:$secs, tables:$tables, total_rows:$rows, upload_files:$upfiles,
    attachments_referenced:$paths, attachments_missing:$missing}' | write_state last-verify
log "verificación OK: $NAME → $N_TABLES tablas y $TOTAL_ROWS filas idénticas al manifiesto; $N_PATHS adjuntos referenciados, $MISSING faltantes"
