---
name: 03-narasi
category: narasi
modes: [write_edit, audit]
language: id
version: "1.0"
description: "Skill khusus penulisan dan audit fiksi naratif berbahasa Indonesia (novel, cerpen, adegan, sudut pandang, ritme alur, dan dialog tokoh) agar bebas dari eksposisi klise, melodrama seragam, dan pola AI-ism. Aktif untuk cerita berplot dan dialog tokoh; tidak aktif untuk prosa liris/worldbuilding non-adegan atau memoar non-fiksi."
---

# Skill 03: Narasi (Fiksi Naratif, Adegan, & Dialog Tokoh)

## Bagian 1: Identitas, Ruang Lingkup, & Batas Pakai

Di ranah fiksi naratif, bukti riset menunjukkan kelemahan paling tajam dari teks LLM. Evaluasi pakar berbasis *Torrance Test of Creative Writing* (TTCW) oleh Chakrabarty et al. (ACM CHI 2024) menemukan bahwa cerita buatan LLM lulus **3-10x lebih sedikit** tes kreativitas dibanding penulis profesional, terutama gagal pada orisinalitas dan elaborasi adegan. Selain itu, bantuan AI menaikkan kemiripan antar-cerita sebesar **+8,9% hingga +10,7%** (Doshi & Hauser, *Science Advances* 2024).
1. **Mode 1 (Menulis & Menyunting Natural):** Menulis atau menyunting adegan fiksi, sudut pandang (*POV*), ritme alur, dan dialog tokoh berbahasa Indonesia agar bertumpu pada aksi, subteks, dan detail indrawi nyata, bukan rangkuman emosi klise.
2. **Mode 2 (Audit Teks Berbasis 5 Kategori Taksonomi):** Mengaudit draf fiksi untuk menandai klise atmosferik, kontras melodramatis *"bukan sekadar X, melainkan Y"*, eksposisi penjelas perasaan (*telling*), dan dialog seragam.

**Konteks penggunaan tepat:**
- Bab novel, cerita pendek berplot, naskah adegan, dialog konflik antartokoh, dan revisi draf fiksi berbahasa Indonesia.
- Menghapus tujuh kategori idiosinkrasi prosa LLM (termasuk klise dan eksposisi berlebihan) yang disepakati penulis profesional dalam korpus LAMP (Chakrabarty et al., ACM CHI 2025).

**Bukan cakupan skill ini (Batas Pakai):**
- **Roleplay (RP) WhatsApp / Allyssea** (gunakan `rp-narration-guide`, bukan skill ini — gaya prosa novel di skill ini bila dipaksakan ke RP chat justru terasa kaku dan AI-slop).
- Prosa liris, puisi prosa, *worldbuilding* ensiklopedis, atau monolog eksperimental (gunakan skill tulisan kreatif).
- Memoar dan biografi tokoh nyata (gunakan skill biografi & memoar).
- Percakapan nyata antarpengguna di chat (gunakan skill percakapan natural).

---

## Bagian 2: Pemetaan 5 Kategori Taksonomi Riset pada Genre Narasi

1. **K1: Leksikal (`[K1:Leksikal]`):**
   - *Wujud di narasi:* Ledakan nama tokoh klise serapan (*Elara*, *Kael*, *Lyra*, *Silas*) serta kata atmosferik dan puitis berulang (*berkilau/shimmered*, *permadani/tapestry*, *kebersamaan/camaraderie*, *tak terucapkan*, *menyayat kalbu*, *menggema dalam keheningan*).
   - *Rujukan bukti riset:* **Empiris kuat** pada EQ-Bench Slop Score dan Paech et al. (ICLR 2026) yang mencatat lonjakan nama klise (*Elara* >30.000x) dan verba atmosferik (*shimmered* >2.000x), serta Reinhart et al. (*PNAS* 2025) pada *tapestry* (155x) dan *camaraderie* (162x). Data frekuensi klise fiksi khusus bahasa Indonesia masih `[Belum terverifikasi di sumber]`.

2. **K2: Struktur Kalimat (`[K2:Struktur-Kalimat]`):**
   - *Wujud di narasi:* Kontras melodramatis (*"Itu bukan sekadar kepergian, melainkan runtuhnya seluruh dunianya"*), ekor klausa partisipial yang menafsirkan gestur tokoh (*"Ia menatap jendela, menyadari betapa rapuhnya waktu"*), daftar tiga sensasi mekanis, dan panjang kalimat seragam yang mematikan ketegangan adegan.
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan *present participial clauses* (+527%) (Reinhart et al., *PNAS* 2025) dan pola *not-X-but-Y* (>1.000x; Paech et al., ICLR 2026).

3. **K3: Retorika & Transisi (`[K3:Retorika-Transisi]`):**
   - *Wujud di narasi:* Pembuka adegan klise cuaca/waktu (*"Malam itu hujan turun dengan derasnya, seolah turut berduka..."*), rangkuman tema di akhir adegan (*"Saat itulah ia mengerti bahwa keberanian sejati..."*), dan transisi kaku ala esai di tengah cerita.
   - *Rujukan bukti riset:* **Empiris parsial** pada eksposisi berlebihan dan klise penutup dalam prosa (Chakrabarty et al., CHI 2024; CHI 2025).

4. **K4: Nada & Sikap (`[K4:Nada-Sikap]`):**
   - *Wujud di narasi:* Dialog tokoh yang terlalu sopan, seragam, dan langsung menjelaskan perasaan batinnya sendiri (hilangnya subteks); normalisasi suara narator yang mengikis ciri khas sudut pandang dan dialek/register tokoh Indonesia.
   - *Rujukan bukti riset:* **Empiris parsial** pada normalisasi suara narasi pribadi (van Nuenen, 2026), pragmatik bahasa Indonesia yang kaku (Bagaskara et al., 2026), dan kebutuhan suntingan manual untuk konteks budaya Indonesia (IndoSafety, EMNLP 2025).

5. **K5: Format & Tanda Baca (`[K5:Format-Tanda-Baca]`):**
   - *Wujud di narasi:* Banjir *em-dash* (`—`) di setiap kalimat dramatis, penggunaan tanda kurung atau cetak tebal yang tidak lazim di prosa fiksi, serta minim variasi jeda ritme paragraf.
   - *Rujukan bukti riset:* **Empiris parsial** pada elaborasi tanda baca (van Nuenen, 2026) dan efek samping *em-dash* pada FTPO (Thoughtworks, 2026 [Sekunder]); **observasi komunitas** (Assamad, 2025).

---

## Bagian 3: Mode 1: Panduan Menulis & Menyunting Natural

### Aturan Operasional Terukur
1. **Tunjukkan emosi lewat aksi fisik dan pilihan objek, bukan tafsiran di ekor kalimat:** Potong ekor partisipial seperti *"...menyadari betapa sepinya ruangan itu"*. Biarkan gestur tokoh (mis. memutar gelas dingin tanpa minum) menyampaikan rasa sepi tersebut.
2. **Jaga subteks dalam dialog tokoh `[Asumsi]`:** Tokoh manusia jarang langsung berpidato menjelaskan luka batinnya. Biarkan tokoh mengalihkan pembicaraan, memotong kalimat, atau menjawab setengah jujur sesuai wataknya.
3. **Variasikan ritme kalimat mengikuti tensi adegan `[Asumsi]`:** Gunakan kalimat pendek dan terputus (4-9 kata) saat adegan tegang atau cepat; gunakan kalimat lebih panjang hanya saat tokoh mengamati atau merenung.
4. **Ganti nama dan latar generik dengan penanda lokal/spesifik yang konsisten:** Hindari nama klise fantasi LLM (*Elara*, *Kael*, *Lyra*) dan latar kabur; pilih nama, bunyi, bau, dan benda yang menjejak pada dunia cerita.
5. **Terapkan *Verbalized Sampling* untuk mencari pengembangan adegan non-klise:** Sebelum menulis titik balik adegan, buat 3 kemungkinan reaksi tokoh lalu buang reaksi pertama yang paling terduga (Zhang et al., 2025).

### Tabel Padanan Pola Robotic/Kalke ke Narasi Fiksi Natural

*Catatan: Padanan bahasa Indonesia di bawah ini bersifat operasional `[Asumsi]`.*

| No | Pola/Frasa Robotic atau Kalke | Kategori | Alternatif Bahasa Indonesia Natural |
| :--- | :--- | :--- | :--- |
| 1 | "Itu bukan sekadar perpisahan, melainkan akhir dari sebuah era dalam hidupnya." | `[K2:Struktur-Kalimat]` | "Pintu pagar berderit menutup, dan ia masih berdiri memegang kunci cadangan yang tak jadi diminta." |
| 2 | "Ia menatap hujan di luar jendela, merasakan kehampaan yang perlahan menyelimuti dadanya." | `[K2:Struktur-Kalimat]` | "Ia berdiri di dekat jendela sampai teh di mejanya dingin." |
| 3 | "Cahaya lampu jalan berkilau lembut di atas aspal basah, menciptakan permadani cahaya." | `[K1:Leksikal]` | "Lampu kuning di seberang jalan memantul di genangan dekat trotoar." |
| 4 | "Keheningan yang berat menggantung di antara mereka berdua." | `[K1:Leksikal]` | "Tidak ada yang bicara; hanya suara kipas angin tua yang berdecit tiap menoleh ke kiri." |
| 5 | "Malam itu angin berembus dingin, seolah menandakan badai emosi yang akan datang." | `[K3:Retorika-Transisi]` | "Pukul sebelas malam, pengumuman kereta terakhir baru saja terdengar dari pengeras suara yang serak." |
| 6 | "Pada akhirnya, ia menyadari bahwa memaafkan adalah langkah pertama menuju kedamaian." | `[K3:Retorika-Transisi]` | Akhiri adegan dengan tindakan kecil tokoh, misalnya melipat surat itu lalu memasukkannya ke saku. |
| 7 | "'Aku sangat kecewa karena kau tidak menghargai perasaanku,' ucapnya dengan nada terluka." | `[K4:Nada-Sikap]` | "'Terserah kamu saja. Dari kemarin juga aku cuma dikabari belakangan.'" |
| 8 | "Rasa takut, marah, dan ragu bercampur aduk di benaknya saat itu juga." | `[K2:Struktur-Kalimat]` | "Tangannya sempat menyentuh gagang pintu, lalu ditarik kembali sebelum diketuk." |
| 9 | "Langkahnya terhenti—jantungnya berdegup kencang—ketika nama itu dipanggil." | `[K5:Format-Tanda-Baca]` | "Langkahnya berhenti begitu nama itu disebut. Napasnya tertahan." |
| 10 | "Kebersamaan (camaraderie) yang hangat menyatukan mereka di tengah kesulitan." | `[K1:Leksikal]` | "Mereka berbagi satu termos kopi dan sisa gorengan dingin di bangku belakang truk." |
| 11 | "Elara melangkah perlahan menyusuri lorong batu yang berkilau samar." | `[K1:Leksikal]` | Pilih nama non-klise sesuai budaya cerita dan detail konkret: "Sari menyalakan senter ponselnya di lorong semen yang lembap." |

---

## Bagian 4: Mode 2: Panduan Audit Teks

### Prosedur Audit Bernomor
1. **Baca adegan dengan memperhatikan sudut pandang (*POV*) dan tempo:** Pastikan narator tidak meloncat keluar untuk menjelaskan moral cerita.
2. **Tandai seluruh pola `K1` sampai `K5`** pada teks input, dengan perhatian khusus pada klise atmosferik/nama (`K1`), ekor partisipial penjelas emosi & *not-X-but-Y* (`K2`), penutup kesadaran moral (`K3`), dan dialog tanpa subteks (`K4`).
3. **Periksa kepadatan *em-dash* (`K5`)** yang sering dipakai LLM sebagai jalan pintas efek dramatis.
4. **Tetapkan tingkat keparahan per kategori** dan susun saran revisi berbasis aksi fisik dan subteks.

### Rubrik Tingkat Keparahan per Kategori `[Asumsi]`
- **Ringan (1):** 1 pola klise terisolasi; tensi adegan dan karakterisasi suara tokoh tetap hidup.
- **Sedang (2):** 2-3 pola yang membuat adegan terasa melodramatis seragam atau terlalu banyak menjelaskan perasaan secara langsung.
- **Berat (3):** >3 pola, dialog seluruh tokoh terdengar sama kaku, penutup adegan berkhutbah tema, atau dipenuhi *not-X-but-Y* dan *em-dash*.

### Sintaks Penandaan Langsung
`[K1:Leksikal]`, `[K2:Struktur-Kalimat]`, `[K3:Retorika-Transisi]`, `[K4:Nada-Sikap]`, `[K5:Format-Tanda-Baca]`.

### Template Laporan Audit Siap Pakai

```markdown
### Laporan Audit Narasi Fiksi
- **Jenis Adegan & POV:** <adegan narasi / dialog tokoh> | <POV orang pertama / ketiga>
- **Temuan per Kategori:**
  - K1 (Leksikal): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K2 (Struktur Kalimat): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K3 (Retorika & Transisi): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K4 (Nada & Sikap): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K5 (Format & Tanda Baca): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
- **Teks Bertanda:** <teks dengan tag [K1:...] s.d. [K5:...]>
- **Prioritas Perbaikan:**
  1. <pola> -> <revisi berbasis aksi/subteks>
```

---

## Bagian 5: Contoh Sebelum & Sesudah Realistis (Bahasa Indonesia)

### Contoh 1: Adegan Menunggu Kereta Malam di Stasiun

**(a) Teks Awal Robotic:**
Malam itu hujan turun dengan derasnya, seolah turut merasakan kegelisahan di hati Dimas. Lampu peron berkilau lembut di atas genangan air, menciptakan permadani cahaya yang dingin dan sunyi. Kepergian ini bukan sekadar perjalanan dinas biasa, melainkan pelarian dari kenangan yang selama ini membelenggunya—sebuah beban yang tak lagi sanggup ia pikul.

Dimas menggenggam tiketnya erat-erat, menyadari bahwa hidup selalu menuntut keberanian untuk melangkah maju. Pada akhirnya, ia tahu keputusan ini akan mengubah segalanya.

**(b) Hasil Audit Bertanda Taksonomi:**
Malam itu hujan turun dengan derasnya, seolah turut merasakan kegelisahan di hati Dimas `[K3:Retorika-Transisi]`. Lampu peron berkilau lembut `[K1:Leksikal]` di atas genangan air, menciptakan permadani cahaya `[K1:Leksikal]` `[K2:Struktur-Kalimat]` yang dingin dan sunyi. Kepergian ini bukan sekadar perjalanan dinas biasa, melainkan pelarian dari kenangan yang selama ini membelenggunya `[K2:Struktur-Kalimat]`—sebuah beban yang tak lagi sanggup ia pikul `[K5:Format-Tanda-Baca]`.

Dimas menggenggam tiketnya erat-erat, menyadari bahwa hidup selalu menuntut keberanian untuk melangkah maju `[K2:Struktur-Kalimat]`. Pada akhirnya `[K3:Retorika-Transisi]`, ia tahu keputusan ini akan mengubah segalanya `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Pukul setengah sebelas malam, papan jadwal di peron dua masih menampilkan tulisan terlambat dua puluh menit. Dimas duduk di bangku besi paling ujung, menjauh dari atap bocor yang menetes tepat di dekat tempat sampah.

Ia mengecek ponselnya sekali lagi. Tidak ada pesan baru sejak sore. Ketika peluit petugas akhirnya berbunyi dan lampu kereta muncul dari tikungan gelap, Dimas mengangkat tas ranselnya tanpa menoleh lagi ke pintu keluar stasiun.

---

### Contoh 2: Dialog Konflik Kakak-Adik soal Rumah Warisan (8 Giliran)

**(a) Teks Awal Robotic:**
**Arman:** Sari, aku ingin kita berbicara secara terbuka karena rumah ini bukan sekadar bangunan tua, melainkan permadani kenangan masa kecil kita.
**Sari:** Aku sepenuhnya memahami perasaanmu, Arman! Namun di satu sisi kita punya ikatan emosional, di sisi lain biaya perawatannya sangat membebani keuangan kita.
**Arman:** Aku merasa sangat terluka mendengar itu, seolah kau tidak menghargai jerih payah ibu selama ini.
**Sari:** Penting untuk dicatat bahwa aku juga menyayangi ibu, tetapi kita harus realistis, logis, dan bijaksana dalam mengambil keputusan.
**Arman:** Jadi kau benar-benar ingin menjualnya—tanpa memikirkan tempat kita pulang saat Lebaran?
**Sari:** Aku tahu ini berat bagimu, Arman, tetapi mempertahankan rumah kosong hanya akan menciptakan masalah baru di masa depan.
**Arman:** Baiklah, mungkin aku memang terlalu emosional dan belum siap menerima kenyataan.
**Sari:** Terima kasih sudah mengerti, Arman. Pada akhirnya, kebersamaan keluarga kita jauh lebih berharga daripada sekadar tembok dan atap.

**(b) Hasil Audit Bertanda Taksonomi:**
**Arman:** Sari, aku ingin kita berbicara secara terbuka karena rumah ini bukan sekadar bangunan tua, melainkan permadani kenangan `[K2:Struktur-Kalimat]` `[K1:Leksikal]` masa kecil kita.
**Sari:** Aku sepenuhnya memahami perasaanmu, Arman! `[K4:Nada-Sikap]` Namun di satu sisi kita punya ikatan emosional, di sisi lain biaya perawatannya sangat membebani keuangan kita. `[K4:Nada-Sikap]`
**Arman:** Aku merasa sangat terluka mendengar itu, seolah kau tidak menghargai jerih payah ibu selama ini. `[K4:Nada-Sikap]`
**Sari:** Penting untuk dicatat bahwa `[K3:Retorika-Transisi]` aku juga menyayangi ibu, tetapi kita harus realistis, logis, dan bijaksana `[K2:Struktur-Kalimat]` dalam mengambil keputusan.
**Arman:** Jadi kau benar-benar ingin menjualnya—tanpa memikirkan tempat kita pulang saat Lebaran? `[K5:Format-Tanda-Baca]`
**Sari:** Aku tahu ini berat bagimu, Arman, tetapi mempertahankan rumah kosong hanya akan menciptakan masalah baru di masa depan. `[K4:Nada-Sikap]`
**Arman:** Baiklah, mungkin aku memang terlalu emosional dan belum siap menerima kenyataan. `[K4:Nada-Sikap]`
**Sari:** Terima kasih sudah mengerti, Arman. Pada akhirnya `[K3:Retorika-Transisi]`, kebersamaan keluarga kita jauh lebih berharga daripada sekadar tembok dan atap `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
**Arman:** Kamu sudah pasang papan "Dijual" tanpa tanya aku dulu, Sar?
**Sari:** Belum dipasang. Baru dititipin ke agen, itu juga sudah aku kirim fotonya ke grup minggu lalu. Mas aja yang nggak balas.
**Arman:** Aku lagi di proyek. Kamu tahu sendiri atap dapur baru kita ganti tahun kemarin.
**Sari:** Justru itu. Tahun lalu ganti atap habis delapan belas juta, bulan kemarin pompa air mati lagi. Yang bayar listrik sama PBB tiap tahun siapa, Mas?
**Arman:** Kalau soal uang, bilang dari awal. Jangan tiba-tiba bawa pembeli ke rumah ibu.
**Sari:** Aku sudah bilang tiga kali sejak Lebaran. Mas cuma jawab "nanti dipikirin".
**Arman:** Kasih aku waktu sampai akhir bulan. Kalau aku bisa cicil bagianmu, nggak usah dijual.
**Sari:** Ya sudah. Sampai tanggal tiga puluh. Lewat dari itu, aku lanjutin sama agen.

---

### Contoh 3: Pertemuan Dua Rekan Lama di Bengkel Motor

**(a) Teks Awal Robotic:**
Keheningan yang canggung sempat menyelimuti bengkel kecil itu ketika Roni melangkah masuk. Tatapan mereka bertemu—memicu gelombang nostalgia, keraguan, dan rasa bersalah—sehingga menggarisbawahi betapa lamanya waktu yang telah memisahkan keduanya. Meski lima tahun telah berlalu, kebersamaan masa lalu tetap menjadi bukti nyata ikatan persahabatan yang tak mudah pudar.

**(b) Hasil Audit Bertanda Taksonomi:**
Keheningan yang canggung sempat menyelimuti `[K1:Leksikal]` bengkel kecil itu ketika Roni melangkah masuk. Tatapan mereka bertemu—memicu gelombang nostalgia, keraguan, dan rasa bersalah— `[K5:Format-Tanda-Baca]` `[K2:Struktur-Kalimat]` sehingga menggarisbawahi `[K1:Leksikal]` `[K2:Struktur-Kalimat]` betapa lamanya waktu yang telah memisahkan keduanya. Meski lima tahun telah berlalu, kebersamaan masa lalu tetap menjadi bukti nyata `[K1:Leksikal]` ikatan persahabatan yang tak mudah pudar `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Roni berhenti di ambang pintu bengkel sambil menenteng helm. Di dekat dongkrak hidrolik, Hendra sedang mengelap tangan penuh oli dengan kain perca.

Hendra mendongak, sempat diam dua detik, lalu menunjuk bangku plastik di sudut. "Motor mogok, atau cuma lewat?" tanyanya datar. Roni tersenyum tipis, meletakkan helm di atas ban bekas. "Rantai bunyi terus dari persimpangan tadi."

---

## Bagian 6: Edge Cases & Pengecualian Genre

- **Dialog terputus oleh interupsi:** Tanda pisah (`--` atau `—`) sah dipakai pada dialog yang benar-benar dipotong lawan bicara (*"'Tapi kemarin kamu bilang—' 'Sudahlah, jangan dibahas lagi.'"*).
- **Tokoh yang memang berkarakter kaku atau sombong:** Jika watak tokoh dalam cerita memang seorang pejabat birokratis atau akademisi yang gemar berpidato klise, pola formal di dalam dialog tokoh tersebut adalah alat karakterisasi, bukan kesalahan skill.
- **Narator orang pertama yang reflektif:** Satu kalimat batin singkat sah muncul bila menyatu dengan suara khas tokoh, bukan khotbah moral umum di penutup bab.

---

## Bagian 7: Daftar Periksa Verifikasi Cepat (Checklist)

Jawab **Ya** atau **Tidak** sebelum adegan atau dialog fiksi dinyatakan lolos `[Asumsi]`:

1. Apakah adegan bebas dari nama dan diksi klise LLM (*Elara*, *Kael*, *berkilau lembut*, *permadani cahaya*, *keheningan menyelimuti*)? (Ya/Tidak)
2. Apakah emosi tokoh ditunjukkan lewat aksi fisik, benda, atau gestur, bukan ekor klausa partisipial (*"...menyadari betapa..."*)? (Ya/Tidak)
3. Apakah narasi bebas dari kontras melodramatis *"bukan sekadar X, melainkan Y"*? (Ya/Tidak)
4. Apakah dialog tokoh memiliki subteks dan suara berbeda antartokoh (tidak seragam sopan seperti chatbot)? (Ya/Tidak)
5. Apakah pembuka adegan langsung masuk ke situasi konkret tanpa klise cuaca yang mencerminkan emosi tokoh? (Ya/Tidak)
6. Apakah akhir adegan berhenti pada tindakan atau dialog tajam, bukan rangkuman tema (*"Pada akhirnya ia menyadari..."*)? (Ya/Tidak)
7. Apakah ritme panjang kalimat berubah mengikuti naik-turunnya ketegangan adegan? (Ya/Tidak)
8. Apakah penggunaan *em-dash* (`—`) dibatasi hanya untuk interupsi dialog atau jeda yang benar-benar perlu? (Ya/Tidak)
