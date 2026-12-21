#!/usr/bin/env bash
# Crea la clave simétrica de los respaldos (una sola vez). NUNCA la imprime.
# Por defecto: ~/.config/silo-backup/passphrase, modo 600, 64 caracteres aleatorios (≈384 bits).
# Si ya existe, no la pisa (los respaldos viejos quedarían ilegibles).
#
# Uso: silo-backup-keygen.sh
SILO_LOG_TAG=silo-backup-keygen
# shellcheck source=../lib/common.sh
source "$(dirname "$(readlink -f "$0")")/../lib/common.sh"
case "${1:-}" in -h|--help) sed -n '2,6p' "$0"; exit 0 ;; "") ;; *) die "argumento desconocido: $1" ;; esac

load_config
require_cmds openssl
KEY="$SILO_BACKUP_KEY_FILE"
[[ ! -e "$KEY" ]] || die "ya existe $KEY: no la reemplazo. Para rotarla ver README.md → «Rotar la clave»."
ensure_private_dir "$(dirname "$KEY")"
( umask 077; openssl rand -base64 48 | tr -d '\n' >"$KEY.tmp" )
chmod 600 "$KEY.tmp"
mv "$KEY.tmp" "$KEY"
log "clave creada en $KEY (modo 600). Huella (no es la clave): $(sha256sum "$KEY" | cut -c1-12)"
log "Guardá una copia FUERA del servidor a mano (gestor de contraseñas): sin ella los respaldos no se pueden leer."
