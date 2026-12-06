# Werewolf Match Award Artworks

Folder ini menampung ilustrasi kustom untuk 19 kartu penghargaan pasca-pertandingan Werewolf V2 (`1024x576` PNG card renderer).

Jika file ilustrasi untuk suatu `<award_id>` **belum tersedia**, `werewolf-award-renderer.ts` secara otomatis akan merender **blank gothic framed artwork placeholder template** sehingga permainan dan Award Ceremony tetap berjalan mulus tanpa error.

## Format & Resolusi yang Disarankan

- **Format didukung:** `.jpg`, `.jpeg`, `.png`, `.webp` (prioritas pencarian: `.jpg` -> `.jpeg` -> `.png` -> `.webp`).
- **Dimensi rekomendasi:**
  - `512x512` (rasio 1:1 — ideal untuk panel artwork bingkai kiri) **atau**
  - `1024x576` (rasio 16:9 — otomatis di-crop cover-fit dengan efek vignette gelap).
- **Lokasi runtime:** Letakkan file di `assets/werewolf/awards/` lalu jalankan `npm run build` (yang menyalin `assets/` ke `dist/assets/` via `scripts/postbuild.mjs`), atau letakkan langsung di `dist/assets/werewolf/awards/`.

## Daftar 19 File Artwork Award

| # | Award ID | Nama File Rekomendasi | Tier | Judul Award |
|---|---|---|---|---|
| 1 | `lone-wolf` | `lone-wolf.jpg` | Gold | Lone Wolf |
| 2 | `apex-predator` | `apex-predator.jpg` | Mythic | Apex Predator |
| 3 | `sleeper-agent` | `sleeper-agent.jpg` | Gold | Sleeper Agent |
| 4 | `clean-paws` | `clean-paws.jpg` | Silver | Clean Paws |
| 5 | `double-tap` | `double-tap.jpg` | Mythic | Double Tap |
| 6 | `deadeye` | `deadeye.jpg` | Gold | Deadeye |
| 7 | `friendly-fire` | `friendly-fire.jpg` | Silver | Friendly Fire |
| 8 | `miracle-shield` | `miracle-shield.jpg` | Gold | Miracle Shield |
| 9 | `all-seeing-eye` | `all-seeing-eye.jpg` | Gold | All-Seeing Eye |
| 10 | `iron-gavel` | `iron-gavel.jpg` | Silver | Iron Gavel |
| 11 | `bloodhound` | `bloodhound.jpg` | Silver | Bloodhound |
| 12 | `master-of-chaos` | `master-of-chaos.jpg` | Mythic | Master of Chaos |
| 13 | `puppet-master` | `puppet-master.jpg` | Mythic | Puppet Master |
| 14 | `plot-twist` | `plot-twist.jpg` | Mythic | Plot Twist |
| 15 | `midnight-butcher` | `midnight-butcher.jpg` | Mythic | Midnight Butcher |
| 16 | `master-detective` | `master-detective.jpg` | Silver | Master Detective |
| 17 | `last-stand` | `last-stand.jpg` | Silver | Last Stand |
| 18 | `unbreakable` | `unbreakable.jpg` | Bronze | Unbreakable |
| 19 | `first-blood` | `first-blood.jpg` | Bronze | First Blood |
