#!/usr/bin/env bash
# Descifra un respaldo en un directorio privado nuevo y valida todas sus sumas.
# Es el primer paso de una restauración manual (ver README.md → «Restaurar producción»).
# El directorio resultante contiene datos y secretos EN CLARO: borralo (rm -rf) al terminar.
#
# Uso: silo-backup-extract.sh [ARCHIVO] DESTINO
#   ARCHIVO  nombre en archives/ o ruta; si se omite, el más nuevo.
#   DESTINO  directorio que NO debe existir (se crea con modo 700).
SILO_LOG_TAG=silo-backup-extract
# shellcheck source=../lib/common.sh
source "$(dirname "$(readlink -f "$0")")/../lib/common.sh"

case "${1:-}" in -h|--help|"") sed -n '2,8p' "$0"; exit 0 ;; esac
if (( $# == 1 )); then ARG=""; DEST=$1
elif (( $# == 2 )); then ARG=$1; DEST=$2
else die "uso: silo-backup-extract.sh [ARCHIVO] DESTINO"; fi

load_config
require_cmds gpg gpgconf zstd tar sha256sum jq
check_key_file
ARCHIVE=$(resolve_archive "$ARG")
[[ ! -e "$DEST" ]] || die "$DEST ya existe"
gpg_tmp_home
OK=0
# Sólo borramos DESTINO si lo creamos nosotros y la verificación no terminó bien.
trap 'gpg_tmp_cleanup; (( OK )) || rm -rf -- "$DEST"' EXIT
extract_verified "$ARCHIVE" "$DEST"
# shellcheck disable=SC2034  # OK se lee en el trap
OK=1
DEST=$(readlink -f "$DEST")
log "extraído y verificado en $DEST"
jq -r '"  creado:   \(.created_at)\n  base:     \(.source.database) (\(.source.server_version), imagen \(.source.image))\n  tablas:   \(.table_count), filas: \(.total_rows)\n  adjuntos: \(.uploads.files) archivos\n  .env:     \(if .includes_env then "incluido en stack/silo.env" else "no incluido" end)"' "$DEST/manifest.json" >&2
log "contiene datos y secretos en claro: borralo con  rm -rf '$DEST'  cuando termines"
