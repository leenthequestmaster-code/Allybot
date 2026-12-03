---
name: 06-edukasi-tutorial-panduan
category: non-fiksi
modes: [write_edit, audit]
language: id
version: "1.0"
description: "Skill khusus penulisan dan audit modul ajar, tutorial teknis/praktis, dan SOP berbahasa Indonesia agar langsung dapat dieksekusi, ringkas, dan bebas dari basa-basi motivatif maupun pola AI-ism. Aktif untuk bahan belajar dan prosedur langkah-demi-langkah; tidak aktif untuk artikel sains populer konseptual atau opini."
---

# Skill Non-Fiksi 06: Edukasi, Tutorial, & Panduan Praktis/SOP

## Bagian 1: Identitas, Ruang Lingkup, & Batas Pakai

Modul ajar, tutorial, dan SOP gagal menjalankan fungsinya ketika pembaca harus melewati dua paragraf basa-basi sebelum menemukan langkah pertama. *Verbosity bias* dari RLHF (Singhal et al., COLM 2024) dan kecenderungan *over-informativeness* dalam bahasa Indonesia (Bagaskara et al., 2026) membuat panduan buatan LLM sering bertele-tele, memuji berlebihan di setiap langkah, dan menyembunyikan instruksi inti di balik kalimat pasif.
1. **Mode 1 (Menulis & Menyunting Natural):** Menyusun atau merapikan modul ajar, tutorial praktis, dan SOP berbahasa Indonesia dengan instruksi langsung, syarat awal jelas, dan urutan tindakan yang bisa langsung diikuti.
2. **Mode 2 (Audit Teks Berbasis 5 Kategori Taksonomi):** Mengaudit bahan ajar/tutorial untuk menandai pengantar sapu jagat, pujian palsu, nominalisasi perintah, dan format daftar yang tidak fungsional.

**Konteks penggunaan tepat:**
- Modul pelatihan/pembelajaran sekolah atau kampus, tutorial perangkat lunak/alat, panduan layanan publik, dan SOP kerja tim.
- Menyederhanakan panduan panjang agar padat informasi tanpa kehilangan langkah kritis atau peringatan keselamatan.

**Bukan cakupan skill ini (Batas Pakai):**
- Artikel sains populer atau ulasan teknologi yang membahas konsep tanpa prosedur operasional (gunakan skill sains populer & teknologi).
- Laporan analisis bisnis atau siaran pers (gunakan skill bisnis/profesional).
- Vonis detektor biner AI-vs-manusia (detektor otomatis memiliki bias *false positive* 61,22% pada non-native; Liang et al., 2023).

---

## Bagian 2: Pemetaan 5 Kategori Taksonomi Riset pada Genre Edukasi & Tutorial

1. **K1: Leksikal (`[K1:Leksikal]`):**
   - *Wujud di edukasi/tutorial:* Kata kerja kabur atau sok-formal pengganti perintah konkret (*"mengoptimalkan pengaturan"*, *"menyelami langkah-langkah"*, *"memastikan keselarasan konfigurasi"*, *"langkah krusial/pivotal"*).
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan kata gaya formal LLM: *delves* (28,0x), *underscores* (13,8x) (Kobak et al., 2025), *pivotal* (Liang et al., 2024), serta preferensi penilai LHF terhadap kosakata "terdengar rapi" (Juzek & Ward, BIAS 2025). Data kuantitatif korpus modul ajar Indonesia masih `[Belum terverifikasi di sumber]`.

2. **K2: Struktur Kalimat (`[K2:Struktur-Kalimat]`):**
   - *Wujud di edukasi/tutorial:* Perintah ditulis dalam kalimat pasif atau nominalisasi (*"Penekanan tombol simpan dilakukan oleh pengguna..."*), ekor klausa partisipial yang mengulang tujuan langkah (*"...sehingga memastikan data tersimpan dengan aman"*), dan pola *"Tutorial ini bukan sekadar panduan biasa, melainkan kunci penguasaan..."*.
   - *Rujukan bukti riset:* **Empiris kuat** pada *present participial clauses* (+527%), nominalisasi (+214%) (Reinhart et al., *PNAS* 2025), dan *not-X-but-Y* (>1.000x; Paech et al., ICLR 2026); **sekunder** pada dominasi kalimat pasif Indonesia (Mahendradita, 2025).

3. **K3: Retorika & Transisi (`[K3:Retorika-Transisi]`):**
   - *Wujud di edukasi/tutorial:* Pengantar sapu jagat (*"Di era digital saat ini, mencadangkan data sangat penting..."*), pengulangan frasa *"Penting untuk dicatat bahwa..."* di setiap catatan kecil, dan penutup motivatif klise (*"Selamat! Dengan mengikuti langkah di atas, Anda kini siap..."*).
   - *Rujukan bukti riset:* **Empiris parsial** pada repetisi pembuka/ritme paragraf (SlopBench, 2026) dan *verbosity bias* RLHF (Singhal et al., COLM 2024); **observasi komunitas** untuk kalke pembuka Indonesia (Jawa Pos, 2025).

4. **K4: Nada & Sikap (`[K4:Nada-Sikap]`):**
   - *Wujud di edukasi/tutorial:* Antusiasme artifisial dan pujian *sycophantic* (*"Luar biasa! Langkah Anda sudah sangat tepat!"*), nada menggurui, serta *over-informativeness* (menjelaskan sejarah alat sebelum memberi tahu tombol mana yang harus diklik).
   - *Rujukan bukti riset:* **Empiris kuat** pada *sycophancy* (Sharma et al., ICLR 2024; OpenAI, 2025); **empiris parsial** pada *over-informativeness* dalam bahasa Indonesia (Bagaskara et al., 2026).

5. **K5: Format & Tanda Baca (`[K5:Format-Tanda-Baca]`):**
   - *Wujud di edukasi/tutorial:* Daftar poin berfrasa tebal yang dipakai untuk kalimat pengisi (bukan langkah berurutan), *em-dash* bertubi-tubi di dalam instruksi teknis, dan subjudul berlebihan untuk satu kalimat pendek.
   - *Rujukan bukti riset:* **Empiris parsial** pada elaborasi tanda baca (van Nuenen, 2026); **observasi komunitas** (Wikipedia AISIGNS; Assamad, 2025).

---

## Bagian 3: Mode 1: Panduan Menulis & Menyunting Natural

### Aturan Operasional Terukur
1. **Mulai dari hasil akhir dan prasyarat, bukan pengantar makro `[Asumsi]`:** Tulis 1-2 kalimat tentang apa yang dicapai panduan ini dan alat/syarat yang dibutuhkan, lalu langsung masuk ke Langkah 1.
2. **Gunakan kalimat perintah aktif (imperatif) dengan satu aksi per langkah `[Asumsi]`:** Tulis *"Buka menu Pengaturan, lalu pilih Cadangan"* daripada *"Pembukaan menu Pengaturan dapat dilakukan untuk memulai proses pencadangan"*.
3. **Sebutkan kondisi gagal dan cara cek keberhasilan:** Di akhir langkah penting, beri indikator konkret (mis. *"Lampu indikator berubah hijau"* atau *"Muncul pesan 'Berhasil disimpan'"*), bukan pujian kosong (*"Hebat!"*).
4. **Hapus frasa *"Penting untuk dicatat"* dan ganti dengan label peringatan konkret:** Jika benar-benar berisiko merusak data/alat, tulis langsung *"Perhatian: proses ini menghapus seluruh file di partisi D"*.
5. **Terapkan *style exemplars* positif saat melatih/menyunting SOP:** Sediakan 1 contoh langkah yang ringkas agar gaya seluruh dokumen konsisten (Reif et al., 2022).

### Tabel Padanan Pola Robotic/Kalke ke Edukasi & Tutorial Natural

*Catatan: Padanan bahasa Indonesia di bawah ini bersifat operasional `[Asumsi]`.*

| No | Pola/Frasa Robotic atau Kalke | Kategori | Alternatif Bahasa Indonesia Natural |
| :--- | :--- | :--- | :--- |
| 1 | "Di era digital saat ini, keamanan cadangan data merupakan hal yang sangat krusial." | `[K3:Retorika-Transisi]` | "Panduan ini menjelaskan cara menyalin foto dan dokumen dari ponsel ke laptop dalam 10 menit." |
| 2 | "Langkah ini bukan sekadar formalitas, melainkan fondasi keberhasilan konfigurasi." | `[K2:Struktur-Kalimat]` | "Jika langkah ini dilewati, aplikasi tidak bisa membaca berkas konfigurasi." |
| 3 | "Mari kita selami langkah-langkah strategis berikut secara komprehensif:" | `[K1:Leksikal]` | "Ikuti empat langkah berikut:" |
| 4 | "Pemilihan opsi Ekspor dapat dilakukan oleh pengguna pada pojok kanan atas." | `[K2:Struktur-Kalimat]` | "Klik **Ekspor** di pojok kanan atas." |
| 5 | "...sehingga memastikan berkas tersimpan secara optimal dan aman." | `[K2:Struktur-Kalimat]` | "Tunggu sampai muncul notifikasi 'Berkas tersimpan'." |
| 6 | "Penting untuk dicatat bahwa kabel USB harus mendukung transfer data." | `[K3:Retorika-Transisi]` | "Prasyarat: gunakan kabel USB yang mendukung transfer data (bukan kabel khusus pengisi daya)." |
| 7 | "Luar biasa! Anda baru saja berhasil menyelesaikan tahap pertama dengan gemilang!" | `[K4:Nada-Sikap]` | Hapus pujian; lanjutkan langsung ke langkah berikutnya atau tampilkan indikator cek. |
| 8 | "Pengaturan ini—yang sangat berpengaruh pada performa—sebaiknya disesuaikan." | `[K5:Format-Tanda-Baca]` | "Ubah batas memori ke 4 GB agar proses tidak berhenti di tengah jalan." |
| 9 | "Materi ini menggarisbawahi pentingnya pemahaman konsep inflasi bagi siswa." | `[K1:Leksikal]` | "Setelah membaca bagian ini, siswa mampu menghitung perubahan daya beli uang menggunakan contoh harga beras." |
| 10 | "Selamat! Kini Anda siap menghadapi tantangan dunia kerja dengan percaya diri!" | `[K3:Retorika-Transisi]` | Tutup dengan daftar periksa verifikasi hasil atau latihan soal singkat. |
| 11 | "**Persiapan:** Siapkan dokumen. **Eksekusi:** Isi formulir. **Evaluasi:** Cek ulang." | `[K5:Format-Tanda-Baca]` | Gunakan langkah bernomor (1, 2, 3) yang langsung menyebut nama dokumen dan kolom formulir. |

---

## Bagian 4: Mode 2: Panduan Audit Teks

### Prosedur Audit Bernomor
1. **Uji keterlaksanaan (*executability*) langkah:** Cek apakah pembaca bisa langsung mengikuti Langkah 1 tanpa menebak tombol, alat, atau syarat awal.
2. **Tandai seluruh pola `K1` sampai `K5`** pada teks input, dengan fokus utama pada pengantar bertele-tele (`K3`), perintah pasif/nominalisasi (`K2`), dan pujian motivatif palsu (`K4`).
3. **Pisahkan format daftar fungsional vs. daftar klise (`K5`):** Jangan menandai daftar bernomor prosedural sebagai kesalahan; tandai hanya daftar berfrasa tebal yang berisi kalimat pengisi.
4. **Tetapkan tingkat keparahan per kategori** dan berikan revisi perintah yang ringkas dan dapat diverifikasi.

### Rubrik Tingkat Keparahan per Kategori `[Asumsi]`
- **Ringan (1):** 1 pola klise terisolasi; instruksi tetap langsung dapat diikuti.
- **Sedang (2):** 2-3 pola yang membuat panduan terasa bertele-tele atau memperlambat pembaca menemukan langkah inti.
- **Berat (3):** >3 pola, perintah kabur di balik kalimat pasif/jargon, atau dipenuhi pujian motivatif dan pengantar panjang sebelum Langkah 1.

### Sintaks Penandaan Langsung
`[K1:Leksikal]`, `[K2:Struktur-Kalimat]`, `[K3:Retorika-Transisi]`, `[K4:Nada-Sikap]`, `[K5:Format-Tanda-Baca]`.

### Template Laporan Audit Siap Pakai

```markdown
### Laporan Audit Edukasi, Tutorial, & Panduan/SOP
- **Jenis Dokumen & Target Pengguna:** <modul ajar / tutorial / SOP> | <audiens>
- **Temuan per Kategori:**
  - K1 (Leksikal): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K2 (Struktur Kalimat): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K3 (Retorika & Transisi): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K4 (Nada & Sikap): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K5 (Format & Tanda Baca): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
- **Teks Bertanda:** <teks dengan tag [K1:...] s.d. [K5:...]>
- **Prioritas Perbaikan:**
  1. <pola> -> <revisi imperatif konkret>
```

---

## Bagian 5: Contoh Sebelum & Sesudah Realistis (Bahasa Indonesia)

### Contoh 1: Tutorial Mencadangkan Foto Ponsel Android ke Laptop

**(a) Teks Awal Robotic:**
Di era digital yang serba terhubung saat ini, menjaga keamanan kenangan berharga di ponsel Anda adalah hal yang sangat krusial. Mencadangkan foto bukan sekadar rutinitas teknis, melainkan bentuk perlindungan terhadap data personal Anda. Mari kita selami langkah-langkah komprehensif berikut:
- **Koneksi:** Penyambungan ponsel ke laptop dilakukan menggunakan kabel USB.
- **Pemilihan Mode:** Penting untuk dicatat bahwa mode Transfer Berkas harus dipilih oleh pengguna, sehingga memastikan folder penyimpanan terbaca secara optimal.

Selamat! Anda telah berhasil melindungi data berharga Anda dengan cara yang mudah dan efisien!

**(b) Hasil Audit Bertanda Taksonomi:**
Di era digital yang serba terhubung saat ini `[K3:Retorika-Transisi]`, menjaga keamanan kenangan berharga di ponsel Anda adalah hal yang sangat krusial `[K1:Leksikal]`. Mencadangkan foto bukan sekadar rutinitas teknis, melainkan bentuk perlindungan terhadap data personal Anda `[K2:Struktur-Kalimat]`. Mari kita selami `[K1:Leksikal]` langkah-langkah komprehensif `[K1:Leksikal]` berikut:
- **Koneksi:** Penyambungan ponsel ke laptop dilakukan menggunakan kabel USB. `[K5:Format-Tanda-Baca]` `[K2:Struktur-Kalimat]`
- **Pemilihan Mode:** Penting untuk dicatat bahwa `[K3:Retorika-Transisi]` mode Transfer Berkas harus dipilih oleh pengguna `[K2:Struktur-Kalimat]`, sehingga memastikan folder penyimpanan terbaca secara optimal `[K2:Struktur-Kalimat]` `[K1:Leksikal]`. `[K5:Format-Tanda-Baca]`

Selamat! Anda telah berhasil melindungi data berharga Anda dengan cara yang mudah dan efisien! `[K4:Nada-Sikap]` `[K3:Retorika-Transisi]`

**(c) Teks Hasil Suntingan Natural:**
Panduan ini menjelaskan cara menyalin foto dari ponsel Android ke laptop Windows tanpa aplikasi tambahan. Siapkan kabel USB yang mendukung transfer data dan pastikan ruang kosong laptop cukup.

1. Sambungkan ponsel ke laptop dengan kabel USB, lalu buka kunci layar ponsel.
2. Tarik panel notifikasi di ponsel, ketuk notifikasi USB, lalu pilih **Transfer Berkas (MTP)**.
3. Di laptop, buka File Explorer, klik nama ponsel Anda, lalu masuk ke folder **Internal Storage > DCIM > Camera**.
4. Pilih foto yang ingin dicadangkan, salin ke folder tujuan di laptop, lalu pastikan jumlah file di folder tujuan sama sebelum mencabut kabel.

---

### Contoh 2: Modul Ajar Singkat Konsep Inflasi untuk Siswa SMA

**(a) Teks Awal Robotic:**
Memahami inflasi merupakan fondasi pivotal dalam literasi ekonomi siswa. Inflasi bukan hanya sekadar kenaikan harga barang, tetapi juga fenomena kompleks yang menggarisbawahi penurunan daya beli uang dari waktu ke waktu—suatu konsep yang sangat menarik untuk dipelajari. Secara keseluruhan, dengan memahami mekanisme ini, siswa diharapkan dapat mengambil keputusan finansial yang bijak di masa depan.

**(b) Hasil Audit Bertanda Taksonomi:**
Memahami inflasi merupakan fondasi pivotal `[K1:Leksikal]` dalam literasi ekonomi siswa. Inflasi bukan hanya sekadar kenaikan harga barang, tetapi juga fenomena kompleks `[K2:Struktur-Kalimat]` yang menggarisbawahi `[K1:Leksikal]` penurunan daya beli uang dari waktu ke waktu—suatu konsep yang sangat menarik untuk dipelajari `[K5:Format-Tanda-Baca]` `[K4:Nada-Sikap]`. Secara keseluruhan `[K3:Retorika-Transisi]`, dengan memahami mekanisme ini, siswa diharapkan dapat mengambil keputusan finansial yang bijak di masa depan `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Inflasi adalah kenaikan harga barang dan jasa secara umum dan terus-menerus dalam jangka waktu tertentu. Kenaikan harga satu komoditas saja, misalnya cabai saat musim hujan, belum disebut inflasi jika harga barang lain tetap stabil.

Bayangkan uang Rp20.000 pada tahun 2020 cukup untuk membeli dua porsi makan siang, tetapi pada tahun 2025 hanya cukup untuk satu porsi yang sama. Jumlah nominal uangnya tidak berubah, tetapi barang yang bisa dibeli berkurang. Penurunan daya beli inilah dampak utama inflasi yang perlu dihitung saat merencanakan tabungan.

---

### Contoh 3: SOP Penanganan Keluhan Barang Rusak di Kasir Toko

**(a) Teks Awal Robotic:**
Penanganan keluhan pelanggan yang prima adalah bukti nyata profesionalisme toko kita. Ketika pelanggan datang membawa barang cacat, sangat penting untuk dicatat bahwa empati, kesabaran, dan kecepatan harus ditunjukkan oleh staf kasir. Pastikan verifikasi struk dilakukan terlebih dahulu, sehingga menciptakan pengalaman belanja yang menyenangkan dan membangun loyalitas pelanggan.

**(b) Hasil Audit Bertanda Taksonomi:**
Penanganan keluhan pelanggan yang prima adalah bukti nyata `[K1:Leksikal]` profesionalisme toko kita. Ketika pelanggan datang membawa barang cacat, sangat penting untuk dicatat bahwa `[K3:Retorika-Transisi]` empati, kesabaran, dan kecepatan `[K2:Struktur-Kalimat]` harus ditunjukkan oleh staf kasir `[K2:Struktur-Kalimat]`. Pastikan verifikasi struk dilakukan terlebih dahulu `[K2:Struktur-Kalimat]`, sehingga menciptakan pengalaman belanja yang menyenangkan dan membangun loyalitas pelanggan `[K2:Struktur-Kalimat]` `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Jika pelanggan mengembalikan barang rusak dalam batas waktu 7 hari sejak tanggal beli, staf kasir wajib mengikuti urutan berikut:

1. Periksa struk pembelian asli dan pastikan nomor transaksi cocok dengan sistem kasir.
2. Cek kondisi fisik barang bersama pelanggan untuk memastikan kerusakan bukan akibat pemakaian yang salah.
3. Tawarkan penggantian barang baru dengan tipe sama; jika stok habis, proses pengembalian dana penuh sesuai metode bayar awal.
4. Catat nomor struk dan alasan penukaran di buku log harian sebelum pelanggan meninggalkan meja kasir.

---

## Bagian 6: Edge Cases & Pengecualian Genre

- **Daftar bernomor dan cetak tebal nama tombol/menu:** Penomoran langkah (1, 2, 3) serta penebalan nama menu UI (**Pengaturan**, **Ekspor**) adalah konvensi keterbacaan tutorial dan SOP, bukan `[K5:Format-Tanda-Baca]` *slop*.
- **Peringatan keselamatan/risiko kehilangan data:** Kalimat peringatan tegas di awal langkah kritis wajib dipertahankan dan bukan `[K3:Retorika-Transisi]` metawacana kosong.
- **Pengulangan istilah teknis konsisten:** Dalam SOP atau modul ajar, mengulang istilah baku yang sama (mis. selalu memakai *struk pembelian*, tidak berganti-ganti menjadi *nota/kuitansi/bon*) justru disarankan agar tidak membingungkan pembaca.

---

## Bagian 7: Daftar Periksa Verifikasi Cepat (Checklist)

Jawab **Ya** atau **Tidak** sebelum modul ajar, tutorial, atau SOP dinyatakan lolos `[Asumsi]`:

1. Apakah panduan langsung menyebut tujuan dan prasyarat dalam 1-2 kalimat tanpa pembuka sapu jagat (*"Di era digital..."*)? (Ya/Tidak)
2. Apakah setiap langkah instruksi ditulis dalam kalimat perintah aktif (imperatif), bukan pasif atau nominalisasi? (Ya/Tidak)
3. Apakah setiap langkah memuat satu aksi konkret yang bisa langsung dikerjakan? (Ya/Tidak)
4. Apakah pujian motivatif palsu (*"Hebat!"*, *"Selamat!"*) sudah dihapus seluruhnya? (Ya/Tidak)
5. Apakah frasa pengisi *"Penting untuk dicatat bahwa..."* sudah diganti peringatan langsung atau dihapus? (Ya/Tidak)
6. Apakah ekor partisipial (*"...sehingga memastikan secara optimal..."*) sudah diganti indikator cek keberhasilan yang nyata? (Ya/Tidak)
7. Apakah pola *"bukan sekadar X, melainkan Y"* dan kata *hype* (*pivotal*, *komprehensif*, *selami*) sudah dibersihkan? (Ya/Tidak)
8. Apakah panduan ditutup dengan cara memverifikasi hasil atau langkah lanjutan konkret, bukan kalimat motivasi umum? (Ya/Tidak)
