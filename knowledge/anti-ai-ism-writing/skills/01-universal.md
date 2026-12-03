---
name: 01-universal
category: universal
modes: [write_edit, audit]
language: id
version: "1.0"
description: "Skill lintas genre untuk menulis, menyunting, dan mengaudit teks bahasa Indonesia agar bebas dari pola AI-ism, kalke bahasa Inggris, sycophancy, dan format robotic. Aktif saat genre belum spesifik atau teks menggabungkan beberapa format; tidak aktif jika dokumen membutuhkan konvensi ketat genre tunggal seperti fiksi naratif, jurnalisme lapangan, atau dialog kasual."
---

# Skill 01: Universal Anti-AI-ism (Lintas Genre)

## Bagian 1: Identitas, Ruang Lingkup, & Batas Pakai

Skill ini menyediakan protokol lengkap yang berdiri sendiri untuk dua fungsi utama pada segala jenis tulisan bahasa Indonesia:
1. **Mode 1 (Menulis & Menyunting Natural):** Menghasilkan teks baru atau menyunting draf hasil LLM agar terbaca seperti tulisan penutur bahasa Indonesia yang alami, padat makna, dan tidak seragam.
2. **Mode 2 (Audit Teks Berbasis 5 Kategori Taksonomi):** Memetakan, menandai langsung, dan menilai keparahan pola *AI-ism* serta pola *robotic* pada teks input tanpa mengubah isi faktual penulis.

**Konteks penggunaan tepat:**
- Draf campuran (misalnya gabungan penjelasan ringkas, catatan kerja, dan ringkasan umum) yang belum masuk ke satu genre khusus.
- Lapisan dasar penyuntingan ketika penulis ingin membersihkan pola *AI-ism* umum sebelum menerapkan aturan genre spesifik.
- Evaluasi cepat terhadap teks bantuan AI guna menemukan sisa jejak stilistik, mengingat studi arXiv:2604.24444 (2026) menunjukkan teks hasil *post-editing* manusia pun sering masih menyisakan jejak statistik LLM.

**Bukan cakupan skill ini (Batas Pakai):**
- Penulisan naskah hukum mengikat, peraturan perundang-undangan, atau dokumen standar baku yang memang mewajibkan frasa formulais tertentu.
- Penerjemahan literal dokumen teknis/akademik ke bahasa lain.
- Penentuan status "buatan AI atau manusia" untuk sanksi akademik/disipliner. Riset menunjukkan detektor biner otomatis memiliki bias *false positive* rata-rata **61,22%** pada esai non-penutur asli (dengan **97,8%** esai ditandai setidaknya satu detektor; Liang et al., 2023), akurasinya anjlok dari **70,3% menjadi 4,6%** saat diparafrase (Krishna et al., NeurIPS 2023), dan di Indonesia pengujian ZeroGPT oleh Falaq (2026) hanya mencapai akurasi **37,5%**. Audit ini menilai *kualitas gaya dan pola repetitif*, bukan memvonis asal-usul penulis; untuk autentikasi akademik gunakan riwayat revisi dokumen atau wawancara pemahaman.

---

## Bagian 2: Pemetaan 5 Kategori Taksonomi Riset pada Genre Universal

Seluruh audit dan penyuntingan mengacu secara ketat pada 5 kategori taksonomi dari riset utama:

1. **K1: Leksikal (`[K1:Leksikal]`):**
   - *Wujud lintas genre:* Pemakaian berlebih kata gaya formal atau metafora serapan Inggris yang terasa "sok akademis" atau puitis secara seragam (misalnya padanan dari *delves*, *underscores*, *tapestry*, *intricate*, *testament*, *realm*, *pivotal*).
   - *Rujukan bukti riset:* **Empiris kuat** pada bahasa Inggris: Kobak et al. (*Science Advances* 2025) mencatat lonjakan *delves* (28,0x) dan *underscores* (13,8x) dengan estimasi batas bawah >=13,5% abstrak PubMed 2024 diproses LLM; Liang et al. (2024) mencatat lonjakan *realm*, *intricate*, *showcasing*, *pivotal*; Reinhart et al. (*PNAS* 2025) mencatat lonjakan *tapestry* (155x) dan *camaraderie* (162x); Juzek & Ward (BIAS 2025) membuktikan penilai LHF menyukai 21 *focal words* tersebut dibanding pembaca akhir. Untuk frekuensi korpus bahasa Indonesia, belum ada studi kuantitatif pra-2022 `[Belum terverifikasi di sumber]`.

2. **K2: Struktur Kalimat (`[K2:Struktur-Kalimat]`):**
   - *Wujud lintas genre:* Pengulangan pola kontras biner (*"Bukan sekadar X, melainkan Y"* sebagai kalke *"It's not just X, it's Y"*), ekor klausa partisipial yang menumpuk di belakang kalimat (*"...sehingga menyoroti pentingnya..."*), nominalisasi berat, daftar tiga unsur mekanis (*rule of three*), dominasi kalimat pasif kaku, dan ritme panjang kalimat yang seragam.
   - *Rujukan bukti riset:* **Empiris kuat** pada *present participial clauses* (naik **527%**) dan nominalisasi (naik **214%**) pada model *instruction-tuned* (Reinhart et al., *PNAS* 2025), serta pola *not-X-but-Y* yang muncul **>1.000x** lebih sering di LLM (Paech et al., ICLR 2026). **Empiris parsial/sekunder** untuk *rule of three* (Wikipedia AISIGNS) dan kalimat pasif kaku Indonesia (Mahendradita, 2025).

3. **K3: Retorika & Transisi (`[K3:Retorika-Transisi]`):**
   - *Wujud lintas genre:* Pembuka sapu jagat (*"Di era digital saat ini..."*), frasa metawacana pengisi (*"Penting untuk dicatat bahwa..."*), struktur esai 5 paragraf mekanis yang selalu menutup tiap bagian dengan rangkuman seragam (*"Secara keseluruhan..."*, *"Pada akhirnya..."*).
   - *Rujukan bukti riset:* **Empiris parsial** pada repetisi pembuka dan ritme paragraf (SlopBench, 2026) serta idiosinkrasi eksposisi (Chakrabarty et al., CHI 2025); **observasi komunitas** untuk kalke pembuka Indonesia (Jawa Pos, 2025).

4. **K4: Nada & Sikap (`[K4:Nada-Sikap]`):**
   - *Wujud lintas genre:* Pembuka memuji berlebihan (*sycophancy* seperti *"Pertanyaan yang sangat bagus!"*), *hedging* berlapis (*"Di satu sisi..., namun di sisi lain..."*), antusiasme sopan yang seragam, normalisasi suara penulis (menghapus sudut pandang personal dan kontraksi wajar), *over-informativeness*, dan ketidakpekaan pada tingkat kesantunan bahasa Indonesia.
   - *Rujukan bukti riset:* **Empiris kuat** untuk *sycophancy* lintas 5 model (Sharma et al., ICLR 2024: akurasi turun hingga **27%** saat ditantang; OpenAI, April 2025: *rollback* GPT-4o); **empiris parsial** untuk normalisasi suara (van Nuenen, 2026) dan pragmatik bahasa Indonesia (Bagaskara et al., 2026; IndoSafety, EMNLP 2025).

5. **K5: Format & Tanda Baca (`[K5:Format-Tanda-Baca]`):**
   - *Wujud lintas genre:* Pemakaian tanda pisah *em-dash* (`—`) bertubi-tubi, daftar poin seragam dengan frasa tebal di awal diikuti titik dua (**Label:** penjelasan), heading terlalu simetris, serta kelebihan koma/titik koma tanpa jeda ekspresif alami.
   - *Rujukan bukti riset:* **Empiris parsial** pada elaborasi tanda baca (van Nuenen, 2026) dan efek samping *em-dash* pada FTPO (Thoughtworks, 2026 [Sekunder]); **observasi komunitas** (Wikipedia AISIGNS; Assamad, 2025; Mahendradita, 2025).

---

## Bagian 3: Mode 1: Panduan Menulis & Menyunting Natural

### Prinsip Operasional Berbasis Bukti Riset
1. **Ganti larangan negatif dengan contoh positif:** Jangan hanya memberi instruksi "jangan pakai kata klise" karena larangan negatif telanjang memicu *Pink Elephant Problem* (Castricato et al., 2024; Paech et al., 2026). Selalu berikan pengganti spesifik (*style exemplars*) yang terbukti lebih stabil (Reif et al., 2022).
2. **Eksplorasi alternatif kalimat sebelum memilih (*Verbalized Sampling*):** Untuk kalimat pembuka, metafora, atau transisi, hasilkan 3 variasi berbeda terlebih dahulu lalu pilih yang paling konkret dan tidak generik. Pendekatan eksplorasi kandidat terbukti menaikkan keragaman **1,6-2,1x** (Zhang et al., 2025).
3. **Pecah ritme kalimat yang seragam `[Asumsi]`:** Variasikan panjang kalimat secara sengaja. Setelah dua kalimat sepanjang 18-25 kata, sisipkan kalimat pendek 6-12 kata untuk memutus ritme monoton.
4. **Potong pembuka sapu jagat dan pujian hampa:** Mulai paragraf pertama langsung pada fakta, masalah, atau argumen inti tanpa kalimat pengantar tentang "era modern" atau validasi berlebihan.
5. **Batasi *em-dash* dan daftar poin berfrasa tebal `[Asumsi]`:** Dalam teks bahasa Indonesia natural, ganti *em-dash* dengan koma, titik, atau tanda kurung; gunakan daftar poin hanya untuk rincian sejajar yang benar-benar enumerable, bukan mengganti seluruh paragraf argumentatif.
6. **Jaga suara aktif dan tingkat tutur lokal:** Ubah kalimat pasif kaku tanpa pelaku menjadi kalimat aktif yang jelas subjeknya, dan sesuaikan kata sapaan/register dengan konteks pembaca Indonesia (Bagaskara et al., 2026).

### Tabel Padanan Pola Robotic/Kalke ke Bahasa Indonesia Natural (Universal)

*Catatan: Padanan bahasa Indonesia spesifik di bawah ini merupakan panduan operasional turunan dari kategori riset `[Asumsi]`, kecuali pola yang secara eksplisit dicatat sumber sekunder lokal.*

| No | Pola/Frasa Robotic atau Kalke | Kategori | Alternatif Bahasa Indonesia Natural |
| :--- | :--- | :--- | :--- |
| 1 | "Di era digital yang serba cepat saat ini..." | `[K3:Retorika-Transisi]` | Langsung sebut konteks spesifik: "Sejak 2023, kebiasaan kerja jarak jauh..." |
| 2 | "Ini bukan sekadar X, melainkan Y." | `[K2:Struktur-Kalimat]` | Nyatakan langsung inti Y: "Masalah utamanya adalah Y, bukan cuma X." |
| 3 | "Mari kita selami lebih dalam lanskap..." (*delve into the landscape*) | `[K1:Leksikal]` | "Kita perlu melihat cara kerja..." atau "Berikut rincian..." |
| 4 | "Penting untuk dicatat bahwa..." (*It is important to note...*) | `[K3:Retorika-Transisi]` | Hapus pengantarnya dan tulis langsung faktanya. |
| 5 | "...sehingga menyoroti pentingnya..." (*...highlighting the importance of...*) | `[K2:Struktur-Kalimat]` | Pecah menjadi kalimat baru: "Hal ini membuktikan bahwa..." |
| 6 | "Pertanyaan yang sangat menarik dan mendalam!" | `[K4:Nada-Sikap]` | Hapus pujian pembuka; langsung jawab inti pertanyaan. |
| 7 | "Di satu sisi A memiliki manfaat, namun di sisi lain juga menghadirkan tantangan..." | `[K4:Nada-Sikap]` | Tunjukkan pertukaran nyata: "A mempercepat proses, tetapi biaya perawatannya naik." |
| 8 | "Secara keseluruhan, dapat disimpulkan bahwa..." | `[K3:Retorika-Transisi]` | Tutup dengan implikasi konkret: "Artinya, tim perlu memprioritaskan..." |
| 9 | "Permadani yang rumit dari..." (*intricate tapestry*) | `[K1:Leksikal]` | "Jaringan rumit antara..." atau "Gabungan beberapa faktor..." |
| 10 | "Hal ini menjadi bukti nyata (testament) akan..." | `[K1:Leksikal]` | "Fakta ini menunjukkan..." atau "Angka tersebut membuktikan..." |
| 11 | "Langkah ini—yang sangat krusial—akan mengubah..." (em-dash beruntun) | `[K5:Format-Tanda-Baca]` | "Langkah penting ini akan mengubah..." |
| 12 | "**Kecepatan:** Sistem bekerja cepat. **Efisiensi:** Biaya turun." (pola berulang) | `[K5:Format-Tanda-Baca]` | Ubah menjadi prosa mengalir: "Sistem ini mempercepat kerja sekaligus menekan biaya." |

---

## Bagian 4: Mode 2: Panduan Audit Teks

### Prosedur Audit Bernomor
1. **Baca utuh tanpa menyunting:** Pahami tujuan komunikatif, target pembaca, dan tingkat formalitas teks.
2. **Pindai lapis per lapis mengikuti 5 kategori (`K1` sampai `K5`):** Jangan langsung menilai kesan umum; tandai setiap kemunculan pola secara eksplisit pada teks input.
3. **Hitung kepadatan pola per kategori:** Catat frekuensi kemunculan tiap kode tag pada teks.
4. **Tetapkan tingkat keparahan per kategori:** Gunakan rubrik operasional di bawah ini.
5. **Pisahkan pola bermasalah dari pengecualian wajar:** Cek apakah sebuah pola memang sah dipakai pada konteks kalimat tersebut sebelum merekomendasikan penghapusan.
6. **Susun laporan audit ringkas:** Sajikan teks bertanda, ringkasan skor per kategori, dan maksimal 5 prioritas perbaikan konkret dengan contoh pengganti positif.

### Rubrik Tingkat Keparahan per Kategori `[Asumsi]`
- **Ringan (1):** Pola muncul 1 kali secara terisolasi dan belum mengganggu alur baca.
- **Sedang (2):** Pola muncul 2-3 kali dalam satu bagian/halaman, mulai terasa kaku atau memperlihatkan kalke Inggris.
- **Berat (3):** Pola muncul >3 kali atau mendominasi struktur paragraf, mengaburkan suara manusia, atau memunculkan *sycophancy* / *over-informativeness*.

### Sintaks Penandaan Langsung pada Teks Input
Sisipkan kode taksonomi tepat setelah fragmen yang bermasalah menggunakan tanda kurung siku:
- `[K1:Leksikal]`
- `[K2:Struktur-Kalimat]`
- `[K3:Retorika-Transisi]`
- `[K4:Nada-Sikap]`
- `[K5:Format-Tanda-Baca]`

### Template Laporan Audit Siap Pakai

```markdown
### Laporan Audit Pola AI-ism (Universal)
- **Ringkasan Teks:** <panjang kata & tujuan teks>
- **Temuan per Kategori:**
  - K1 (Leksikal): <jumlah temuan> | Keparahan: <Ringan/Sedang/Berat>
  - K2 (Struktur Kalimat): <jumlah temuan> | Keparahan: <Ringan/Sedang/Berat>
  - K3 (Retorika & Transisi): <jumlah temuan> | Keparahan: <Ringan/Sedang/Berat>
  - K4 (Nada & Sikap): <jumlah temuan> | Keparahan: <Ringan/Sedang/Berat>
  - K5 (Format & Tanda Baca): <jumlah temuan> | Keparahan: <Ringan/Sedang/Berat>
- **Teks Bertanda:** <salinan teks dengan tag [K1:...] s.d. [K5:...]>
- **Prioritas Perbaikan (dengan Pengganti Positif):**
  1. <pola> -> <saran perbaikan konkret>
```

---

## Bagian 5: Contoh Sebelum & Sesudah Realistis (Bahasa Indonesia)

### Contoh 1: Catatan Ringkas Perubahan Kebijakan Kerja Tim

**(a) Teks Awal Robotic:**
Di era digital yang serba cepat saat ini, fleksibilitas kerja menjadi topik yang sangat krusial. Kebijakan kerja hibrida bukan sekadar tren sementara, melainkan transformasi fundamental dalam lanskap produktivitas modern. Penting untuk dicatat bahwa penerapan sistem ini—yang dirancang secara cermat—akan mendorong kolaborasi, efisiensi, dan inovasi, sehingga menyoroti pentingnya komunikasi tim yang solid.

Di satu sisi, kerja jarak jauh memberikan keleluasaan bagi karyawan, namun di sisi lain juga menghadirkan tantangan koordinasi yang tidak dapat diabaikan. Secara keseluruhan, keberhasilan kebijakan ini menjadi bukti nyata komitmen perusahaan terhadap kesejahteraan tim.

**(b) Hasil Audit Bertanda Taksonomi:**
Di era digital yang serba cepat saat ini `[K3:Retorika-Transisi]`, fleksibilitas kerja menjadi topik yang sangat krusial `[K1:Leksikal]`. Kebijakan kerja hibrida bukan sekadar tren sementara, melainkan transformasi fundamental `[K2:Struktur-Kalimat]` dalam lanskap `[K1:Leksikal]` produktivitas modern. Penting untuk dicatat bahwa `[K3:Retorika-Transisi]` penerapan sistem ini—yang dirancang secara cermat— `[K5:Format-Tanda-Baca]` akan mendorong kolaborasi, efisiensi, dan inovasi `[K2:Struktur-Kalimat]`, sehingga menyoroti pentingnya `[K2:Struktur-Kalimat]` komunikasi tim yang solid.

Di satu sisi, kerja jarak jauh memberikan keleluasaan bagi karyawan, namun di sisi lain juga menghadirkan tantangan koordinasi yang tidak dapat diabaikan `[K4:Nada-Sikap]`. Secara keseluruhan `[K3:Retorika-Transisi]`, keberhasilan kebijakan ini menjadi bukti nyata `[K1:Leksikal]` komitmen perusahaan terhadap kesejahteraan tim.

**(c) Teks Hasil Suntingan Natural:**
Mulai bulan depan, tim kita menerapkan jadwal kerja hibrida: tiga hari di kantor dan dua hari dari rumah. Perubahan ini diambil karena mayoritas anggota tim menghabiskan hampir dua jam di perjalanan setiap hari.

Kerja dari rumah memang menghemat waktu tempuh, tetapi koordinasi lintas divisi bisa melambat jika jadwal rapat tidak jelas. Karena itu, setiap divisi wajib menetapkan jam kerja inti pukul 10.00 sampai 15.00 WIB agar diskusi tetap lancar.

---

### Contoh 2: Penjelasan Umum tentang Pengelolaan Sampah Rumah Tangga

**(a) Teks Awal Robotic:**
Pertanyaan yang sangat bagus! Pengelolaan sampah rumah tangga adalah permadani rumit dari kebiasaan individu, kebijakan lokal, dan infrastruktur kota. Mari kita selami lebih dalam langkah-langkah strategis berikut:
- **Pemilahan:** Memisahkan sampah organik dan anorganik sejak dari dapur.
- **Pengomposan:** Mengolah sisa makanan menjadi pupuk alami yang bermanfaat.
- **Pengurangan:** Membatasi penggunaan plastik sekali pakai dalam aktivitas harian.

Pada akhirnya, tindakan kecil yang dilakukan secara konsisten—meskipun tampak sederhana—akan menciptakan dampak besar bagi keberlanjutan lingkungan di masa depan.

**(b) Hasil Audit Bertanda Taksonomi:**
Pertanyaan yang sangat bagus! `[K4:Nada-Sikap]` Pengelolaan sampah rumah tangga adalah permadani rumit `[K1:Leksikal]` dari kebiasaan individu, kebijakan lokal, dan infrastruktur kota `[K2:Struktur-Kalimat]`. Mari kita selami lebih dalam `[K1:Leksikal]` langkah-langkah strategis berikut:
- **Pemilahan:** Memisahkan sampah organik dan anorganik sejak dari dapur. `[K5:Format-Tanda-Baca]`
- **Pengomposan:** Mengolah sisa makanan menjadi pupuk alami yang bermanfaat. `[K5:Format-Tanda-Baca]`
- **Pengurangan:** Membatasi penggunaan plastik sekali pakai dalam aktivitas harian. `[K5:Format-Tanda-Baca]`

Pada akhirnya `[K3:Retorika-Transisi]`, tindakan kecil yang dilakukan secara konsisten—meskipun tampak sederhana— `[K5:Format-Tanda-Baca]` akan menciptakan dampak besar bagi keberlanjutan lingkungan di masa depan `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Mengurangi sampah rumah tangga paling mudah dimulai dari dapur. Sediakan dua wadah terpisah: satu untuk sisa makanan dan kulit buah, satu lagi untuk plastik atau kertas bersih.

Jika ada halaman kecil atau ember komposter di rumah, sisa dapur bisa diolah menjadi kompos dalam beberapa minggu. Untuk plastik kemasan, cara paling praktis adalah membawa tas belanja kain sendiri agar tumpukan sampah tidak menumpuk sejak awal.

---

### Contoh 3: Ringkasan Evaluasi Program Pelatihan Internal

**(a) Teks Awal Robotic:**
Laporan ini ditulis oleh tim operasional untuk menggarisbawahi pencapaian program pelatihan kuartal ketiga. Program ini tidak hanya meningkatkan keterampilan teknis peserta, tetapi juga memperkuat rasa kebersamaan di seluruh divisi. Hal ini menjadi langkah pivotal dalam membentuk budaya belajar yang berkelanjutan, sekaligus memastikan kesiapan menghadapi dinamika industri yang terus berkembang.

**(b) Hasil Audit Bertanda Taksonomi:**
Laporan ini ditulis oleh tim operasional `[K2:Struktur-Kalimat]` untuk menggarisbawahi `[K1:Leksikal]` pencapaian program pelatihan kuartal ketiga. Program ini tidak hanya meningkatkan keterampilan teknis peserta, tetapi juga memperkuat rasa kebersamaan `[K2:Struktur-Kalimat]` di seluruh divisi. Hal ini menjadi langkah pivotal `[K1:Leksikal]` dalam membentuk budaya belajar yang berkelanjutan, sekaligus memastikan kesiapan `[K2:Struktur-Kalimat]` menghadapi dinamika industri yang terus berkembang `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Tim operasional merangkum hasil pelatihan kuartal ketiga dari 42 peserta di empat divisi. Setelah dua minggu praktik langsung, waktu pengerjaan laporan mingguan rata-rata berkurang 30 menit. Selain itu, peserta dari divisi produk dan dukungan teknis kini memakai alur dokumentasi yang sama sehingga revisi berulang jauh berkurang.

---

## Bagian 6: Edge Cases & Pengecualian Genre

Jangan melakukan koreksi berlebihan pada kondisi berikut:
- **Kontras faktual yang memang dibutuhkan:** Struktur "bukan X, melainkan Y" sah dipakai **maksimal sekali** jika benar-benar meluruskan miskonsepsi faktual spesifik (misalnya: "Penyebab gangguan bukan kapasitas server, melainkan kesalahan konfigurasi DNS") `[Asumsi]`.
- **Daftar poin untuk prosedur atau rincian sejajar:** Format daftar dengan label tebal sah dipakai bila teks memang berupa rujukan cepat (misalnya spesifikasi alat atau daftar dokumen syarat) dan bukan menggantikan argumen yang semestinya berbentuk paragraf.
- **Kalimat pasif terarah:** Kalimat pasif alami dalam bahasa Indonesia (misalnya "Berkas diterima paling lambat Jumat") tidak perlu dipaksa menjadi aktif jika pelaku memang tidak relevan.
- **Istilah serapan teknis baku:** Kata formal seperti *signifikan* (dalam konteks uji statistik) atau *fundamental* (dalam konteks analisis keuangan) tidak dihitung sebagai `[K1:Leksikal]` apabila dipakai sesuai terminologi disiplinnya.

---

## Bagian 7: Daftar Periksa Verifikasi Cepat (Checklist)

Jawab **Ya** atau **Tidak** untuk setiap butir sebelum teks dinyatakan lolos `[Asumsi]`:

1. Apakah kalimat pertama langsung masuk ke inti topik tanpa pembuka sapu jagat (*"Di era digital..."*) atau pujian pembuka (*"Pertanyaan bagus!"*)? (Ya/Tidak)
2. Apakah teks bebas dari frasa klise serapan Inggris seperti *selami lebih dalam*, *permadani rumit*, *lanskap*, atau *bukti nyata (testament)* yang tidak perlu? (Ya/Tidak)
3. Apakah pola kontras *"bukan sekadar X, melainkan Y"* muncul paling banyak 1 kali dan hanya untuk meluruskan fakta? (Ya/Tidak)
4. Apakah ekor klausa partisipial (*"...sehingga menyoroti/memastikan..."*) sudah dipecah menjadi kalimat aktif yang lugas? (Ya/Tidak)
5. Apakah panjang kalimat bervariasi dan tidak terdengar monoton saat dibaca keras? (Ya/Tidak)
6. Apakah kalimat penutup berisi implikasi atau langkah konkret, bukan rangkuman kosong (*"Secara keseluruhan..."*, *"Pada akhirnya..."*)? (Ya/Tidak)
7. Apakah penggunaan *em-dash* (`—`) sudah diminimalkan dan diganti tanda baca alami bahasa Indonesia (koma, titik, kurung)? (Ya/Tidak)
8. Apakah setiap klaim ketidakpastian dinyatakan secara jujur tanpa *hedging* berlapis (*"Di satu sisi... namun di sisi lain..."*)? (Ya/Tidak)
9. Apakah teks mempertahankan sudut pandang dan tingkat kesantunan yang sesuai dengan pembaca Indonesia tanpa bertele-tele (*over-informative*)? (Ya/Tidak)
