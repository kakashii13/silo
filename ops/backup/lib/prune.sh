# shellcheck shell=bash
# Rotación abuelo-padre-hijo de los archivos silo-<UTC>.tar.zst.gpg.
# Requiere common.sh cargado y load_config ejecutado.
#
# Se conserva, mirando del más nuevo al más viejo:
#   - el más nuevo de cada uno de los últimos SILO_BACKUP_KEEP_DAILY días distintos,
#   - el más nuevo de cada una de las últimas SILO_BACKUP_KEEP_WEEKLY semanas ISO distintas,
#   - el más nuevo de cada uno de los últimos SILO_BACKUP_KEEP_MONTHLY meses distintos,
#   - y siempre el más nuevo de todos.
# Un archivo puede cubrir varias categorías a la vez. El resto se borra (con su .sha256).

prune_archives() { # $1 = 1 para simulacro (no borra)
  local dry=${1:-0} f s day week month i=0
  local nd=0 nw=0 nm=0 kept=0 removed=0
  local -A seen_d=() seen_w=() seen_m=() keep=()
  local -a all=()
  mapfile -t all < <(list_archives)

  for f in "${all[@]}"; do
    s=$(archive_stamp "$f")
    [[ "$s" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || { log "rotación: ignoro nombre raro $f"; keep[$f]=1; continue; }
    day=${s:0:8}
    month=${s:0:6}
    week=$(date -u -d "${s:0:4}-${s:4:2}-${s:6:2}" +%G-W%V)
    (( i == 0 )) && keep[$f]=1
    i=$((i + 1))
    if [[ -z "${seen_d[$day]:-}" ]]; then
      seen_d[$day]=1
      if (( nd < SILO_BACKUP_KEEP_DAILY )); then keep[$f]=1; nd=$((nd + 1)); fi
    fi
    if [[ -z "${seen_w[$week]:-}" ]]; then
      seen_w[$week]=1
      if (( nw < SILO_BACKUP_KEEP_WEEKLY )); then keep[$f]=1; nw=$((nw + 1)); fi
    fi
    if [[ -z "${seen_m[$month]:-}" ]]; then
      seen_m[$month]=1
      if (( nm < SILO_BACKUP_KEEP_MONTHLY )); then keep[$f]=1; nm=$((nm + 1)); fi
    fi
  done

  for f in "${all[@]}"; do
    if [[ -n "${keep[$f]:-}" ]]; then
      kept=$((kept + 1))
      (( dry )) && printf 'conservar %s\n' "$f"
    else
      removed=$((removed + 1))
      if (( dry )); then
        printf 'borrar    %s\n' "$f"
      else
        rm -f -- "$SILO_ARCHIVE_DIR/$f" "$SILO_ARCHIVE_DIR/$f.sha256"
      fi
    fi
  done

  # Restos de corridas interrumpidas (kill -9, apagón) con más de un día.
  if (( ! dry )); then
    find "$SILO_BACKUP_ROOT" -maxdepth 1 -type d -name '.work*' -mmin +1440 -exec rm -rf {} + 2>/dev/null || true
    find "$SILO_ARCHIVE_DIR" -maxdepth 1 -type f -name '.*.partial' -mmin +1440 -delete 2>/dev/null || true
  fi
  log "rotación: $kept conservados, $removed $( (( dry )) && echo 'a borrar (simulacro)' || echo borrados)"
}
