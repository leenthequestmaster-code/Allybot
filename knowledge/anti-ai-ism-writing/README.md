# anti-ai-ism-writing: Paket Skill Penulisan Natural & Audit Pola AI-ism (Bahasa Indonesia)

Paket ini berisi 1 rujukan taksonomi tunggal (`INDEX-TAKSONOMI.md`), 12 file skill mandiri lintas genre berbahasa Indonesia, dan panduan penggunaan ini. Seluruh definisi kategori, bukti empiris, mekanisme penyebab, dan celah riset bahasa Indonesia merujuk secara ketat pada dokumen riset utama (*Perilaku AI dalam Teks: AI-ism, Pola Robotic LLM, dan Strategi Mitigasinya*).

---

## 1. Struktur Folder Paket (14 File)

```text
anti-ai-ism-writing/
├── INDEX-TAKSONOMI.md
├── README.md
└── skills/
    ├── 01-universal.md
    ├── 02-percakapan-natural.md
    ├── 03-narasi.md
    ├── 04-tulisan-kreatif.md
    ├── 05-artikel-profesional.md
    └── non-fiksi/
        ├── 01-sejarah-historis.md
        ├── 02-sains-populer-teknologi.md
        ├── 03-esai-opini-kritik.md
        ├── 04-biografi-memoar.md
        ├── 05-jurnalisme-reportase.md
        ├── 06-edukasi-tutorial-panduan.md
        └── 07-bisnis-ekonomi-analisis.md
```

---

## 2. Cara Pakai: Mode 1 dan Mode 2

Setiap file skill (File 02 sampai File 13) berdiri sendiri secara penuh dan dapat langsung ditempelkan ke *system prompt*, *project instructions*, atau konteks kerja AI Anda.

### Mode 1: Menulis & Menyunting Natural (`write_edit`)
1. Pilih satu file skill yang paling cocok dengan genre tulisan Anda dari matriks di Bagian 3.
2. Muat seluruh isi file skill tersebut ke instruksi AI, lalu nyatakan secara eksplisit: *"Gunakan Mode 1 untuk menulis/menyunting teks berikut."*
3. Sertakan 1-2 contoh tulisan asli Anda (jika ada) agar prinsip *style exemplars* (Reif et al., 2022) menjaga suara penulis tetap konsisten.
4. Setelah draf selesai, jalankan **Bagian 7 (Daftar Periksa Verifikasi Cepat)** sebelum publikasi.

### Mode 2: Audit Teks Berbasis 5 Kategori Taksonomi (`audit`)
1. Muat file skill sesuai genre teks yang ingin diperiksa.
2. Instruksikan AI: *"Gunakan Mode 2 untuk mengaudit teks berikut tanpa mengubah isi faktualnya."*
3. AI akan menandai fragmen bermasalah langsung pada teks menggunakan 5 kode baku dari `INDEX-TAKSONOMI.md`:
   - `[K1:Leksikal]`
   - `[K2:Struktur-Kalimat]`
   - `[K3:Retorika-Transisi]`
   - `[K4:Nada-Sikap]`
   - `[K5:Format-Tanda-Baca]`
4. Gunakan hasil audit hanya untuk **perbaikan kualitas gaya dan keterbacaan**, bukan sebagai vonis forensik "buatan AI atau manusia". Riset menunjukkan detektor biner otomatis memiliki bias *false positive* rata-rata **61,22%** pada esai penulis non-native (**97,8%** ditandai setidaknya satu detektor; Liang et al., 2023), akurasinya runtuh dari **70,3% ke 4,6%** saat diparafrase (Krishna et al., NeurIPS 2023), dan di Indonesia pengujian ZeroGPT oleh Falaq (2026) hanya mencapai akurasi keseluruhan **37,5%**.

---

## 3. Matriks Pemilihan Skill

| File Skill | Kategori | Kapan Memakai Skill Ini | Kapan TIDAK Memakai Skill Ini |
| :--- | :--- | :--- | :--- |
| `skills/01-universal.md` | `universal` | Draf campuran, catatan kerja umum, atau genre belum spesifik. | Dokumen yang butuh aturan ketat genre tunggal (fiksi, jurnalisme, SOP). |
| `skills/02-percakapan-natural.md` | `percakapan` | Balasan chat, diskusi tim, dialog asisten natural, layanan pelanggan ringkas. | Dokumen formal, esai, atau dialog fiksi novel/cerpen. |
| `skills/non-fiksi/01-sejarah-historis.md` | `non-fiksi` | Artikel sejarah populer, kronik lembaga/kota, historiografi berbasis arsip. | Biografi personal tokoh atau fiksi sejarah rekaan. |
| `skills/non-fiksi/02-sains-populer-teknologi.md` | `non-fiksi` | Sains populer, *explainer* cara kerja teknologi, ulasan perangkat keras/lunak. | Tutorial langkah-demi-langkah SOP atau laporan valuasi bisnis. |
| `skills/non-fiksi/03-esai-opini-kritik.md` | `non-fiksi` | Esai argumentatif, kolom opini media, kritik film/buku/musik/budaya. | Berita lempang (*straight news*) atau panduan teknis. |
| `skills/non-fiksi/04-biografi-memoar.md` | `non-fiksi` | Memoar pribadi, profil tokoh lokal/profesional, bab biografi populer. | Sejarah makro atau cerita fiksi dengan tokoh imajiner. |
| `skills/non-fiksi/05-jurnalisme-reportase.md` | `non-fiksi` | Berita mendalam, *feature* lapangan, reportase peristiwa berbasis liputan. | Kolom opini subjektif atau siaran pers promosi korporat. |
| `skills/non-fiksi/06-edukasi-tutorial-panduan.md` | `non-fiksi` | Modul ajar, tutorial perangkat/prosedur, panduan praktis, SOP kerja. | Artikel sains konseptual tanpa prosedur atau esai opini. |
| `skills/non-fiksi/07-bisnis-ekonomi-analisis.md` | `non-fiksi` | Analisis pasar, studi kasus usaha/UMKM, laporan ekonomi berbasis angka. | Siaran pers promosi merek atau tutorial operasional staf. |
| `skills/03-narasi.md` | `narasi` | Bab novel, cerpen berplot, adegan konflik, sudut pandang (*POV*), dialog tokoh. | Prosa liris/worldbuilding non-adegan atau memoar non-fiksi. |
| `skills/04-tulisan-kreatif.md` | `kreatif` | Prosa liris, cerpen eksperimental, kitab *worldbuilding/lore*, monolog panggung. | Fiksi berplot standar atau artikel non-fiksi. |
| `skills/05-artikel-profesional.md` | `profesional` | *Thought leadership*, *whitepaper*, artikel industri, siaran pers, laporan eksekutif. | Riset ekonomi independen atau percakapan kasual. |

---

## 4. Catatan Epistemik & Batasan Bahasa Indonesia

- Seluruh klaim kuantitatif di dalam paket ini bersumber langsung dari literatur primer dan sekunder yang terdokumentasi di `INDEX-TAKSONOMI.md`.
- Karena riset korpus kuantitatif khusus *AI-ism* dan *translationese* bahasa Indonesia masih sangat terbatas hingga akhir 2026 (`[Belum terverifikasi di sumber]`), seluruh aturan ambang batas praktis, skala rubrik keparahan (Ringan/Sedang/Berat), padanan frasa Indonesia spesifik genre, dan butir daftar periksa ditandai secara transparan dengan label `[Asumsi]`.
