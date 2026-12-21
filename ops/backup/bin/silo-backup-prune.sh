#!/usr/bin/env bash
# Aplica la rotación a $SILO_BACKUP_ROOT/archives (silo-backup.sh ya la corre al terminar).
# Uso: silo-backup-prune.sh [--dry-run]
SILO_LOG_TAG=silo-backup-prune
# shellcheck source=../lib/common.sh
source "$(dirname "$(readlink -f "$0")")/../lib/common.sh"
# shellcheck source=../lib/prune.sh
source "$(dirname "$(readlink -f "$0")")/../lib/prune.sh"

DRY=0
case "${1:-}" in
  --dry-run) DRY=1 ;;
  "") ;;
  -h|--help) sed -n '2,3p' "$0"; exit 0 ;;
  *) die "argumento desconocido: $1" ;;
esac

load_config
require_cmds find date flock
[[ -d "$SILO_ARCHIVE_DIR" ]] || die "no existe $SILO_ARCHIVE_DIR"
(( DRY )) || take_lock
prune_archives "$DRY"
