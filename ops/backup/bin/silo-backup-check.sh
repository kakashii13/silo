#!/usr/bin/env bash
# Monitoreo de los respaldos de Silo en el servidor. Imprime una línea de estado y sale con
#   0 = OK, 1 = AVISO, 2 = CRÍTICO (convención Nagios/Uptime Kuma).
# Revisa: último respaldo exitoso (edad y que el último intento no haya fallado), última restauración
# de prueba (edad y resultado), que el archivo más nuevo exista con su .sha256, la clave, y el espacio libre.
# Si existe $SILO_KUMA_PUSH_URL_FILE (URL "push" de Uptime Kuma en 127.0.0.1), reporta ahí up/down.
# La URL (contiene un token) nunca se imprime.
#
# Uso: silo-backup-check.sh [--quiet] [--no-push]
SILO_LOG_TAG=silo-backup-check
# shellcheck source=../lib/common.sh
source "$(dirname "$(readlink -f "$0")")/../lib/common.sh"
set +e  # evaluamos todo y decidimos al final

QUIET=0; PUSH=1
for a in "$@"; do
  case "$a" in
    --quiet) QUIET=1 ;;
    --no-push) PUSH=0 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) die "argumento desconocido: $a" ;;
  esac
done

load_config
require_cmds jq date df
NOW=$(date +%s)
LEVEL=0
MSGS=()
warn() { (( LEVEL < 1 )) && LEVEL=1; MSGS+=("AVISO: $*"); }
crit() { LEVEL=2; MSGS+=("CRIT: $*"); }
age_h() { echo $(( (NOW - $(date -u -d "$1" +%s)) / 3600 )); }

S="$SILO_BACKUP_STATE_DIR"
# --- respaldo ---
if [[ -f "$S/last-backup-ok.json" ]]; then
  ok_at=$(jq -r '.finished_at' "$S/last-backup-ok.json")
  ok_archive=$(jq -r '.archive' "$S/last-backup-ok.json")
  h=$(age_h "$ok_at")
  (( h <= SILO_CHECK_MAX_BACKUP_AGE_H )) || crit "último respaldo OK hace ${h}h (máx ${SILO_CHECK_MAX_BACKUP_AGE_H}h)"
  [[ -f "$SILO_ARCHIVE_DIR/$ok_archive" ]] || crit "falta el archivo del último respaldo ($ok_archive)"
  [[ -f "$SILO_ARCHIVE_DIR/$ok_archive.sha256" ]] || warn "falta $ok_archive.sha256"
  missing=$(jq -r '.attachments_missing_on_disk // 0' "$S/last-backup-ok.json")
  (( missing == 0 )) || warn "$missing adjuntos referenciados en la base no existen en disco"
  MSGS+=("respaldo ${h}h")
else
  crit "nunca hubo un respaldo exitoso"
fi
if [[ -f "$S/last-backup.json" ]] && [[ "$(jq -r '.status' "$S/last-backup.json")" != ok ]]; then
  crit "el último intento de respaldo falló: $(jq -r '.message' "$S/last-backup.json")"
fi
n=$(list_archives | wc -l)
MSGS+=("$n archivos")

# --- restauración de prueba ---
if [[ -f "$S/last-verify.json" ]]; then
  v_status=$(jq -r '.status' "$S/last-verify.json")
  v_at=$(jq -r '.finished_at' "$S/last-verify.json")
  vh=$(age_h "$v_at")
  if [[ "$v_status" != ok ]]; then
    crit "la última restauración de prueba falló: $(jq -r '.message' "$S/last-verify.json")"
  elif (( vh > SILO_CHECK_MAX_VERIFY_AGE_H )); then
    warn "última restauración de prueba hace ${vh}h (máx ${SILO_CHECK_MAX_VERIFY_AGE_H}h)"
  fi
  MSGS+=("prueba ${vh}h")
else
  warn "todavía no hubo restauración de prueba"
fi

# --- clave y disco ---
[[ -f "$SILO_BACKUP_KEY_FILE" ]] || crit "no existe la clave de cifrado"
if [[ -d "$SILO_BACKUP_ROOT" ]]; then
  free=$(free_mb "$SILO_BACKUP_ROOT")
  (( free >= SILO_BACKUP_MIN_FREE_MB )) || warn "poco espacio libre: ${free} MB"
fi

case $LEVEL in 0) STATUS=OK ;; 1) STATUS=AVISO ;; *) STATUS=CRITICO ;; esac
LINE="silo-backup $STATUS - $(printf '%s; ' "${MSGS[@]}")"
LINE=${LINE%; }
(( QUIET && LEVEL == 0 )) || echo "$LINE"

if (( PUSH )) && [[ -f "$SILO_KUMA_PUSH_URL_FILE" ]] && command -v curl >/dev/null; then
  url=$(head -n1 "$SILO_KUMA_PUSH_URL_FILE")
  url=${url%%\?*}
  st=up; (( LEVEL == 2 )) && st=down
  curl -fsS -m 10 -o /dev/null -G "$url" --data-urlencode "status=$st" --data-urlencode "msg=$LINE" \
    || echo "silo-backup-check: no se pudo avisar a Uptime Kuma" >&2
fi
exit $LEVEL
