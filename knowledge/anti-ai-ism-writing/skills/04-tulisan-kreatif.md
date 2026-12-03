---
name: 04-tulisan-kreatif
category: kreatif
modes: [write_edit, audit]
language: id
version: "1.0"
description: "Skill khusus penulisan dan audit karya kreatif non-konvensional berbahasa Indonesia (prosa liris, cerpen eksperimental, worldbuilding/lore, dan monolog atau naskah panggung) agar bebas dari metafora klise, homogenisasi ide, dan pola AI-ism. Aktif untuk eksplorasi gaya dan pembangunan dunia; tidak aktif untuk fiksi berplot standar atau artikel non-fiksi."
---

# Skill 04: Tulisan Kreatif (Prosa Liris, Eksperimental, Worldbuilding, & Monolog)

## Bagian 1: Identitas, Ruang Lingkup, & Batas Pakai

Tugas kreatif adalah ranah yang paling parah terkena dampak *mode collapse* akibat *preference tuning*. Studi O'Mahony et al. (ICLR 2024) membuktikan bahwa penurunan keragaman terbesar pasca-DPO terjadi pada tugas kreatif, sementara Doshi & Hauser (*Science Advances* 2024) serta Anderson et al. (CHI/C&C 2024) menunjukkan bahwa bantuan LLM menyeragamkan ideasi dan menaikkan kemiripan antar-karya sebesar **+8,9% hingga +10,7%**.
1. **Mode 1 (Menulis & Menyunting Natural):** Menghasilkan atau menyunting prosa liris, cerpen eksperimental, teks *worldbuilding/lore*, dan monolog/naskah dalam bahasa Indonesia dengan citraan segar, ritme musikal yang disengaja, dan bebas klise *purple prose* khas LLM.
2. **Mode 2 (Audit Teks Berbasis 5 Kategori Taksonomi):** Mengaudit teks kreatif untuk menandai metafora plastik (*permadani*, *simfoni*, *berkilau*), nama klise *worldbuilding*, struktur retoris seragam, dan penutup sok-filosofis.

**Konteks penggunaan tepat:**
- Prosa liris, cerpen eksperimental/non-linear, kitab *lore* dan *worldbuilding* fantasi/fiksi ilmiah, serta monolog teater atau naskah narasi audio/video.
- Mencegah jebakan *typicality bias* penilai manusia yang mendorong LLM selalu memilih citraan paling aman dan paling sering dipakai (Zhang et al., 2025).

**Bukan cakupan skill ini (Batas Pakai):**
- Fiksi naratif berplot konvensional dan dialog antartokoh panjang (gunakan skill narasi).
- Artikel opini, esai kritis, atau biografi tokoh nyata (gunakan skill non-fiksi terkait).
- Vonis detektor biner AI-vs-manusia (detektor otomatis rentan bias *false positive* 61,22% pada non-native; Liang et al., 2023).

---

## Bagian 2: Pemetaan 5 Kategori Taksonomi Riset pada Genre Tulisan Kreatif

1. **K1: Leksikal (`[K1:Leksikal]`):**
   - *Wujud di tulisan kreatif:* Banjir kata "berbunga" seragam dan nama fantasi generik (*Elara*, *Kael*, *Lyra*, *Silas*; *permadani takdir*, *simfoni bayangan*, *bisikan abadi*, *cahaya berkilau/shimmered*, *alam/realm yang rumit*).
   - *Rujukan bukti riset:* **Empiris kuat** pada EQ-Bench Slop Score & Paech et al. (ICLR 2026) (*Elara* >30.000x, *shimmered* >2.000x), Reinhart et al. (*PNAS* 2025) (*tapestry* 155x, *camaraderie* 162x), dan Liang et al. (2024) (*realm*, *intricate*). Data frekuensi klise sastra/lore bahasa Indonesia masih `[Belum terverifikasi di sumber]`.

2. **K2: Struktur Kalimat (`[K2:Struktur-Kalimat]`):**
   - *Wujud di tulisan kreatif:* Pengulangan formula *"Kota ini bukan sekadar pelabuhan, melainkan jantung dunia yang berdetak"*, tiga serangkai kata sifat puitis (*"kuno, misterius, dan memikat"*), serta ekor klausa partisipial yang menjelaskan simbolisme sendiri (*"...menandakan rapuhnya ambisi manusia"*).
   - *Rujukan bukti riset:* **Empiris kuat** pada *present participial clauses* (+527%) (Reinhart et al., *PNAS* 2025) dan *not-X-but-Y* (>1.000x; Paech et al., ICLR 2026); **sekunder** pada *rule of three* (Wikipedia AISIGNS).

3. **K3: Retorika & Transisi (`[K3:Retorika-Transisi]`):**
   - *Wujud di tulisan kreatif:* Pembuka mitologi generik (*"Sejak fajar waktu..."*, *"Di sebuah dunia di mana..."*) dan penutup sok-filosofis (*"Karena pada akhirnya, cahaya dan kegelapan selalu menari bersama"*).
   - *Rujukan bukti riset:* **Empiris parsial** pada kegagalan orisinalitas TTCW (Chakrabarty et al., CHI 2024: lulus 3-10x lebih sedikit tes) dan eksposisi klise (Chakrabarty et al., CHI 2025).

4. **K4: Nada & Sikap (`[K4:Nada-Sikap]`):**
   - *Wujud di tulisan kreatif:* Nada megah artifisial yang datar dari awal sampai akhir (seluruh *lore* atau monolog terdengar seperti *trailer* film generik), serta hilangnya kekhasan suara penutur/persona lokal akibat normalisasi suara.
   - *Rujukan bukti riset:* **Empiris parsial** pada normalisasi suara (van Nuenen, 2026) dan kebutuhan suntingan manual untuk konteks budaya lokal Indonesia (IndoSafety, EMNLP 2025).

5. **K5: Format & Tanda Baca (`[K5:Format-Tanda-Baca]`):**
   - *Wujud di tulisan kreatif:* Memakai *em-dash* (`—`) di hampir setiap baris liris atau monolog sebagai satu-satunya penanda jeda, serta menyusun catatan *worldbuilding* dengan daftar poin berfrasa tebal yang dingin seperti spesifikasi produk (**Geografi:**, **Budaya:**, **Konflik:**).
   - *Rujukan bukti riset:* **Empiris parsial** pada elaborasi tanda baca (van Nuenen, 2026) dan kenaikan *em-dash* pasca-FTPO (Thoughtworks, 2026 [Sekunder]); **observasi komunitas** (Assamad, 2025; Wikipedia AISIGNS).

---

## Bagian 3: Mode 1: Panduan Menulis & Menyunting Natural

### Aturan Operasional Terukur
1. **Terapkan *Verbalized Sampling* untuk memecah klise metafora:** Untuk setiap metafora inti, nama tempat, atau citraan utama, buat 3-5 kandidat dari ranah indrawi berbeda, lalu buang 2 kandidat pertama yang paling mudah ditebak. Riset Zhang et al. (2025) membuktikan eksplorasi kandidat menaikkan keragaman penulisan kreatif **1,6-2,1x** dan memulihkan **66,8%** keragaman model dasar.
2. **Buang pilihan kata teratas yang generik (prinsip konseptual *XTC*):** Saat sebuah kata sifat puitis langsung muncul di kepala (*abadi*, *gemerlap*, *kelam*, *megah*), ganti dengan detail material (karat, garam, jelaga, retak kapur, bau belerang). Di level *decoding*, menyingkirkan pilihan teratas terbukti disukai **62,3%** penilai kreativitas manusia (Weidmann et al., NeurIPS 2026).
3. **Bangun *worldbuilding* dari aturan hidup sehari-hari, bukan kata sifat epik `[Asumsi]`:** Alih-alih menyebut sebuah kerajaan *"kuno, kuat, dan penuh misteri"*, jelaskan apa yang mereka pakai sebagai mata uang, pajak apa yang paling dibenci warga, atau bagaimana mereka menyimpan air tawar.
4. **Biarkan metafora bekerja tanpa diterjemahkan di akhir kalimat:** Hapus ekor penjelas makna (*"...yang melambangkan kefanaan hidup"*).
5. **Uji ritme monolog dan prosa liris dengan dibaca lantang `[Asumsi]`:** Pastikan jeda napas berasal dari panjang klausa, titik, dan koma yang bervariasi, bukan tumpukan *em-dash*.

### Tabel Padanan Pola Robotic/Kalke ke Tulisan Kreatif Natural

*Catatan: Padanan bahasa Indonesia di bawah ini bersifat operasional `[Asumsi]`.*

| No | Pola/Frasa Robotic atau Kalke | Kategori | Alternatif Bahasa Indonesia Natural |
| :--- | :--- | :--- | :--- |
| 1 | "Sejak fajar waktu, kerajaan itu berdiri sebagai mercusuar harapan." | `[K3:Retorika-Transisi]` | "Tiga ratus tahun sebelum jembatan batu itu runtuh, para penambang garam sudah memungut bea di muara." |
| 2 | "Kota ini bukan sekadar pelabuhan dagang, melainkan permadani rumit budaya dan takdir." | `[K2:Struktur-Kalimat]` | "Di dermaga selatan, kapal kayu dari tujuh pulau bertukar rempah, besi tua, dan cerita pelaut yang jarang sepakat." |
| 3 | "Cahaya bulan berkilau lembut menari di atas ombak yang berbisik." | `[K1:Leksikal]` | "Air pasang meninggalkan garis buih pucat di tiang dermaga yang berlumut." |
| 4 | "Elara menatap alam (realm) bayangan yang kuno, dingin, dan memikat." | `[K1:Leksikal]` | Gunakan fonetik nama asli dunia cerita & detail fisik: "Rana mencium bau abu basah dari balik tembok batu hitam itu." |
| 5 | "...sehingga menandakan rapuhnya batas antara cahaya dan kegelapan." | `[K2:Struktur-Kalimat]` | Hapus tafsiran simbolisnya; biarkan citraan konkret menutup paragraf. |
| 6 | "Simfoni angin dan ombak menggema dalam keheningan yang mendalam." | `[K1:Leksikal]` | "Angin barat menggesek kawat penyangga menara sampai berbunyi seperti senar kendur." |
| 7 | "Pada akhirnya, setiap jiwa akan menemukan jalannya pulang menuju keabadian." | `[K3:Retorika-Transisi]` | Tutup pada objek/tindakan panggung yang konkret: "Lampu minyak di meja tinggal setetes; besok pagi aku harus meminjam lagi ke dermaga." |
| 8 | "Aku berdiri di sini—di tepi jurang waktu—menunggu jawaban yang tak kunjung datang." | `[K5:Format-Tanda-Baca]` | "Aku sudah tiga musim jaga di menara ini. Kapal yang kutunggu tidak pernah muncul di garis kabut." |
| 9 | "**Sejarah:** Berusia seribu tahun. **Sihir:** Berasal dari bintang. **Konflik:** Perebutan takhta." | `[K5:Format-Tanda-Baca]` | Tulis sebagai catatan arsip dunia cerita atau prosa naratif yang memperlihatkan implikasi sosial dari sistem sihirnya. |
| 10 | "Rasa kebersamaan (camaraderie) para penjaga gerbang menjadi bukti nyata kesetiaan mereka." | `[K1:Leksikal]` | "Setiap pergantian jaga tengah malam, mereka selalu menyisakan separuh roti jagung di atas tungku batu." |

---

## Bagian 4: Mode 2: Panduan Audit Teks

### Prosedur Audit Bernomor
1. **Uji kesegaran citraan dan keunikan dunia/suara:** Cek apakah teks bisa ditempelkan ke cerita fantasi/prosa mana pun tanpa terasa aneh (tanda homogenisasi tinggi).
2. **Tandai seluruh pola `K1` sampai `K5`** langsung pada teks input, dengan perhatian khusus pada klise *purple prose* & nama LLM (`K1`), kontras *not-X-but-Y* & tiga serangkai sifat (`K2`), dan penutup sok-filosofis (`K3`).
3. **Evaluasi konsistensi suara persona (`K4`)** pada monolog/liris dan variasi tanda baca (`K5`).
4. **Tetapkan tingkat keparahan per kategori** dan tawarkan minimal 2 alternatif citraan konkret untuk setiap klise utama.

### Rubrik Tingkat Keparahan per Kategori `[Asumsi]`
- **Ringan (1):** 1 klise terisolasi; suara liris/persona dan detail dunia tetap segar serta khas.
- **Sedang (2):** 2-3 pola klise yang membuat prosa terdengar seperti *trailer* fantasi generik.
- **Berat (3):** >3 pola, metafora berulang (*permadani*, *simfoni*, *berkilau*), penutup filosofis klise, atau *worldbuilding* tanpa detail kehidupan material.

### Sintaks Penandaan Langsung
`[K1:Leksikal]`, `[K2:Struktur-Kalimat]`, `[K3:Retorika-Transisi]`, `[K4:Nada-Sikap]`, `[K5:Format-Tanda-Baca]`.

### Template Laporan Audit Siap Pakai

```markdown
### Laporan Audit Tulisan Kreatif
- **Sub-genre:** <prosa liris / cerpen eksperimental / worldbuilding / monolog>
- **Temuan per Kategori:**
  - K1 (Leksikal): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K2 (Struktur Kalimat): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K3 (Retorika & Transisi): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K4 (Nada & Sikap): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K5 (Format & Tanda Baca): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
- **Teks Bertanda:** <teks dengan tag [K1:...] s.d. [K5:...]>
- **Prioritas Perbaikan:**
  1. <pola> -> <alternatif citraan material/konkret>
```

---

## Bagian 5: Contoh Sebelum & Sesudah Realistis (Bahasa Indonesia)

### Contoh 1: Catatan *Worldbuilding* Kota Pelabuhan Kuno

**(a) Teks Awal Robotic:**
Sejak fajar waktu, Kota Pelabuhan Tira berdiri sebagai mercusuar perdagangan di pesisir selatan. Kota ini bukan sekadar pusat niaga biasa, melainkan permadani rumit dari budaya, ambisi, dan rahasia kuno. Berikut ciri utamanya:
- **Arsitektur:** Menara batu yang berkilau indah saat matahari terbenam.
- **Masyarakat:** Hidup dalam kebersamaan yang harmonis namun penuh intrik politik.

Pada akhirnya, Tira menjadi bukti nyata kejayaan peradaban maritim yang abadi.

**(b) Hasil Audit Bertanda Taksonomi:**
Sejak fajar waktu `[K3:Retorika-Transisi]`, Kota Pelabuhan Tira berdiri sebagai mercusuar perdagangan di pesisir selatan. Kota ini bukan sekadar pusat niaga biasa, melainkan permadani rumit `[K2:Struktur-Kalimat]` `[K1:Leksikal]` dari budaya, ambisi, dan rahasia kuno `[K2:Struktur-Kalimat]`. Berikut ciri utamanya:
- **Arsitektur:** Menara batu yang berkilau indah `[K1:Leksikal]` saat matahari terbenam. `[K5:Format-Tanda-Baca]`
- **Masyarakat:** Hidup dalam kebersamaan `[K1:Leksikal]` yang harmonis namun penuh intrik politik. `[K5:Format-Tanda-Baca]`

Pada akhirnya `[K3:Retorika-Transisi]`, Tira menjadi bukti nyata `[K1:Leksikal]` kejayaan peradaban maritim yang abadi `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Di Pelabuhan Tira, siapa pun yang memiliki sumur air tawar lebih berkuasa daripada pemilik kapal besar. Kota ini dibangun di atas karang kapur yang retak, sehingga setiap rumah menampung air hujan di bak batu bawah tanah yang dikunci rapat saat musim kemarau tiba.

Para syahbandar memungut pajak bukan dalam keping emas, melainkan dalam gentong air bersih dan kayu bakar untuk tungku mercusuar. Di pasar bawah dermaga, warga biasa masih dapat mengenali asal pelaut hanya dari warna garam yang mengerak di ujung celana mereka.

---

### Contoh 2: Prosa Liris tentang Pelabuhan Menjelang Fajar

**(a) Teks Awal Robotic:**
Di antara batas malam dan pagi, pelabuhan itu menghadirkan simfoni sunyi yang menggugah jiwa. Cahaya fajar berkilau lembut di permukaan laut—menciptakan lukisan alam yang megah, tenang, dan abadi—sehingga mengingatkan manusia akan kecilnya diri di hadapan semesta. Keheningan yang dalam menyelimuti setiap sudut dermaga tua.

**(b) Hasil Audit Bertanda Taksonomi:**
Di antara batas malam dan pagi `[K3:Retorika-Transisi]`, pelabuhan itu menghadirkan simfoni sunyi `[K1:Leksikal]` yang menggugah jiwa `[K4:Nada-Sikap]`. Cahaya fajar berkilau lembut `[K1:Leksikal]` di permukaan laut—menciptakan lukisan alam yang megah, tenang, dan abadi— `[K5:Format-Tanda-Baca]` `[K2:Struktur-Kalimat]` sehingga mengingatkan manusia akan kecilnya diri di hadapan semesta `[K2:Struktur-Kalimat]` `[K3:Retorika-Transisi]`. Keheningan yang dalam menyelimuti `[K1:Leksikal]` setiap sudut dermaga tua.

**(c) Teks Hasil Suntingan Natural:**
Sebelum langit berubah abu-abu, yang pertama bangun di dermaga selalu bau solar dan tali tambang basah. Di ujung beton yang gompal, dua bangau berdiri miring menunggu perahu kail membuang sisa umpan.

Air masih hitam seperti minyak kental. Ketika mesin perahu pertama batuk dua kali lalu menyala, permukaan teluk pecah menjadi garis-garis pendek yang memantulkan lampu warung kopi di seberang jalan.

---

### Contoh 3: Monolog Panggung Penjaga Mercusuar

**(a) Teks Awal Robotic:**
Bertahun-tahun aku menjaga menara ini—bukan sekadar menjalankan tugas, melainkan menjaga nyala harapan bagi para pelaut di lautan luas. Di satu sisi kesepian ini terasa sangat berat, namun di sisi lain aku menemukan ketenangan batin yang mendalam. Setiap malam ketika badai datang menguji, nyala lampu di atas kepalaku menjadi bukti nyata bahwa cahaya akan selalu menang melawan gelap.

**(b) Hasil Audit Bertanda Taksonomi:**
Bertahun-tahun aku menjaga menara ini—bukan sekadar menjalankan tugas, melainkan menjaga nyala harapan `[K5:Format-Tanda-Baca]` `[K2:Struktur-Kalimat]` bagi para pelaut di lautan luas. Di satu sisi kesepian ini terasa sangat berat, namun di sisi lain aku menemukan ketenangan batin yang mendalam. `[K4:Nada-Sikap]` Setiap malam ketika badai datang menguji, nyala lampu di atas kepalaku menjadi bukti nyata `[K1:Leksikal]` bahwa cahaya akan selalu menang melawan gelap `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Seratus dua belas anak tangga dari ruang tidur ke kaca lampu. Dulu aku menghitungnya supaya tidak bosan, sekarang lutut kiriku yang menghitung duluan sebelum sampai lantai tiga.

Orang-orang di kota mengira kerja di sini tenang. Mereka belum pernah mendengar suara kaca menara bergetar kena angin timur pukul dua pagi, sambil menghitung sisa minyak tanah yang jatahnya telat dikirim dua minggu. Aku tidak menjaga harapan siapa-siapa. Aku cuma memastikan kapal batu bara itu tidak menabrak karang di depan pintu rumahku.

---

## Bagian 6: Edge Cases & Pengecualian Genre

- **Pengulangan ritmis (*anafora*) yang disengaja:** Dalam prosa liris atau monolog panggung, mengulang satu frasa pembuka secara sadar untuk membangun irama musikal sah dipakai dan bukan `[K2:Struktur-Kalimat]` repetisi *slop*.
- **Teks *in-universe* bergaya arkais:** Jika catatan *worldbuilding* berupa prasasti, mantra, atau titah raja kuno di dalam cerita, bahasa yang megah atau arkais sah dipakai selama konsisten dengan budaya dunia cerita tersebut (bukan kalke Inggris).
- **Eksperimen tipografi dan fragmen kalimat:** Kalimat terpotong tanpa subjek lengkap atau jeda baris tidak biasa adalah alat sah dalam cerpen eksperimental.

---

## Bagian 7: Daftar Periksa Verifikasi Cepat (Checklist)

Jawab **Ya** atau **Tidak** sebelum karya kreatif dinyatakan lolos `[Asumsi]`:

1. Apakah teks bebas dari nama dan metafora klise LLM (*Elara*, *Kael*, *permadani*, *simfoni*, *berkilau lembut*, *mercusuar harapan*)? (Ya/Tidak)
2. Apakah detail dunia, latar, atau suasana dibangun dari benda material dan indra nyata, bukan tiga kata sifat abstrak beruntun? (Ya/Tidak)
3. Apakah teks bebas dari konstruksi *"bukan sekadar X, melainkan Y"* yang berulang? (Ya/Tidak)
4. Apakah ekor klausa partisipial yang menerjemahkan makna simbolis sendiri (*"...menandakan rapuhnya..."*) sudah dihapus? (Ya/Tidak)
5. Apakah pembuka karya langsung menghidupkan citraan atau suara persona tanpa klise *"Sejak fajar waktu..."*? (Ya/Tidak)
6. Apakah akhir karya menyisakan gema citraan konkret tanpa kalimat filosofis klise (*"Pada akhirnya, cahaya selalu menang..."*)? (Ya/Tidak)
7. Apakah suara monolog atau narator terdengar khas dan manusiawi (tidak terdengar seperti *trailer* film generik)? (Ya/Tidak)
8. Apakah variasi jeda dibangun dari panjang kalimat dan tanda baca alami tanpa banjir *em-dash* (`—`) atau daftar poin dingin? (Ya/Tidak)
