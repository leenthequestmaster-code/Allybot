# Baseline Tes Node — Identitas, Bukan Jumlah

Dicatat 2026-12-12 dari main `1699f72` (Tiket A fase 1 perombakan).
Sumber kebenaran daftar: `tests/known-failures.json`.
Pembanding: `scripts/check-node-test-baseline.mjs`.

## Kenapa

Deploy script lama menoleransi baseline **jumlah** (`NODETEST_BASELINE_FAIL=23`):
regresi baru yang menukar satu kegagalan lama dengan kegagalan baru tidak
terdeteksi. Gate yang benar membandingkan **identitas** (file + nama tes).

## Dua lingkungan, hasil berbeda — itu normal

| Lingkungan | Isi | Hasil tercatat |
|---|---|---|
| Worktree bersih | checkout main + `npm run build`, tanpa `.env`, tanpa `data/`, tanpa `visual/` | sebelum perbaikan: 872 tes, 828 lolos / 20 gagal / 24 skip |
| Deploy | checkout produksi + `.env` + `data/` + `visual/` + PostgreSQL arsip | deploy PR #91: 872 tes, 850 lolos / 22 gagal / 0 skip |

Selisihnya tes bergantung lingkungan: arsip PostgreSQL, env fallback/vision,
SQLite gatekeeper, dan perpustakaan `visual/Chlona` (git-ignored). Di worktree
bersih mereka **skip** (atau, untuk potret sebelum perbaikan ini, gagal);
di deploy mereka jalan sungguhan. Karena itu baseline dicatat per lingkungan,
bukan satu angka.

Rekonsiliasi 22 gagal deploy ada di `tests/known-failures.json`
(`environments.deploy.reconciliation`), termasuk **2 kegagalan deploy yang
belum teridentifikasi** (satu sejak deploy PR #86; satu lagi sebelumnya
tertutup hitungan fallback yang basi — lihat koreksi di bawah). Jangan menebak identitasnya:
tangkap TAP penuh pada deploy berikutnya dan cocokkan.

## Klasifikasi hasil audit 2026-12-12

- **Basi (18)**: tes menguji perilaku lama yang sengaja berubah (header menu,
  frasa persona, batas input 8.000, header `[NOW_WIB]`, cooldown mention,
  harness `services.has`, lapis mute antispam). Diperbaiki di PR ini; daftar
  + bukti commit per tes di `resolvedInThisChange`.
- **Lingkungan (2 potret + 24 skip)**: butuh `visual/`, `.env`, PostgreSQL,
  atau SQLite lokal. Potret kini skip eksplisit bila `visual/` tidak ada.
  S9/S9b memakai angka member beku 163 (data live) — diganti konsistensi
  internal. `[fallback] fallback diaktifkan` wajib lolos di deploy:
  `AI_FALLBACK_ENABLED=true` sejak keputusan 2026-12-09, terverifikasi
  read-only 2026-12-12. Catatan gagal dari log deploy 2026-12-07 sudah basi
  dan dikoreksi; konsekuensinya kegagalan deploy tak teridentifikasi
  berjumlah 2, bukan 1.
- **Flaky dikenal**: semaphore A-H4, Fisherman W-H2, blackjack (vitest).
  Boleh gagal, selalu dilaporkan; gagal terus-menerus = klasifikasi ulang.
- **Rusak sungguhan (bug nyata)**: tidak ditemukan di antara 20 kegagalan
  worktree. Yang belum teridentifikasi di deploy belum bisa diklasifikasi.

Sesudah perbaikan, worktree bersih diharapkan **0 gagal** (872 tes,
846 lolos / 0 gagal / 26 skip). Kegagalan apa pun di worktree bersih sesudah
ini adalah regresi baru, kecuali flaky dikenal.

## Cara pakai pembanding

```bash
node --test tests/*.test.js > /tmp/node-test.tap 2>&1; true
node scripts/check-node-test-baseline.mjs /tmp/node-test.tap --env worktree
# di lingkungan deploy:
node scripts/check-node-test-baseline.mjs /tmp/node-test.tap --env deploy
```

Exit 0 = nol kegagalan tak dikenal untuk lingkungan itu. Exit 1 = ada
kegagalan baru (daftar identitas dicetak). Peringatan dicetak bila kegagalan
dikenal sekarang lolos (baseline basi — perbarui JSON) atau tes lingkungan
skip di deploy (sumbernya hilang).

## Integrasi deploy (tiket terpisah, belum diubah di sini)

Deploy script produksi **tidak diubah** oleh PR ini. Usulan untuk tiket
deploy: simpan TAP `node --test` (jangan dibuang), jalankan pembanding
`--env deploy` sebagai gate menggantikan toleransi jumlah, dan gagalkan
deploy hanya pada kegagalan tak dikenal. Run pertama sesudah itu sekaligus
mengidentifikasi 2 kegagalan deploy yang belum dikenal.

## Aturan memperbarui baseline

1. Perubahan perilaku/tes yang mengubah baseline wajib memperbarui
   `tests/known-failures.json` dalam PR yang sama, dengan bukti run.
2. Jangan menambah entri gagal baru untuk menutupi regresi — perbaiki
   regresinya, atau klasifikasikan dengan bukti (flaky = rerun terisolasi,
   basi = commit perubahan perilaku, lingkungan = sumber yang hilang).
3. Entri `unknown` wajib ditutup dengan bukti TAP deploy, bukan tebakan.
