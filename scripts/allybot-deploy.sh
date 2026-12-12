#!/usr/bin/env bash
# scripts/allybot-deploy.sh — deploy Allybot dari satu commit merge yang sudah disetujui.
#
# File ini adalah SUMBER KEBENARAN di repo. Salinan runtime di /opt/allybot-deploy.sh
# TIDAK otomatis mengikuti file ini; pemasangan salinan runtime adalah langkah
# terpisah yang menunggu persetujuan Vallen tersendiri:
#   cp /opt/Allybot/scripts/allybot-deploy.sh /opt/allybot-deploy.sh
#   chmod +x /opt/allybot-deploy.sh
#   bash -n /opt/allybot-deploy.sh
#
# Dipakai agent sebagai SATU perintah tetap:
#   /opt/allybot-deploy.sh <sha-40-karakter>
# Tujuannya: agent tidak lagi mengeluarkan perintah git satu-satu (itu yang
# sering memicu execution-risk halt). Skrip ini HANYA boleh dijalankan untuk
# deploy yang sudah disetujui Vallen untuk SHA tersebut.
#
# Prinsip: langkah gagal sebelum restart = berhenti + exit non-zero, TANPA restart.
# Larangan keras: tidak menyentuh .env / secret / DB produksi (kecuali membaca
# HD_ONNX_MODEL_PATH dari .env secara read-only, nilainya tidak pernah dicetak),
# tidak git push, tidak merge, tidak deploy commit selain SHA argumen.
#
# Tambahan tiket B fase 1 (audit total 2026-12-12):
# - npm ci otomatis HANYA bila blob package-lock.json berubah antara SHA lama
#   dan SHA target; dilewati bila sama. npm ci gagal = abort sebelum restart,
#   checkout + dependensi dipulihkan ke SHA lama TANPA restart (proses lama
#   masih berjalan; node_modules bisa setengah terhapus oleh npm ci yang gagal).
# - Rollback otomatis bila verifikasi pasca-restart gagal: main lokal di-reset
#   ke SHA sebelumnya, npm ci lagi bila lockfile beda, rebuild, restart,
#   verifikasi ulang. Deploy berikutnya tetap bisa pull --ff-only karena SHA
#   lama adalah ancestor SHA target. Rollback gagal = pesan keras + instruksi
#   manual.
# - Lock anti-konkuren (flock) dan log SHA sebelum/sesudah ke file log.
# Perilaku lain tidak berubah: guard main bersih, pull ff-only, cek HEAD,
# build/typecheck, vitest, node --test dengan toleransi baseline jumlah gagal,
# cek ONNX lokal, restart, verifikasi PID/NRestarts/WA/journal.
#
# Exit code: 0 deploy sukses; 1 gagal sebelum restart (guard/lock/npm ci/
# build/tes/ONNX); 2 argumen salah; 3 verifikasi pasca-restart gagal tetapi
# rollback sukses (produksi kembali ke SHA lama, target TIDAK terdeploy);
# 4 rollback juga gagal (produksi mungkin tidak sehat, perlu tindakan manual).
#
# Override lingkungan HANYA untuk simulasi/dry-run di repo dummy:
#   ALLYBOT_REPO, ALLYBOT_SERVICE, ALLYBOT_DEPLOY_LOCK_FILE,
#   ALLYBOT_DEPLOY_LOG_FILE. Di produksi semuanya memakai default di bawah.
set -euo pipefail

REPO="${ALLYBOT_REPO:-/opt/Allybot}"
SERVICE="${ALLYBOT_SERVICE:-allybot.service}"
LOCK_FILE="${ALLYBOT_DEPLOY_LOCK_FILE:-/opt/allybot-deploy.lock}"
LOG_FILE="${ALLYBOT_DEPLOY_LOG_FILE:-/opt/allybot-deploy.log}"

log_deploy() {
  printf '%s %s\n' "$(date -Is)" "$*" >> "$LOG_FILE" || true
}

# Blob package-lock.json pada satu commit ("none" bila file tidak ada di commit itu).
lockfile_blob() {
  local blob
  blob="$(git ls-tree "$1" -- package-lock.json | awk '{print $3}')"
  printf '%s' "${blob:-none}"
}

# npm ci hanya bila lockfile berubah antara dua SHA. Mengembalikan status npm ci.
LAST_NPM_CI_STATUS=""
maybe_npm_ci() {
  local from_sha="$1" to_sha="$2" label="$3"
  local from_blob to_blob
  from_blob="$(lockfile_blob "$from_sha")"
  to_blob="$(lockfile_blob "$to_sha")"
  if [ "$from_blob" = "$to_blob" ]; then
    LAST_NPM_CI_STATUS="dilewati (package-lock.json tidak berubah)"
    echo "npm ci dilewati ($label): package-lock.json tidak berubah"
    return 0
  fi
  LAST_NPM_CI_STATUS="dijalankan (package-lock.json berubah)"
  echo "package-lock.json berubah ($label): menjalankan npm ci..."
  npm ci
}

# Pulihkan checkout + dependensi + dist ke SHA lama TANPA restart. Dipakai saat
# npm ci gagal sebelum restart: proses lama masih berjalan dari memori, tetapi
# node_modules mungkin setengah terhapus; checkout harus kembali cocok dengan
# proses yang berjalan supaya restart tak sengaja (Restart=always) tidak
# menjalankan kode target dengan dependensi rusak.
restore_prev_without_restart() {
  local cur_sha
  cur_sha="$(git rev-parse HEAD)"
  if [ "$cur_sha" = "$PREV_SHA" ]; then
    return 0
  fi
  echo "Memulihkan checkout ke SHA lama $PREV_SHA (tanpa restart)..."
  git checkout main || return 1
  git reset --hard "$PREV_SHA" || return 1
  maybe_npm_ci "$cur_sha" "$PREV_SHA" "pemulihan" || return 1
  npm run build || return 1
  return 0
}

# Verifikasi pasca-restart. $1 = PID sebelum restart, $2 = epoch restart,
# $3 = 1 bila NRestarts wajib 0 (deploy), 0 bila cukup dilaporkan (rollback:
# crash-loop target bisa menaikkan NRestarts dan reset-nya oleh restart manual
# tidak dijamin, jadi rollback tidak digate angka itu).
# Mengisi VERIFY_NEW_PID / VERIFY_NRESTARTS / VERIFY_WA_TIME. Return 1 + pesan
# ERROR bila ada cek yang gagal. CATATAN: fungsi ini dipanggil dalam kondisi
# if, sehingga set -e tidak berlaku di dalamnya — semua kegagalan ditangani
# eksplisit di sini.
VERIFY_NEW_PID=""
VERIFY_NRESTARTS=""
VERIFY_WA_TIME=""
verify_service() {
  local pid_before="$1" restart_epoch="$2" require_nrestarts_zero="$3"
  local i state pid wa_line err_count
  VERIFY_NEW_PID=""
  VERIFY_NRESTARTS=""
  VERIFY_WA_TIME=""

  for i in $(seq 1 12); do
    state="$(systemctl show "$SERVICE" -p ActiveState | cut -d= -f2)"
    if [ "$state" = "active" ]; then
      pid="$(systemctl show "$SERVICE" -p MainPID | cut -d= -f2)"
      if [ -n "$pid" ] && [ "$pid" != "0" ]; then
        VERIFY_NEW_PID="$pid"
        break
      fi
    fi
    sleep 5
  done
  if [ -z "$VERIFY_NEW_PID" ]; then
    echo "ERROR: service tidak aktif / tidak ada MainPID setelah restart" >&2
    return 1
  fi
  if [ "$VERIFY_NEW_PID" = "$pid_before" ]; then
    echo "ERROR: PID tidak berubah setelah restart ($pid_before)" >&2
    return 1
  fi
  VERIFY_NRESTARTS="$(systemctl show "$SERVICE" -p NRestarts | cut -d= -f2)"
  if [ "$require_nrestarts_zero" = "1" ] && [ "$VERIFY_NRESTARTS" != "0" ]; then
    echo "ERROR: NRestarts=$VERIFY_NRESTARTS (diharapkan 0)" >&2
    return 1
  fi

  wa_line=""
  for i in $(seq 1 24); do
    wa_line="$(journalctl -u "$SERVICE" --since "@$restart_epoch" --no-pager -q | grep -i "connected to WA" | tail -n 1 || true)"
    if [ -n "$wa_line" ]; then
      VERIFY_WA_TIME="$(printf '%s' "$wa_line" | cut -c1-15)"
      break
    fi
    sleep 5
  done
  if [ -z "$VERIFY_WA_TIME" ]; then
    echo "ERROR: WA tidak terhubung dalam 120 detik setelah restart" >&2
    return 1
  fi

  err_count="$(journalctl -u "$SERVICE" --since "@$restart_epoch" -p 0..3 --no-pager -q | grep -c . || true)"
  if [ "$err_count" != "0" ]; then
    echo "ERROR: $err_count entri journal priority 0-3 sejak restart" >&2
    return 1
  fi
  return 0
}

# Rollback ke SHA sebelumnya sesudah verifikasi deploy gagal: reset main lokal,
# npm ci bila lockfile beda, rebuild, restart, verifikasi ulang.
# Mengisi ROLLBACK_PID / ROLLBACK_WA_TIME / ROLLBACK_NPM_CI_STATUS.
ROLLBACK_PID=""
ROLLBACK_WA_TIME=""
ROLLBACK_NPM_CI_STATUS=""
rollback_to_prev() {
  local failed_pid="$1"
  local cur_sha restart_epoch
  cur_sha="$(git rev-parse HEAD)"
  echo "=== ROLLBACK: kembali ke SHA lama $PREV_SHA ==="
  git checkout main || return 1
  git reset --hard "$PREV_SHA" || return 1
  maybe_npm_ci "$cur_sha" "$PREV_SHA" "rollback" || return 1
  ROLLBACK_NPM_CI_STATUS="$LAST_NPM_CI_STATUS"
  npm run build || return 1
  restart_epoch="$(date +%s)"
  systemctl restart "$SERVICE" || return 1
  verify_service "$failed_pid" "$restart_epoch" 0 || return 1
  ROLLBACK_PID="$VERIFY_NEW_PID"
  ROLLBACK_WA_TIME="$VERIFY_WA_TIME"
  return 0
}

# --- 1. Argumen: satu SHA commit yang diharapkan (wajib) ---
EXPECTED_SHA="${1:-}"
if [ -z "$EXPECTED_SHA" ]; then
  echo "usage: $0 <commit-sha-40-hex>" >&2
  exit 2
fi
if ! printf '%s' "$EXPECTED_SHA" | grep -Eq '^[0-9a-f]{40}$'; then
  echo "ERROR: SHA harus 40 karakter hex" >&2
  exit 2
fi

# --- 1b. Lock anti-konkuren: satu deploy pada satu waktu ---
if ! command -v flock >/dev/null 2>&1; then
  echo "ERROR: flock tidak tersedia, deploy dibatalkan" >&2
  exit 1
fi
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "ERROR: deploy lain sedang berjalan (lock $LOCK_FILE), dibatalkan" >&2
  exit 1
fi

# --- 2. Guard: hanya di branch main dan bersih kecuali ?? visual/ ---
cd "$REPO"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "main" ]; then
  echo "ERROR: bukan di branch main (saat ini: $BRANCH)" >&2
  exit 1
fi
STATUS="$(git status --porcelain)"
NON_VISUAL="$(printf '%s\n' "$STATUS" | grep -v '^?? visual/$' || true)"
if [ -n "$NON_VISUAL" ]; then
  echo "ERROR: repo tidak bersih (selain ?? visual/):" >&2
  printf '%s\n' "$NON_VISUAL" >&2
  exit 1
fi

# --- 3. Catat SHA/PID lama, pull + verifikasi HEAD == SHA yang diharapkan ---
PREV_SHA="$(git rev-parse HEAD)"
OLD_PID="$(systemctl show "$SERVICE" -p MainPID | cut -d= -f2)"
log_deploy "START prev=$PREV_SHA target=$EXPECTED_SHA pid_lama=$OLD_PID"
git pull --ff-only
HEAD_SHA="$(git rev-parse HEAD)"
if [ "$HEAD_SHA" != "$EXPECTED_SHA" ]; then
  echo "ERROR: HEAD $HEAD_SHA != SHA yang diharapkan $EXPECTED_SHA" >&2
  log_deploy "GAGAL head=$HEAD_SHA != target=$EXPECTED_SHA prev=$PREV_SHA (tanpa restart)"
  exit 1
fi
echo "HEAD terverifikasi: $HEAD_SHA (SHA lama: $PREV_SHA)"

# --- 3b. npm ci otomatis bila package-lock.json berubah ---
if ! maybe_npm_ci "$PREV_SHA" "$HEAD_SHA" "deploy"; then
  echo "ERROR: npm ci gagal, deploy dibatalkan SEBELUM restart" >&2
  if restore_prev_without_restart; then
    echo "Checkout + dependensi dipulihkan ke SHA lama $PREV_SHA; service lama tidak di-restart." >&2
    log_deploy "GAGAL npm-ci target=$HEAD_SHA prev=$PREV_SHA dipulihkan-tanpa-restart"
  else
    echo "!!! PEMULIHAN KE SHA LAMA JUGA GAGAL — node_modules/checkout mungkin tidak cocok dengan proses yang berjalan." >&2
    echo "!!! Periksa manual: cd $REPO && git status && git rev-parse HEAD (SHA lama: $PREV_SHA), lalu npm ci + npm run build sebelum restart apa pun." >&2
    log_deploy "GAGAL npm-ci target=$HEAD_SHA prev=$PREV_SHA PEMULIHAN-GAGAL"
  fi
  exit 1
fi
DEPLOY_NPM_CI_STATUS="$LAST_NPM_CI_STATUS"

# --- 4. Build + typecheck ---
npm run build
npm run typecheck

# --- 5. Tes (dengan penanganan telemetri) ---
TELEMETRY_FILE="$REPO/data/telemetry/agent-turns-$(date +%F).jsonl"
TELEMETRY_BEFORE=0
TELEMETRY_EXISTED=0
if [ -f "$TELEMETRY_FILE" ]; then
  TELEMETRY_EXISTED=1
  TELEMETRY_BEFORE="$(wc -l < "$TELEMETRY_FILE" | tr -d ' ')"
fi
restore_telemetry() {
  if [ "$TELEMETRY_EXISTED" = "1" ] && [ -f "$TELEMETRY_FILE" ]; then
    local after
    after="$(wc -l < "$TELEMETRY_FILE" | tr -d ' ')"
    if [ "$after" -gt "$TELEMETRY_BEFORE" ]; then
      head -n "$TELEMETRY_BEFORE" "$TELEMETRY_FILE" > "$TELEMETRY_FILE.tmp"
      mv "$TELEMETRY_FILE.tmp" "$TELEMETRY_FILE"
    fi
  fi
}
trap restore_telemetry EXIT
npx vitest run tests/*.test.ts
VITEST_STATUS="OK"
# node --test: toleran terhadap baseline lingkungan.
# node --test exit 1 bila ada tes gagal -- di bawah set -e itu akan membunuh
# deploy, padahal 23 gagal itu baseline lingkungan yang stabil sejak 5a0a643
# (5a0a643: 761/23, f16778b: 773/23, 2769a2a: 774/23) dan sudah diterima di
# semua deploy manual. Bila baseline berubah, skrip berhenti aman dan manusia
# yang memperbarui NODETEST_BASELINE_FAIL.
# (Gate identitas tes gagal adalah tiket lain; di sini tetap hitung jumlah.)
NODETEST_BASELINE_FAIL=23
NODETEST_LOG="$(mktemp)"
if node --test tests/*.test.js > "$NODETEST_LOG" 2>&1; then
  NODETEST_EXIT=0
else
  NODETEST_EXIT=1
fi
NODETEST_PASS="$(grep -E '^# pass ' "$NODETEST_LOG" | tail -n 1 | awk '{print $3}')"
NODETEST_FAIL="$(grep -E '^# fail ' "$NODETEST_LOG" | tail -n 1 | awk '{print $3}')"
rm -f "$NODETEST_LOG"
if [ -z "$NODETEST_PASS" ] || [ -z "$NODETEST_FAIL" ]; then
  echo "ERROR: tidak bisa mem-parse hasil node --test" >&2
  exit 1
fi
if [ "$NODETEST_PASS" = "0" ] || [ "$NODETEST_FAIL" -gt "$NODETEST_BASELINE_FAIL" ]; then
  echo "ERROR: node --test ${NODETEST_PASS} lolos / ${NODETEST_FAIL} gagal (baseline gagal: ${NODETEST_BASELINE_FAIL})" >&2
  exit 1
fi
NODETEST_STATUS="${NODETEST_PASS} lolos / ${NODETEST_FAIL} gagal"

# --- 5b. Cek ONNX !hd lokal — SEBELUM restart, supaya deploy gagal cepat
# bila model/sidecar/runtime belum siap. Menggantikan cek Colab /health
# (Colab diputus 2026-12-10). Model tidak di-commit ke repo; path default
# /opt/tools/realesrgan/, bisa dioverride lewat HD_ONNX_MODEL_PATH di .env
# (dibaca READ-ONLY, nilainya tidak pernah dicetak — sama seperti dulu).
ONNX_MODEL_PATH="$(grep '^HD_ONNX_MODEL_PATH=' "$REPO/.env" | cut -d= -f2- || true)"
ONNX_MODEL_PATH="${ONNX_MODEL_PATH:-/opt/tools/realesrgan/model_fp16.onnx}"
if [ ! -s "$ONNX_MODEL_PATH" ]; then
  echo "ERROR: model ONNX !hd tidak ditemukan / kosong" >&2
  exit 1
fi
if [ ! -f "$REPO/scripts/upscale-onnx.py" ]; then
  echo "ERROR: scripts/upscale-onnx.py tidak ditemukan di checkout" >&2
  exit 1
fi
if ! python3 -c "import onnxruntime" 2>/dev/null; then
  echo "ERROR: onnxruntime Python tidak tersedia" >&2
  exit 1
fi
echo "ONNX !hd: OK"

# --- 6. Restart + verifikasi; gagal = rollback otomatis ke SHA lama ---
RESTART_EPOCH="$(date +%s)"
systemctl restart "$SERVICE"

if verify_service "$OLD_PID" "$RESTART_EPOCH" 1; then
  NEW_PID="$VERIFY_NEW_PID"
  NRESTARTS="$VERIFY_NRESTARTS"
  WA_TIME="$VERIFY_WA_TIME"
else
  FAILED_PID="$VERIFY_NEW_PID"
  echo "ERROR: verifikasi pasca-restart gagal untuk SHA target $HEAD_SHA" >&2
  log_deploy "VERIFIKASI-GAGAL target=$HEAD_SHA prev=$PREV_SHA pid_gagal=${FAILED_PID:-tidak-ada}"
  if rollback_to_prev "$FAILED_PID"; then
    cat <<EOF
=== DEPLOY GAGAL — ROLLBACK BERHASIL ===
SHA target (TIDAK terdeploy): $HEAD_SHA
SHA lama (kembali berjalan): $PREV_SHA
PID lama: $OLD_PID
PID gagal: ${FAILED_PID:-tidak-ada}
PID rollback: $ROLLBACK_PID
npm ci deploy: $DEPLOY_NPM_CI_STATUS
npm ci rollback: $ROLLBACK_NPM_CI_STATUS
WA terhubung sesudah rollback: $ROLLBACK_WA_TIME
Produksi kembali ke SHA lama. Jangan deploy ulang SHA target sebelum penyebab kegagalan diketahui.
EOF
    log_deploy "ROLLBACK-SUKSES target=$HEAD_SHA prev=$PREV_SHA pid_rollback=$ROLLBACK_PID"
    exit 3
  fi
  cat >&2 <<EOF
!!! ROLLBACK GAGAL — PRODUKSI MUNGKIN TIDAK SEHAT !!!
SHA target: $HEAD_SHA
SHA lama: $PREV_SHA
Langkah manual sekarang:
  1. systemctl status $SERVICE
     journalctl -u $SERVICE -n 100 --no-pager
  2. cd $REPO && git checkout main && git reset --hard $PREV_SHA
  3. npm ci
  4. npm run build && systemctl restart $SERVICE
  5. Pastikan journal menunjukkan WA terhubung dan tidak ada error priority 0-3.
Jangan deploy ulang sebelum penyebab kegagalan diketahui.
EOF
  log_deploy "ROLLBACK-GAGAL target=$HEAD_SHA prev=$PREV_SHA BUTUH-MANUAL"
  exit 4
fi

# --- 7. Ringkasan akhir ---
log_deploy "SUKSES prev=$PREV_SHA head=$HEAD_SHA pid_lama=$OLD_PID pid_baru=$NEW_PID npm_ci=$DEPLOY_NPM_CI_STATUS"
cat <<EOF
=== DEPLOY SELESAI ===
HEAD: $HEAD_SHA
SHA lama: $PREV_SHA
npm ci: $DEPLOY_NPM_CI_STATUS
PID lama: $OLD_PID
PID baru: $NEW_PID
NRestarts: $NRESTARTS
vitest: $VITEST_STATUS
node --test: $NODETEST_STATUS
WA terhubung: $WA_TIME
ONNX !hd: OK
journal priority 0-3 sejak restart: 0
EOF
