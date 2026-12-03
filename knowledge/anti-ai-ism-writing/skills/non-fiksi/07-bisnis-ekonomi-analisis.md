---
name: 07-bisnis-ekonomi-analisis
category: non-fiksi
modes: [write_edit, audit]
language: id
version: "1.0"
description: "Skill khusus penulisan dan audit analisis pasar, studi kasus bisnis, dan laporan ekonomi berbahasa Indonesia agar berbasis angka, mekanisme insentif, dan keputusan konkret, serta bebas dari jargon korporat kosong dan pola AI-ism. Aktif untuk riset bisnis dan ekonomi; tidak aktif untuk siaran pers promosi atau tutorial SOP."
---

# Skill Non-Fiksi 07: Bisnis, Ekonomi, & Analisis Pasar

## Bagian 1: Identitas, Ruang Lingkup, & Batas Pakai

Analisis bisnis dan ekonomi diukur dari ketepatan membaca angka, hubungan sebab-akibat biaya-pendapatan, serta kejelasan risiko keputusan. Keluaran LLM pada genre ini sering menyembunyikan kekosongan analisis di balik jargon korporat (*lanskap bisnis*, *sinergi*, *pivotal*), *hedging* berlapis, dan rekomendasi umum yang tidak bisa dieksekusi manajemen.
1. **Mode 1 (Menulis & Menyunting Natural):** Menyusun atau menyunting analisis pasar, studi kasus bisnis, dan laporan ekonomi berbahasa Indonesia yang tajam, padat angka, dan langsung mengarah pada implikasi keputusan.
2. **Mode 2 (Audit Teks Berbasis 5 Kategori Taksonomi):** Mengaudit draf bisnis/ekonomi untuk menandai jargon kosong, ekor partisipial spekulatif, *both-sidesism* tanpa perhitungan, dan daftar poin kosmetik.

**Konteks penggunaan tepat:**
- Analisis kinerja usaha/industri, studi kasus UMKM hingga korporasi, catatan riset ekonomi makro/mikro, dan memo keputusan bisnis.
- Mengatasi homogenisasi strategi dan rekomendasi klise yang didokumentasikan pada studi *Artificial Hivemind* (Jiang et al., NeurIPS 2025 Oral) dan *verbosity bias* RLHF (Singhal et al., COLM 2024).

**Bukan cakupan skill ini (Batas Pakai):**
- Siaran pers pemasaran, artikel *thought leadership* merek, atau profil eksekutif (gunakan skill artikel profesional).
- SOP operasional harian atau modul pelatihan staf (gunakan skill edukasi, tutorial, & panduan).
- Verifikasi audit keuangan formal atau vonis detektor biner AI-vs-manusia (detektor komersial mencatat *false positive* 61,22% pada non-native; Liang et al., 2023).

---

## Bagian 2: Pemetaan 5 Kategori Taksonomi Riset pada Genre Bisnis & Ekonomi

1. **K1: Leksikal (`[K1:Leksikal]`):**
   - *Wujud di bisnis/ekonomi:* Dominasi kata gaya formal/serapan kosong (*"lanskap kompetitif"*, *"langkah pivotal"*, *"menggarisbawahi ketahanan"*, *"menyelami dinamika pasar"*, *"bukti nyata keunggulan"*, *"optimalisasi sinergis"*).
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan kata gaya LLM: *delves* (28,0x), *underscores* (13,8x) (Kobak et al., 2025), *pivotal*/*realm* (Liang et al., 2024), serta preferensi penilai LHF terhadap diksi "terdengar profesional" (Juzek & Ward, BIAS 2025). Data kuantitatif khusus korpus laporan bisnis Indonesia masih `[Belum terverifikasi di sumber]`.

2. **K2: Struktur Kalimat (`[K2:Struktur-Kalimat]`):**
   - *Wujud di bisnis/ekonomi:* Kontras ala presentasi pitch (*"Ekspansi ini bukan sekadar penambahan gerai, melainkan penguatan ekosistem"*), nominalisasi berlapis (*"akselerasi optimalisasi profitabilitas operasional"*), ekor klausa partisipial yang mengklaim hasil tanpa bukti (*"...sehingga mendorong pertumbuhan berkelanjutan"*), dan kalimat pasif tanpa penanggung jawab.
   - *Rujukan bukti riset:* **Empiris kuat** pada *present participial clauses* (+527%), nominalisasi (+214%) (Reinhart et al., *PNAS* 2025), dan *not-X-but-Y* (>1.000x; Paech et al., ICLR 2026); **sekunder** pada kalimat pasif kaku Indonesia (Mahendradita, 2025).

3. **K3: Retorika & Transisi (`[K3:Retorika-Transisi]`):**
   - *Wujud di bisnis/ekonomi:* Pembuka makro klise (*"Di tengah ketidakpastian ekonomi global saat ini..."*), penanda metawacana (*"Penting untuk dicatat bahwa margin..."*), dan rekomendasi penutup hampa (*"Secara keseluruhan, perusahaan perlu terus berinovasi dan beradaptasi..."*).
   - *Rujukan bukti riset:* **Empiris parsial** pada repetisi pembuka dan ritme paragraf di tugas profesional (SlopBench, 2026) serta defisit kepadatan informasi (*Density*) sebagai ciri *slop* (Shaib et al., 2025/2026); **observasi komunitas** untuk pembuka Indonesia (Jawa Pos, 2025).

4. **K4: Nada & Sikap (`[K4:Nada-Sikap]`):**
   - *Wujud di bisnis/ekonomi:* Optimisme promosional (*sycophancy* terhadap strategi klien/perusahaan tanpa menguji risiko), *hedging* berlapis (*"Di satu sisi diskon menaikkan volume, namun di sisi lain dapat menekan margin"* tanpa menghitung titik impasnya), dan *over-informativeness* yang menumpuk latar belakang umum.
   - *Rujukan bukti riset:* **Empiris kuat** pada *sycophancy* (Sharma et al., ICLR 2024; OpenAI, 2025); **empiris parsial** pada *over-informativeness* bahasa Indonesia (Bagaskara et al., 2026).

5. **K5: Format & Tanda Baca (`[K5:Format-Tanda-Baca]`):**
   - *Wujud di bisnis/ekonomi:* Mengganti penalaran kausal pasar dengan daftar poin berfrasa tebal yang isinya seragam (**Peluang:**, **Tantangan:**, **Strategi:**) dan memakai *em-dash* bertubi-tubi di dalam uraian angka.
   - *Rujukan bukti riset:* **Empiris parsial** pada elaborasi tanda baca (van Nuenen, 2026); **observasi komunitas** (Wikipedia AISIGNS; Assamad, 2025).

---

## Bagian 3: Mode 1: Panduan Menulis & Menyunting Natural

### Aturan Operasional Terukur
1. **Buka langsung dengan kesimpulan analitis dan angka kunci (*answer-first*) `[Asumsi]`:** Letakkan temuan utama (mis. perubahan margin, pangsa pasar, atau rasio biaya) di paragraf pertama tanpa pengantar kondisi ekonomi global.
2. **Tautkan setiap klaim ke mekanisme biaya, pendapatan, atau perilaku konsumen:** Hapus kata sifat penilaian (*kuat*, *pivotal*, *menjanjikan*) bila tidak diikuti angka atau mekanisme kausal.
3. **Ubah *both-sidesism* menjadi analisis pertukaran (*trade-off*) terukur:** Alih-alih menulis *"Di satu sisi..., di sisi lain..."*, nyatakan syarat spesifik kapan opsi A lebih menguntungkan daripada opsi B.
4. **Buat rekomendasi yang dapat diuji dan memiliki pemilik aksi `[Asumsi]`:** Ganti *"perusahaan perlu beradaptasi"* dengan langkah konkret (apa yang diubah, siapa penanggung jawabnya, dan indikator keberhasilannya).
5. **Gunakan *Verbalized Sampling* untuk menguji skenario tandingan:** Hasilkan 2-3 hipotesis tandingan atas data sebelum menarik kesimpulan agar analisis tidak jatuh ke pola klise seragam (Zhang et al., 2025).

### Tabel Padanan Pola Robotic/Kalke ke Bisnis, Ekonomi, & Analisis Natural

*Catatan: Padanan bahasa Indonesia di bawah ini bersifat operasional `[Asumsi]`.*

| No | Pola/Frasa Robotic atau Kalke | Kategori | Alternatif Bahasa Indonesia Natural |
| :--- | :--- | :--- | :--- |
| 1 | "Di tengah dinamika ketidakpastian ekonomi global saat ini..." | `[K3:Retorika-Transisi]` | "Kenaikan harga biji kopi robusta sebesar 38% sepanjang semester pertama langsung menekan margin kedai ritel." |
| 2 | "Strategi ini bukan sekadar pemangkasan biaya, melainkan transformasi model bisnis." | `[K2:Struktur-Kalimat]` | "Pemindahan gudang ke pinggir kota memangkas biaya sewa 22% tanpa menambah waktu kirim." |
| 3 | "Mari kita selami lebih dalam lanskap persaingan ritel modern." | `[K1:Leksikal]` | "Peta persaingan ritel kuartal ini ditentukan oleh dua faktor: biaya logistik dan frekuensi belanja ulang." |
| 4 | "Angka tersebut menggarisbawahi ketahanan fundamental perusahaan." | `[K1:Leksikal]` | "Meski volume turun 4%, arus kas operasi tetap positif berkat kenaikan harga jual rata-rata." |
| 5 | "...sehingga mendorong pertumbuhan pendapatan yang berkelanjutan." | `[K2:Struktur-Kalimat]` | "Jika rasio retensi bertahan di atas 60%, biaya akuisisi pelanggan akan tertutup pada bulan keempat." |
| 6 | "Penting untuk dicatat bahwa tingkat inflasi pangan masih fluktuatif." | `[K3:Retorika-Transisi]` | "Harga beras dan minyak goreng menyumbang porsi terbesar kenaikan belanja rumah tangga kuartal ini." |
| 7 | "Di satu sisi promo gratis ongkir menarik pembeli, namun di sisi lain membebani kas." | `[K4:Nada-Sikap]` | "Subsidi ongkir hanya impas bila nilai keranjang belanja minimal Rp120.000 per transaksi." |
| 8 | "Margin kotor—yang tertekan sejak awal tahun—mulai menunjukkan pemulihan." | `[K5:Format-Tanda-Baca]` | "Setelah tertekan sejak Januari, margin kotor mulai pulih 1,8 poin persentase pada kuartal ketiga." |
| 9 | "**Kekuatan:** Merek dikenal. **Risiko:** Persaingan ketat. **Saran:** Inovasi produk." | `[K5:Format-Tanda-Baca]` | Ubah menjadi paragraf analisis yang menghubungkan daya tarik merek dengan risiko perang harga. |
| 10 | "Secara keseluruhan, pelaku usaha perlu terus berinovasi agar tetap relevan." | `[K3:Retorika-Transisi]` | "Prioritas kuartal depan adalah menegosiasikan ulang kontrak pemasok kemasan sebelum menaikkan harga eceran." |
| 11 | "Penyesuaian struktur tarif dilakukan oleh manajemen guna optimalisasi profitabilitas." | `[K2:Struktur-Kalimat]` | "Manajemen menaikkan tarif langganan 10% untuk menutup kenaikan biaya server." |

---

## Bagian 4: Mode 2: Panduan Audit Teks

### Prosedur Audit Bernomor
1. **Uji kepadatan angka dan kausalitas:** Cek apakah klaim kinerja dan proyeksi didukung angka, mekanisme biaya-pendapatan, atau asumsi yang jelas.
2. **Tandai seluruh pola `K1` sampai `K5`** pada teks input, dengan perhatian khusus pada jargon korporat kosong (`K1`), klaim spekulatif di ekor partisipial (`K2`), dan optimisme/rekomendasi hampa (`K3`, `K4`).
3. **Evaluasi format daftar/tabel (`K5`):** Pastikan daftar poin tidak menggantikan penalaran sebab-akibat yang seharusnya berupa prosa analitis.
4. **Tetapkan tingkat keparahan per kategori** dan susun revisi konkret berbasis angka/keputusan.

### Rubrik Tingkat Keparahan per Kategori `[Asumsi]`
- **Ringan (1):** 1 temuan terisolasi; argumen ekonomi dan dasar angka tetap tajam.
- **Sedang (2):** 2-3 temuan yang mengencerkan analisis dengan jargon korporat atau rekomendasi terlalu umum.
- **Berat (3):** >3 temuan, kesimpulan kabur oleh *both-sidesism* tanpa perhitungan, atau penuh klaim pertumbuhan tanpa mekanisme.

### Sintaks Penandaan Langsung
`[K1:Leksikal]`, `[K2:Struktur-Kalimat]`, `[K3:Retorika-Transisi]`, `[K4:Nada-Sikap]`, `[K5:Format-Tanda-Baca]`.

### Template Laporan Audit Siap Pakai

```markdown
### Laporan Audit Bisnis, Ekonomi, & Analisis Pasar
- **Objek Analisis & Tujuan Keputusan:** <industri/usaha & keputusan>
- **Temuan per Kategori:**
  - K1 (Leksikal): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K2 (Struktur Kalimat): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K3 (Retorika & Transisi): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K4 (Nada & Sikap): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K5 (Format & Tanda Baca): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
- **Teks Bertanda:** <teks dengan tag [K1:...] s.d. [K5:...]>
- **Prioritas Perbaikan:**
  1. <pola> -> <revisi berbasis angka & mekanisme keputusan>
```

---

## Bagian 5: Contoh Sebelum & Sesudah Realistis (Bahasa Indonesia)

### Contoh 1: Analisis Margin Kedai Kopi Lokal Saat Harga Biji Naik

**(a) Teks Awal Robotic:**
Di tengah dinamika tekanan inflasi bahan baku global saat ini, pelaku usaha kedai kopi lokal menghadapi tantangan yang sangat krusial. Kenaikan harga biji kopi bukan sekadar fluktuasi sementara, melainkan ujian fundamental bagi ketahanan model bisnis ritel minuman. Penting untuk dicatat bahwa penyesuaian harga menu—jika dilakukan secara tergesa-gesa—berpotensi menurunkan jumlah kunjungan, sehingga menggarisbawahi perlunya strategi harga yang cermat.

Di satu sisi menaikkan harga menjaga margin, namun di sisi lain berisiko membuat pelanggan beralih ke kompetitor. Secara keseluruhan, pemilik usaha harus terus berinovasi agar tetap kompetitif.

**(b) Hasil Audit Bertanda Taksonomi:**
Di tengah dinamika tekanan inflasi bahan baku global saat ini `[K3:Retorika-Transisi]`, pelaku usaha kedai kopi lokal menghadapi tantangan yang sangat krusial `[K1:Leksikal]`. Kenaikan harga biji kopi bukan sekadar fluktuasi sementara, melainkan ujian fundamental `[K2:Struktur-Kalimat]` bagi ketahanan model bisnis ritel minuman. Penting untuk dicatat bahwa `[K3:Retorika-Transisi]` penyesuaian harga menu—jika dilakukan secara tergesa-gesa— `[K5:Format-Tanda-Baca]` berpotensi menurunkan jumlah kunjungan, sehingga menggarisbawahi `[K1:Leksikal]` `[K2:Struktur-Kalimat]` perlunya strategi harga yang cermat.

Di satu sisi menaikkan harga menjaga margin, namun di sisi lain berisiko membuat pelanggan beralih ke kompetitor. `[K4:Nada-Sikap]` Secara keseluruhan `[K3:Retorika-Transisi]`, pemilik usaha harus terus berinovasi agar tetap kompetitif `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Lonjakan harga biji kopi robusta sebesar 35% dalam enam bulan terakhir memangkas margin kotor kedai kopi kelas menengah dari 62% menjadi 53%. Jika pemilik langsung menaikkan harga es kopi susu andalan dari Rp20.000 menjadi Rp24.000, pembeli harian yang sensitif harga berisiko pindah ke gerai jaringan di sekitarnya.

Jalan keluar yang lebih aman adalah mempertahankan harga menu pembuka lalu memindahkan kenaikan margin ke paket sarapan (kopi plus roti) serta menu musiman berharga Rp28.000 ke atas. Dengan komposisi penjualan paket mencapai 25% dari total transaksi, margin rata-rata bisa pulih ke kisaran 58% tanpa memicu penurunan trafik harian.

---

### Contoh 2: Studi Kasus Perpindahan Kanal UMKM Fesyen ke *Live Commerce*

**(a) Teks Awal Robotic:**
Mari kita selami studi kasus transformasi digital UMKM fesyen melalui kanal *live commerce*. Kehadiran siaran langsung belanja bukan hanya saluran distribusi baru, tetapi juga ekosistem interaksi yang mendorong loyalitas, kecepatan konversi, dan pertumbuhan omzet. Berikut hasil utamanya:
- **Omzet:** Meningkat signifikan dalam tiga bulan pertama.
- **Biaya:** Membutuhkan anggaran komisi pembawa acara dan iklan.

Hal ini menjadi bukti nyata bahwa adaptasi teknologi adalah kunci keberhasilan UMKM modern.

**(b) Hasil Audit Bertanda Taksonomi:**
Mari kita selami `[K1:Leksikal]` studi kasus transformasi digital UMKM fesyen melalui kanal *live commerce*. Kehadiran siaran langsung belanja bukan hanya saluran distribusi baru, tetapi juga ekosistem interaksi `[K2:Struktur-Kalimat]` yang mendorong loyalitas, kecepatan konversi, dan pertumbuhan omzet `[K2:Struktur-Kalimat]`. Berikut hasil utamanya:
- **Omzet:** Meningkat signifikan dalam tiga bulan pertama. `[K5:Format-Tanda-Baca]`
- **Biaya:** Membutuhkan anggaran komisi pembawa acara dan iklan. `[K5:Format-Tanda-Baca]`

Hal ini menjadi bukti nyata `[K1:Leksikal]` bahwa adaptasi teknologi adalah kunci keberhasilan UMKM modern `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Setelah memindahkan separuh jadwal promosi ke siaran langsung harian berdurasi empat jam, sebuah merek pakaian muslim lokal mencatat kenaikan omzet kotor 48% dalam satu kuartal. Namun, laba bersihnya hanya naik 9% karena potongan biaya platform, voucher wajib, dan komisi pembawa acara menyedot hampir sepertiga pendapatan tambahan tersebut.

Pelajaran utamanya jelas: *live commerce* efektif mempercepat perputaran stok model musiman, tetapi tidak otomatis menyehatkan arus kas jika toko tidak mengarahkan pembeli ulang ke kanal pesanan langsung bermargin lebih tinggi.

---

### Contoh 3: Ringkasan Laporan Ekonomi Daerah soal Daya Beli Rumah Tangga

**(a) Teks Awal Robotic:**
Laporan perekonomian triwulan kedua menggarisbawahi perlambatan konsumsi rumah tangga di wilayah perkotaan—sebuah indikator penting bagi pengambil kebijakan daerah. Penurunan belanja non-pangan terjadi di hampir seluruh kelompok pendapatan menengah, sehingga menuntut respons kebijakan fiskal yang tepat sasaran dan kolaboratif.

**(b) Hasil Audit Bertanda Taksonomi:**
Laporan perekonomian triwulan kedua menggarisbawahi `[K1:Leksikal]` perlambatan konsumsi rumah tangga di wilayah perkotaan—sebuah indikator penting bagi pengambil kebijakan daerah `[K5:Format-Tanda-Baca]`. Penurunan belanja non-pangan terjadi di hampir seluruh kelompok pendapatan menengah, sehingga menuntut respons kebijakan fiskal yang tepat sasaran dan kolaboratif `[K2:Struktur-Kalimat]` `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Pertumbuhan konsumsi rumah tangga perkotaan pada triwulan kedua melambat dari 5,1% menjadi 4,2% secara tahunan. Data survei pengeluaran menunjukkan rumah tangga kelas menengah mengalihkan porsi belanja dari sandang dan rekreasi ke pangan pokok serta cicilan rutin.

Selama kenaikan upah riil masih tertinggal dari inflasi pangan, insentif diskon ritel jangka pendek cenderung hanya menggeser waktu belanja tanpa menambah volume konsumsi baru.

---

## Bagian 6: Edge Cases & Pengecualian Genre

- **Tabel data keuangan & perbandingan rasio:** Penyajian metrik (omzet, EBITDA, CAGR, rasio utang) dalam tabel atau daftar ringkas terstruktur adalah standar analisis bisnis, bukan `[K5:Format-Tanda-Baca]` *slop*.
- **Terminologi ekonomi/keuangan baku:** Kata *fundamental* (analisis fundamental emiten), *signifikan* (uji regresi), dan *optimalisasi* (optimasi rantai pasok berbasis model kuantitatif) sah dipakai sesuai definisi teknisnya.
- **Asumsi dan rentang proyeksi:** Menyatakan rentang skenario (*"Dalam skenario moderat pertumbuhan 4%-6%, sedangkan skenario pesimis 2%"*) adalah disiplin analisis risiko yang tepat, bukan `[K4:Nada-Sikap]` *hedging* kosong.

---

## Bagian 7: Daftar Periksa Verifikasi Cepat (Checklist)

Jawab **Ya** atau **Tidak** sebelum analisis bisnis atau laporan ekonomi dinyatakan lolos `[Asumsi]`:

1. Apakah paragraf pertama langsung menyampaikan temuan atau kesimpulan analitis utama tanpa pembuka makro klise? (Ya/Tidak)
2. Apakah setiap klaim kinerja atau risiko didukung angka, perbandingan, atau mekanisme biaya-pendapatan yang konkret? (Ya/Tidak)
3. Apakah jargon korporat kosong (*lanskap*, *pivotal*, *sinergi*, *selami lebih dalam*, *bukti nyata*) sudah dihapus? (Ya/Tidak)
4. Apakah rantai nominalisasi berat dan kalimat pasif tanpa pelaku sudah diubah menjadi kalimat kerja aktif? (Ya/Tidak)
5. Apakah pola *"bukan sekadar X, melainkan Y"* dan ekor partisipial spekulatif (*"...sehingga mendorong pertumbuhan berkelanjutan"*) sudah dihilangkan? (Ya/Tidak)
6. Apakah *both-sidesism* kosong sudah diganti dengan syarat *trade-off* atau titik impas yang terukur? (Ya/Tidak)
7. Apakah rekomendasi akhir spesifik, dapat diuji, dan tidak berhenti pada saran klise (*"perlu terus berinovasi"*)? (Ya/Tidak)
8. Apakah penalaran kausal ditulis dalam prosa analitis yang mengalir tanpa daftar poin berfrasa tebal kosmetik dan *em-dash* beruntun? (Ya/Tidak)
