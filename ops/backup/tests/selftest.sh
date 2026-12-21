#!/usr/bin/env bash
# Autoprueba offline (sin Docker ni base): cifrado/descifrado, detección de manipulación,
# clave equivocada, rotación y monitoreo. Todo ocurre en un directorio temporal que se borra al final.
# Uso: tests/selftest.sh
# shellcheck disable=SC2015  # ok/bad nunca fallan: A && ok || bad es seguro acá
set -Eeuo pipefail
umask 077
HERE=$(dirname "$(readlink -f "$0")")
BIN="$HERE/../bin"
T=$(mktemp -d "${TMPDIR:-/tmp}/silo-backup-selftest.XXXXXX")
trap 'rm -rf "$T"' EXIT

export SILO_BACKUP_CONFIG="$T/conf"
cat >"$SILO_BACKUP_CONFIG" <<EOF
SILO_BACKUP_ROOT=$T/root
SILO_BACKUP_STATE_DIR=$T/state
SILO_BACKUP_KEY_FILE=$T/key/passphrase
SILO_BACKUP_MIN_FREE_MB=1
SILO_KUMA_PUSH_URL_FILE=$T/no-kuma
EOF
chmod 600 "$SILO_BACKUP_CONFIG"

pass=0; fail=0
ok()  { pass=$((pass + 1)); printf '  ok   %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  FAIL %s\n' "$1"; }
expect_ok()   { local d=$1; shift; if "$@" >/dev/null 2>&1; then ok "$d"; else bad "$d"; fi; }
expect_fail() { local d=$1; shift; if "$@" >/dev/null 2>&1; then bad "$d"; else ok "$d"; fi; }

echo "== clave"
expect_ok "keygen crea la clave" "$BIN/silo-backup-keygen.sh"
[[ "$(stat -c %a "$T/key/passphrase")" == 600 ]] && ok "clave con modo 600" || bad "clave con modo 600"
expect_fail "keygen no pisa una clave existente" "$BIN/silo-backup-keygen.sh"
expect_fail "keygen no imprime la clave" grep -qF "$(cat "$T/key/passphrase")" <("$BIN/silo-backup-keygen.sh" 2>&1 || true)

echo "== archivo cifrado de juguete"
# shellcheck source=../lib/common.sh
source "$HERE/../lib/common.sh"
set +e +E; set -u
load_config
mkdir -p "$SILO_ARCHIVE_DIR" "$T/p/db" "$T/p/stack" "$T/p/uploads/2026/12"
echo "dump" >"$T/p/db/silo.dump"; echo "-- g" >"$T/p/db/globals.sql"
printf 'public.items\t3\n' >"$T/p/db/table-counts.tsv"; : >"$T/p/db/attachment-paths.txt"
echo "x" >"$T/p/stack/docker-compose.yml"; echo "MARCADOR-EN-CLARO-silo-selftest" >"$T/p/uploads/2026/12/a_foto.jpg"
echo '{"format_version":1,"created_at":"2026-12-20T00:00:00Z","source":{"database":"silo","server_version":"16","image":"x"},"table_count":1,"total_rows":3,"uploads":{"files":1},"includes_env":false}' >"$T/p/manifest.json"
(cd "$T/p" && find db stack uploads -type f -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS)
A="$SILO_ARCHIVE_DIR/silo-20261220T064000Z.tar.zst.gpg"
gpg_tmp_home
tar -C "$T/p" -cf - . | zstd -q | gpg_encrypt "$A"
(cd "$SILO_ARCHIVE_DIR" && sha256sum "$(basename "$A")" >"$(basename "$A").sha256")
gpg_tmp_cleanup
expect_fail "el archivo cifrado no expone contenido en claro" grep -qa "MARCADOR-EN-CLARO" "$A"

expect_ok "extract descifra y valida" "$BIN/silo-backup-extract.sh" "$T/out1"
[[ -f "$T/out1/uploads/2026/12/a_foto.jpg" ]] && ok "adjunto restaurado" || bad "adjunto restaurado"
[[ "$(stat -c %a "$T/out1")" == 700 ]] && ok "destino con modo 700" || bad "destino con modo 700"
expect_fail "extract no pisa un destino existente" "$BIN/silo-backup-extract.sh" "$T/out1"
[[ -f "$T/out1/manifest.json" ]] && ok "destino existente intacto tras el rechazo" || bad "destino existente intacto tras el rechazo"

cp "$T/key/passphrase" "$T/key/good"
printf 'otra-clave-que-no-es-la-correcta-0123456789' >"$T/key/passphrase"
expect_fail "clave equivocada → falla" "$BIN/silo-backup-extract.sh" "$T/out2"
[[ ! -e "$T/out2" ]] && ok "no deja restos al fallar" || bad "no deja restos al fallar"
cp "$T/key/good" "$T/key/passphrase"

cp "$A" "$T/a.bak"
printf '\x00' | dd of="$A" bs=1 seek=200 conv=notrunc status=none
expect_fail "archivo alterado → falla por .sha256" "$BIN/silo-backup-extract.sh" "$T/out3"
rm -f "$A.sha256"
expect_fail "archivo alterado sin .sha256 → falla por integridad gpg" "$BIN/silo-backup-extract.sh" "$T/out4"
cp "$T/a.bak" "$A"; (cd "$SILO_ARCHIVE_DIR" && sha256sum "$(basename "$A")" >"$(basename "$A").sha256")

echo "== rotación"
rm -f "$SILO_ARCHIVE_DIR"/silo-*
# 400 días de respaldos diarios (uno por día a las 06:40) + 2 del mismo día de hoy.
for i in $(seq 0 399); do
  s=$(date -u -d "2026-12-20 06:40 UTC - $i days" +%Y%m%dT%H%M%SZ)
  touch "$SILO_ARCHIVE_DIR/silo-$s.tar.zst.gpg" "$SILO_ARCHIVE_DIR/silo-$s.tar.zst.gpg.sha256"
done
touch "$SILO_ARCHIVE_DIR/silo-20261220T120000Z.tar.zst.gpg"
"$BIN/silo-backup-prune.sh" --dry-run >"$T/dry.txt" 2>/dev/null
[[ $(find "$SILO_ARCHIVE_DIR" -name 'silo-*.gpg' | wc -l) == 401 ]] && ok "--dry-run no borra" || bad "--dry-run no borra"
expect_ok "prune corre" "$BIN/silo-backup-prune.sh"
mapfile -t kept < <(list_archives)
n=${#kept[@]}
# 7 días (incluye el de las 12:00 de hoy, que desplaza al de las 06:40) + semanas/meses extra.
[[ "${kept[0]}" == silo-20261220T120000Z.tar.zst.gpg ]] && ok "conserva el más nuevo" || bad "conserva el más nuevo"
[[ ! -e "$SILO_ARCHIVE_DIR/silo-20261220T064000Z.tar.zst.gpg" ]] && ok "descarta el duplicado viejo del mismo día" || bad "descarta el duplicado viejo del mismo día"
(( n >= 7 + 4 + 10 && n <= 7 + 5 + 12 )) && ok "cantidad conservada razonable ($n)" || bad "cantidad conservada razonable ($n)"
[[ -z "$(list_archives | awk -F'[-T]' '$2 < 20251201')" ]] && ok "nada más viejo que 12 meses" || bad "nada más viejo que 12 meses"
orph=0; for f in "$SILO_ARCHIVE_DIR"/*.sha256; do [[ -e "${f%.sha256}" ]] || orph=$((orph + 1)); done
(( orph == 0 )) && ok "borra los .sha256 con su archivo" || bad "borra los .sha256 con su archivo ($orph huérfanos)"

echo "== monitoreo"
rm -rf "$SILO_BACKUP_STATE_DIR"
"$BIN/silo-backup-check.sh" --no-push >/dev/null; rc=$?
(( rc == 2 )) && ok "sin respaldos → CRÍTICO (2)" || bad "sin respaldos → CRÍTICO (rc=$rc)"
newest=$(list_archives | head -n1)
mkdir -p "$SILO_BACKUP_STATE_DIR"
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
echo "{\"status\":\"ok\",\"finished_at\":\"$now\",\"archive\":\"$newest\"}" >"$SILO_BACKUP_STATE_DIR/last-backup-ok.json"
cp "$SILO_BACKUP_STATE_DIR/last-backup-ok.json" "$SILO_BACKUP_STATE_DIR/last-backup.json"
touch "$SILO_ARCHIVE_DIR/$newest.sha256"
"$BIN/silo-backup-check.sh" --no-push >/dev/null; rc=$?
(( rc == 1 )) && ok "sin restauración de prueba → AVISO (1)" || bad "sin restauración de prueba → AVISO (rc=$rc)"
echo "{\"status\":\"ok\",\"finished_at\":\"$now\"}" >"$SILO_BACKUP_STATE_DIR/last-verify.json"
"$BIN/silo-backup-check.sh" --no-push >/dev/null; rc=$?
(( rc == 0 )) && ok "todo al día → OK (0)" || bad "todo al día → OK (rc=$rc)"
echo '{"status":"fail","finished_at":"2026-12-20T00:00:00Z","message":"pg_dump"}' >"$SILO_BACKUP_STATE_DIR/last-backup.json"
"$BIN/silo-backup-check.sh" --no-push >/dev/null; rc=$?
(( rc == 2 )) && ok "último intento fallido → CRÍTICO (2)" || bad "último intento fallido → CRÍTICO (rc=$rc)"
cp "$SILO_BACKUP_STATE_DIR/last-backup-ok.json" "$SILO_BACKUP_STATE_DIR/last-backup.json"
old=$(date -u -d '-30 hours' +%Y-%m-%dT%H:%M:%SZ)
echo "{\"status\":\"ok\",\"finished_at\":\"$old\",\"archive\":\"$newest\"}" >"$SILO_BACKUP_STATE_DIR/last-backup-ok.json"
"$BIN/silo-backup-check.sh" --no-push >/dev/null; rc=$?
(( rc == 2 )) && ok "respaldo de hace 30h → CRÍTICO (2)" || bad "respaldo de hace 30h → CRÍTICO (rc=$rc)"

echo
echo "resultado: $pass ok, $fail fallas"
(( fail == 0 ))
