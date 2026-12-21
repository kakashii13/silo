# shellcheck shell=bash
# Funciones comunes de los scripts de respaldo de Silo (ops/backup).
# Se carga con `source`; no se ejecuta solo.

set -Eeuo pipefail
umask 077

SILO_BACKUP_FORMAT_VERSION=1

log() { printf '%s [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${SILO_LOG_TAG:-silo-backup}" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

# ---------------------------------------------------------------------------
# Configuración
# ---------------------------------------------------------------------------
load_config() {
  local cfg="${SILO_BACKUP_CONFIG:-$HOME/.config/silo-backup/silo-backup.conf}"
  if [[ -f "$cfg" ]]; then
    # El archivo de configuración se "sourcea": tiene que ser nuestro y no escribible por otros.
    local owner mode
    owner=$(stat -c %u "$cfg")
    mode=$(stat -c %a "$cfg")
    [[ "$owner" == "$(id -u)" ]] || die "config $cfg no pertenece a $(id -un)"
    (( (8#$mode & 8#022) == 0 )) || die "config $cfg es escribible por grupo/otros (modo $mode)"
    # shellcheck disable=SC1090
    source "$cfg"
  fi

  : "${SILO_STACK_DIR:=/opt/stacks/silo}"
  : "${SILO_DB_CONTAINER:=silo-db-1}"
  : "${SILO_BACKUP_ROOT:=$HOME/backups/silo-local}"
  : "${SILO_BACKUP_KEY_FILE:=$HOME/.config/silo-backup/passphrase}"
  : "${SILO_BACKUP_STATE_DIR:=$HOME/.local/state/silo-backup}"
  : "${SILO_BACKUP_INCLUDE_ENV:=1}"
  : "${SILO_BACKUP_KEEP_DAILY:=7}"
  : "${SILO_BACKUP_KEEP_WEEKLY:=5}"
  : "${SILO_BACKUP_KEEP_MONTHLY:=12}"
  : "${SILO_BACKUP_MIN_FREE_MB:=2048}"
  : "${SILO_BACKUP_ZSTD_LEVEL:=10}"
  : "${SILO_RESTORE_IMAGE:=pgvector/pgvector:pg16}"
  : "${SILO_RESTORE_MEMORY:=256m}"
  : "${SILO_CHECK_MAX_BACKUP_AGE_H:=26}"
  : "${SILO_CHECK_MAX_VERIFY_AGE_H:=192}"
  : "${SILO_KUMA_PUSH_URL_FILE:=$HOME/.config/silo-backup/kuma-push-url}"

  SILO_ARCHIVE_DIR="$SILO_BACKUP_ROOT/archives"
}

require_cmds() {
  local c
  for c in "$@"; do command -v "$c" >/dev/null 2>&1 || die "falta el comando '$c'"; done
}

ensure_private_dir() {
  mkdir -p "$1"
  chmod 700 "$1"
}

# La clave: archivo propio, modo 600 (o 400), no vacío. Nunca se imprime.
check_key_file() {
  local f="$SILO_BACKUP_KEY_FILE" mode
  [[ -f "$f" ]] || die "no existe la clave $f (ver ops/backup/README.md → «Clave de cifrado»)"
  [[ "$(stat -c %u "$f")" == "$(id -u)" ]] || die "la clave $f no pertenece a $(id -un)"
  mode=$(stat -c %a "$f")
  [[ "$mode" == 600 || "$mode" == 400 ]] || die "la clave $f debe tener modo 600/400 (tiene $mode)"
  [[ $(wc -c <"$f") -ge 32 ]] || die "la clave $f es demasiado corta (<32 bytes)"
}

# gpg con un GNUPGHOME descartable: no toca el llavero del usuario ni deja la clave en caché.
gpg_tmp_home() {
  GNUPGHOME=$(mktemp -d "${TMPDIR:-/tmp}/silo-gpg.XXXXXX")
  export GNUPGHOME
}
gpg_tmp_cleanup() {
  if [[ -n "${GNUPGHOME:-}" && -d "$GNUPGHOME" ]]; then
    gpgconf --kill gpg-agent >/dev/null 2>&1 || true
    rm -rf "$GNUPGHOME"
  fi
}
gpg_encrypt() { # stdin → $1
  gpg --batch --quiet --yes --pinentry-mode loopback \
    --passphrase-file "$SILO_BACKUP_KEY_FILE" \
    --symmetric --cipher-algo AES256 --s2k-mode 3 --s2k-digest-algo SHA512 --s2k-count 65011712 \
    --compress-algo none --output "$1"
}
gpg_decrypt() { # $1 → stdout
  gpg --batch --quiet --pinentry-mode loopback \
    --passphrase-file "$SILO_BACKUP_KEY_FILE" --decrypt "$1"
}

# Ejecuta psql dentro del contenedor de la base usando las credenciales del propio contenedor
# (así la contraseña no pasa por el host ni por la línea de comandos).
# db_exec_in reenvía stdin al contenedor; db_exec no (para no consumir el stdin de quien nos llama).
db_exec() { docker exec "$SILO_DB_CONTAINER" "$@" </dev/null; }
db_exec_in() { docker exec -i "$SILO_DB_CONTAINER" "$@"; }

# Consulta SQL (stdin) que devuelve "schema.tabla<TAB>filas" con count(*) exacto para cada tabla de usuario
# con datos propios (relkind 'r': tablas comunes y particiones hoja). Los padres particionados (p. ej.
# pgboss.job) se excluyen: no tienen datos propios y contarlos duplicaría las filas de sus particiones.
# shellcheck disable=SC2034  # usadas por los scripts que cargan este archivo
COUNT_TABLES_SQL=$(cat <<'SQL'
SELECT format('SELECT %L || chr(9) || count(*) FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'r'
  AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'
ORDER BY n.nspname, c.relname
\gexec
SQL
)

# Esquemas que tienen que existir siempre en un respaldo válido de Silo.
# shellcheck disable=SC2034
REQUIRED_SCHEMAS=(public compras finanzas)
# Tablas sentinela (si faltan, el respaldo/restauración no sirve).
# shellcheck disable=SC2034
REQUIRED_TABLES=(public.raw_captures public.items public.attachments compras.tickets compras.ticket_lines finanzas.transactions finanzas.accounts)

# Archivos de respaldo: silo-YYYYMMDDTHHMMSSZ.tar.zst.gpg
archive_stamp() { local b; b=$(basename "$1"); b=${b#silo-}; printf '%s' "${b%%.tar.zst.gpg}"; }
list_archives() { # más nuevo primero
  find "$SILO_ARCHIVE_DIR" -maxdepth 1 -type f -name 'silo-*Z.tar.zst.gpg' -printf '%f\n' 2>/dev/null | sort -r
}
stamp_to_epoch() { # 20261220T061500Z → epoch
  local s=$1
  date -u -d "${s:0:4}-${s:4:2}-${s:6:2}T${s:9:2}:${s:11:2}:${s:13:2}Z" +%s
}

# Escritura atómica de un JSON de estado.
write_state() { # $1 nombre (last-backup / last-verify), stdin JSON
  local f="$SILO_BACKUP_STATE_DIR/$1.json"
  ensure_private_dir "$SILO_BACKUP_STATE_DIR"
  cat >"$f.tmp"
  mv -f "$f.tmp" "$f"
}

# Lock compartido entre backup y verificación (no correr dos a la vez).
take_lock() {
  ensure_private_dir "$SILO_BACKUP_STATE_DIR"
  exec 9>"$SILO_BACKUP_STATE_DIR/lock"
  flock -n 9 || die "ya hay otro respaldo/verificación corriendo (lock $SILO_BACKUP_STATE_DIR/lock)"
}

free_mb() { df -Pm "$1" | awk 'NR==2 {print $4}'; }

# Ruta absoluta de un archivo de respaldo: nombre (busca en archives/), ruta, o vacío = el más nuevo.
resolve_archive() {
  local a=${1:-}
  if [[ -z "$a" ]]; then
    a=$(list_archives | head -n1)
    [[ -n "$a" ]] || die "no hay respaldos en $SILO_ARCHIVE_DIR"
  fi
  [[ "$a" == */* ]] || a="$SILO_ARCHIVE_DIR/$a"
  [[ -f "$a" ]] || die "no existe el respaldo $a"
  readlink -f "$a"
}

# Comprueba la suma del archivo cifrado, lo descifra y extrae en $2 (que no debe existir)
# y valida todas las sumas internas (base, globales, stack y cada adjunto).
# Requiere gpg_tmp_home antes.
extract_verified() {
  local archive=$1 dest=$2 dir name
  dir=$(dirname "$archive")
  name=$(basename "$archive")
  if [[ -f "$archive.sha256" ]]; then
    (cd "$dir" && sha256sum --quiet -c "$name.sha256") || die "la suma SHA-256 de $name no coincide (archivo dañado)"
  else
    log "AVISO: $name no tiene .sha256 al lado; sigo con la verificación interna"
  fi
  [[ ! -e "$dest" ]] || die "$dest ya existe"
  ensure_private_dir "$dest"
  gpg_decrypt "$archive" | zstd -dcq | tar -xf - -C "$dest" --no-same-owner \
    || die "no se pudo descifrar/extraer $name (¿clave equivocada o archivo dañado?)"
  [[ -f "$dest/manifest.json" && -f "$dest/SHA256SUMS" ]] || die "$name no trae manifest.json/SHA256SUMS"
  jq -e --argjson v "$SILO_BACKUP_FORMAT_VERSION" '.format_version == $v' "$dest/manifest.json" >/dev/null \
    || die "formato de respaldo no soportado"
  (cd "$dest" && sha256sum --quiet --strict -c SHA256SUMS) || die "sumas internas no coinciden"
}
