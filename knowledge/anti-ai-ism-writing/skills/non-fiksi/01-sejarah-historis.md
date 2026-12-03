---
name: 01-sejarah-historis
category: non-fiksi
modes: [write_edit, audit]
language: id
version: "1.0"
description: "Skill khusus penulisan dan audit teks sejarah, kronik, dan historiografi populer berbahasa Indonesia agar bebas dari dramatisasi klise, anakronisme retoris, dan pola AI-ism. Aktif untuk narasi sejarah dan esai historis; tidak aktif untuk biografi personal, reportase berita terkini, atau fiksi berlatar sejarah."
---

# Skill Non-Fiksi 01: Sejarah & Historiografi Populer

## Bagian 1: Identitas, Ruang Lingkup, & Batas Pakai

Skill ini membantu penulis dan editor memproduksi serta mengaudit tulisan sejarah berbahasa Indonesia yang berpijak pada kronologi, kausalitas, dan bukti arsip, bukan dramatisasi kosong khas LLM.
1. **Mode 1 (Menulis & Menyunting Natural):** Menulis ulang atau menyusun narasi sejarah, kronik peristiwa, dan historiografi populer dengan prosa jernih, akurat secara kronologis, dan bebas klise puitis.
2. **Mode 2 (Audit Teks Berbasis 5 Kategori Taksonomi):** Menandai pola *AI-ism* pada draf sejarah, terutama hiperbola signifikansi, konstruksi *not-X-but-Y*, dan penutup moralistik.

**Konteks penggunaan tepat:**
- Artikel sejarah populer, kronik lembaga/kota, bab buku historiografi umum, dan ulasan peristiwa masa lampau berbasis sumber.
- Pembersihan draf sejarah bantuan LLM yang cenderung melebih-lebihkan warisan sejarah (*legacy*) atau menyamaratakan konteks zaman.

**Bukan cakupan skill ini (Batas Pakai):**
- Fiksi sejarah yang mengutamakan adegan imajinatif dan dialog rekaan (gunakan skill narasi).
- Biografi mendalam satu tokoh dengan fokus psikologis/personal (gunakan skill biografi & memoar).
- Verifikasi kebenaran arsip primer di luar teks input atau vonis detektor biner AI-vs-manusia (detektor otomatis rentan bias *false positive* 61,22% pada non-native dan rapuh terhadap parafrase; Liang et al., 2023; Krishna et al., 2023).

---

## Bagian 2: Pemetaan 5 Kategori Taksonomi Riset pada Genre Sejarah

1. **K1: Leksikal (`[K1:Leksikal]`):**
   - *Wujud di teks sejarah:* Penggunaan berlebihan kata dramatis serapan seperti *"permadani sejarah"* (*tapestry of history*), *"titik balik pivotal"*, *"bukti nyata (testament) ketangguhan"*, *"menggarisbawahi warisan abadi"*, dan *"menyelami lorong waktu"*.
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan kosakata gaya dan puitis LLM: *delves* (28,0x), *underscores* (13,8x) (Kobak et al., 2025), *pivotal* dan *realm* (Liang et al., 2024), serta *tapestry* (155x) (Reinhart et al., *PNAS* 2025). Belum ada korpus kuantitatif khusus teks sejarah bahasa Indonesia `[Belum terverifikasi di sumber]`.

2. **K2: Struktur Kalimat (`[K2:Struktur-Kalimat]`):**
   - *Wujud di teks sejarah:* Pengulangan pola *"Peristiwa ini bukan sekadar konflik dagang, melainkan benturan peradaban"*, ekor klausa partisipial yang memaksakan makna teleologis (*"...sehingga membentuk fondasi Indonesia modern"*), nominalisasi padat, dan kalimat pasif tanpa pelaku sejarah yang jelas.
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan *present participial clauses* (+527%), nominalisasi (+214%) (Reinhart et al., *PNAS* 2025), dan *not-X-but-Y* (>1.000x; Paech et al., ICLR 2026); **sekunder** pada kalimat pasif kaku Indonesia (Mahendradita, 2025).

3. **K3: Retorika & Transisi (`[K3:Retorika-Transisi]`):**
   - *Wujud di teks sejarah:* Pembuka sapu jagat (*"Sepanjang sejarah peradaban manusia..."*), penanda metawacana (*"Penting untuk dipahami bahwa..."*), dan penutup moralistik seragam (*"Pada akhirnya, kisah ini mengingatkan kita bahwa..."*).
   - *Rujukan bukti riset:* **Empiris parsial** pada repetisi pembuka dan ritme paragraf (SlopBench, 2026) serta eksposisi klise (Chakrabarty et al., CHI 2025); **sekunder** pada pola penekanan warisan/signifikansi berlebih (Wikipedia AISIGNS).

4. **K4: Nada & Sikap (`[K4:Nada-Sikap]`):**
   - *Wujud di teks sejarah:* Nada terlalu mengagungkan atau sebaliknya terlalu netral secara artifisial (*"Di satu sisi kebijakan kolonial menindas, namun di sisi lain membangun infrastruktur..."*) tanpa menimbang bobot bukti historiografi, serta normalisasi suara sejarawan menjadi datar.
   - *Rujukan bukti riset:* **Empiris kuat** pada *sycophancy* (Sharma et al., ICLR 2024); **empiris parsial** pada normalisasi suara penulis (van Nuenen, 2026) dan ketidaktepatan nuansa budaya Indonesia (IndoSafety, EMNLP 2025).

5. **K5: Format & Tanda Baca (`[K5:Format-Tanda-Baca]`):**
   - *Wujud di teks sejarah:* Memecah kronik naratif menjadi daftar poin berfrasa tebal (**Latar Belakang:**, **Dampak:**, **Warisan:**) dan menjejali kalimat dengan *em-dash* (`—`) di tempat koma atau anak kalimat biasa.
   - *Rujukan bukti riset:* **Empiris parsial** pada elaborasi tanda baca (van Nuenen, 2026); **observasi komunitas** (Wikipedia AISIGNS; Assamad, 2025).

---

## Bagian 3: Mode 1: Panduan Menulis & Menyunting Natural

### Aturan Operasional Terukur
1. **Ganti klaim signifikansi abstrak dengan fakta tanggal, tempat, dan pelaku `[Asumsi]`:** Hapus frasa *"momen pivotal"* atau *"mengubah arah sejarah"* lalu ganti dengan perubahan konkret yang terjadi setelah peristiwa itu.
2. **Aktifkan pelaku sejarah:** Hindari kalimat pasif tanpa agen (*"Peraturan tersebut diterapkan..."*) jika pelaku historisnya diketahui; sebutkan siapa yang mengeluarkan kebijakan atau mengambil keputusan.
3. **Tolak teleologi di ekor kalimat:** Jangan mengakhiri setiap paragraf sejarah abad ke-17 atau ke-19 dengan ekor partisipial *"...sehingga meletakkan dasar bagi..."* yang memaksakan hubungan langsung ke masa kini.
4. **Tulis kronik dalam prosa mengalir, bukan daftar poin berlabel tebal `[Asumsi]`:** Gunakan daftar kronologi hanya untuk tabel lini masa terpisah, bukan menggantikan alur sebab-akibat.
5. **Gunakan *style exemplars* positif dan eksplorasi pembuka (*Verbalized Sampling*):** Uji 2-3 alternatif kalimat pembuka berbasis peristiwa konkret agar terhindar dari homogenisasi (Zhang et al., 2025; Reif et al., 2022).

### Tabel Padanan Pola Robotic/Kalke ke Penulisan Sejarah Natural

*Catatan: Padanan spesifik bahasa Indonesia di bawah ini bersifat operasional `[Asumsi]`.*

| No | Pola/Frasa Robotic atau Kalke | Kategori | Alternatif Bahasa Indonesia Natural |
| :--- | :--- | :--- | :--- |
| 1 | "Sepanjang sejarah peradaban manusia, rempah selalu memainkan peran vital..." | `[K3:Retorika-Transisi]` | "Pada awal abad ke-16, cengkih dari Maluku dijual berkali-kali lipat di pelabuhan Eropa." |
| 2 | "Peristiwa ini bukan sekadar kongres pemuda, melainkan kelahiran kesadaran bangsa." | `[K2:Struktur-Kalimat]` | "Kongres di Batavia pada Oktober 1928 itu menyatukan organisasi pemuda daerah dalam satu ikrar politik." |
| 3 | "Permadani rumit (intricate tapestry) kekuasaan di Nusantara..." | `[K1:Leksikal]` | "Peta persaingan dagang dan aliansi kerajaan di Nusantara..." |
| 4 | "...sehingga menyoroti pentingnya jalur laut dalam geopolitik masa itu." | `[K2:Struktur-Kalimat]` | "Fakta ini menjelaskan mengapa penguasaan selat dagang menjadi rebutan utama." |
| 5 | "Monumen ini menjadi bukti nyata (testament) ketangguhan masyarakat..." | `[K1:Leksikal]` | "Bangunan itu masih berdiri sejak 1890 dan dipakai warga hingga kini." |
| 6 | "Mari kita selami lebih dalam latar belakang perjanjian tersebut." | `[K1:Leksikal]` | "Untuk memahami isi perjanjian itu, kita perlu melihat posisi kedua pihak pada 1824." |
| 7 | "Penting untuk dicatat bahwa sistem tanam paksa menimbulkan korban besar." | `[K3:Retorika-Transisi]` | "Sistem tanam paksa memicu gagal panen dan kelaparan di sejumlah keresidenan Jawa." |
| 8 | "Di satu sisi kolonialisme memeras rakyat, namun di sisi lain juga membuka jalan raya." | `[K4:Nada-Sikap]` | "Pemerintah kolonial membangun jalan raya untuk mempercepat angkut hasil bumi dan pergerakan pasukan, dengan kerja paksa penduduk setempat." |
| 9 | "Pada akhirnya, peristiwa ini mengingatkan kita akan nilai persatuan di masa kini." | `[K3:Retorika-Transisi]` | Tutup dengan dampak historis langsung pada dekade berikutnya, bukan petuah moral umum. |
| 10 | "Kebijakan tersebut—yang memicu perlawanan sengit—diterapkan oleh pemerintah kolonial." | `[K5:Format-Tanda-Baca]` | "Pemerintah kolonial menerapkan kebijakan itu meski langsung memicu perlawanan bersenjata." |
| 11 | "**Penyebab:** Pajak tinggi. **Akibat:** Pemberontakan meluas." | `[K5:Format-Tanda-Baca]` | "Kenaikan pajak tanah pada tahun yang sama memicu pemberontakan petani di tiga kabupaten." |

---

## Bagian 4: Mode 2: Panduan Audit Teks

### Prosedur Audit Bernomor
1. **Periksa alur kronologi dan kejelasan pelaku sejarah** pada seluruh teks.
2. **Tandai seluruh kemunculan pola `K1` sampai `K5`** secara langsung pada teks input, dengan perhatian khusus pada hiperbola signifikansi (`K1`), ekor partisipial teleologis (`K2`), penutup moralistik (`K3`), dan *both-sidesism* anakronistik (`K4`).
3. **Verifikasi apakah ada daftar poin berfrasa tebal** yang memecah alur sebab-akibat narasi (`K5`).
4. **Tentukan tingkat keparahan per kategori** memakai rubrik operasional di bawah ini.
5. **Susun laporan audit** lengkap dengan pengganti positif berbasis fakta konkret.

### Rubrik Tingkat Keparahan per Kategori `[Asumsi]`
- **Ringan (1):** 1 temuan terisolasi tanpa mengaburkan kronologi atau pelaku sejarah.
- **Sedang (2):** 2-3 temuan dalam satu bagian, mulai terasa seperti ringkasan ensiklopedia generik.
- **Berat (3):** >3 temuan, dipenuhi hiperbola warisan, *both-sidesism* yang menyamarkan relasi kuasa historis, atau penutup moralistik berulang.

### Sintaks Penandaan Langsung
`[K1:Leksikal]`, `[K2:Struktur-Kalimat]`, `[K3:Retorika-Transisi]`, `[K4:Nada-Sikap]`, `[K5:Format-Tanda-Baca]`.

### Template Laporan Audit Siap Pakai

```markdown
### Laporan Audit Teks Sejarah & Historiografi
- **Topik & Periode Teks:** <topik sejarah & rentang waktu>
- **Temuan per Kategori:**
  - K1 (Leksikal): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K2 (Struktur Kalimat): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K3 (Retorika & Transisi): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K4 (Nada & Sikap): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K5 (Format & Tanda Baca): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
- **Teks Bertanda:** <teks dengan tag [K1:...] s.d. [K5:...]>
- **Prioritas Perbaikan:**
  1. <pola> -> <revisi konkret berbasis pelaku/kronologi>
```

---

## Bagian 5: Contoh Sebelum & Sesudah Realistis (Bahasa Indonesia)

### Contoh 1: Jalur Rempah Maluku Abad ke-16

**(a) Teks Awal Robotic:**
Sepanjang sejarah perdagangan dunia, Kepulauan Maluku menempati posisi yang sangat pivotal. Kedatangan armada Portugis pada awal abad ke-16 bukan sekadar ekspedisi niaga, melainkan awal dari permadani rumit perebutan kekuasaan di Nusantara. Penting untuk dicatat bahwa monopoli cengkih—yang dipaksakan melalui benteng-benteng militer—memicu konflik berkepanjangan dengan Kesultanan Ternate, sehingga menyoroti pentingnya kendali maritim pada era tersebut.

Secara keseluruhan, dinamika perdagangan rempah ini menjadi bukti nyata betapa berharganya komoditas Nusantara di mata dunia.

**(b) Hasil Audit Bertanda Taksonomi:**
Sepanjang sejarah perdagangan dunia `[K3:Retorika-Transisi]`, Kepulauan Maluku menempati posisi yang sangat pivotal `[K1:Leksikal]`. Kedatangan armada Portugis pada awal abad ke-16 bukan sekadar ekspedisi niaga, melainkan awal dari permadani rumit `[K2:Struktur-Kalimat]` `[K1:Leksikal]` perebutan kekuasaan di Nusantara. Penting untuk dicatat bahwa `[K3:Retorika-Transisi]` monopoli cengkih—yang dipaksakan melalui benteng-benteng militer— `[K5:Format-Tanda-Baca]` memicu konflik berkepanjangan dengan Kesultanan Ternate, sehingga menyoroti pentingnya `[K2:Struktur-Kalimat]` kendali maritim pada era tersebut.

Secara keseluruhan `[K3:Retorika-Transisi]`, dinamika perdagangan rempah ini menjadi bukti nyata `[K1:Leksikal]` betapa berharganya komoditas Nusantara di mata dunia.

**(c) Teks Hasil Suntingan Natural:**
Ketika armada Portugis tiba di Maluku pada 1512, cengkih hanya tumbuh di segelintir pulau kecil di sekitar Ternate dan Tidore. Pada awalnya, Kesultanan Ternate menyambut Portugis sebagai mitra dagang sekaligus sekutu untuk mengimbangi Tidore.

Hubungan itu retak setelah Portugis membangun benteng dan memaksa penjualan cengkih secara tunggal dengan harga rendah. Ketegangan memuncak lewat pembunuhan Sultan Hairun pada 1570, yang mendorong Sultan Baabullah mengepung benteng Portugis hingga mereka terusir dari Ternate lima tahun kemudian.

---

### Contoh 2: Pembangunan Jalur Kereta Api di Jawa Abad ke-19

**(a) Teks Awal Robotic:**
Mari kita selami lebih dalam sejarah transportasi kolonial di Pulau Jawa. Jalur kereta api pertama yang dibangun oleh Nederlandsch-Indische Spoorweg Maatschappij (NIS) bukan hanya proyek rekayasa sipil, tetapi juga transformasi lanskap ekonomi lokal. Di satu sisi jalur ini dibangun untuk mempermudah pengangkutan hasil perkebunan kolonial, namun di sisi lain juga membuka konektivitas antarkota bagi penduduk. Berikut ringkasannya:
- **Rute Awal:** Semarang menuju Tanggung pada 1867.
- **Dampak Utama:** Mempercepat distribusi gula dan kopi ke pelabuhan.

Pada akhirnya, jejak rel tersebut mengingatkan kita akan kompleksitas pembangunan di masa kolonial.

**(b) Hasil Audit Bertanda Taksonomi:**
Mari kita selami lebih dalam `[K1:Leksikal]` sejarah transportasi kolonial di Pulau Jawa. Jalur kereta api pertama yang dibangun oleh Nederlandsch-Indische Spoorweg Maatschappij (NIS) `[K2:Struktur-Kalimat]` bukan hanya proyek rekayasa sipil, tetapi juga transformasi `[K2:Struktur-Kalimat]` lanskap `[K1:Leksikal]` ekonomi lokal. Di satu sisi jalur ini dibangun untuk mempermudah pengangkutan hasil perkebunan kolonial, namun di sisi lain juga membuka konektivitas antarkota bagi penduduk. `[K4:Nada-Sikap]` Berikut ringkasannya:
- **Rute Awal:** Semarang menuju Tanggung pada 1867. `[K5:Format-Tanda-Baca]`
- **Dampak Utama:** Mempercepat distribusi gula dan kopi ke pelabuhan. `[K5:Format-Tanda-Baca]`

Pada akhirnya `[K3:Retorika-Transisi]`, jejak rel tersebut mengingatkan kita akan kompleksitas pembangunan di masa kolonial `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Pada Agustus 1867, Nederlandsch-Indische Spoorweg Maatschappij (NIS) membuka jalur kereta api pertama di Hindia Belanda sepanjang 25 kilometer dari Semarang ke Tanggung. Proyek swasta ini lahir dari keluhan pengusaha perkebunan di pedalaman Jawa Tengah yang biaya angkut gula dan kopinya membengkak saat musim hujan merusak jalan darat.

Begitu jalur terhubung hingga Vorstenlanden (Surakarta dan Yogyakarta), waktu kirim komoditas ekspor ke pelabuhan Semarang menyusut dari hitungan hari menjadi beberapa jam. Penduduk lokal memang ikut menumpang kereta untuk bepergian, tetapi arah rel, tarif, dan stasiun dirancang terutama mengikuti kepentingan ekspor perkebunan.

---

### Contoh 3: Kongres Pemuda Kedua 1928

**(a) Teks Awal Robotic:**
Di tengah gelombang kesadaran nasional pada dekade 1920-an, Kongres Pemuda Kedua digelar di Batavia dengan semangat persatuan, keberanian, dan visi masa depan. Kongres ini menggarisbawahi komitmen para pemuda lintas daerah untuk melampaui batas kedaerahan—suatu langkah luar biasa pada zamannya—sekaligus melahirkan ikrar Sumpah Pemuda yang abadi. Hal ini menjadi fondasi krusial bagi perjuangan kemerdekaan Indonesia di masa mendatang.

**(b) Hasil Audit Bertanda Taksonomi:**
Di tengah gelombang kesadaran nasional pada dekade 1920-an `[K3:Retorika-Transisi]`, Kongres Pemuda Kedua digelar di Batavia dengan semangat persatuan, keberanian, dan visi masa depan `[K2:Struktur-Kalimat]`. Kongres ini menggarisbawahi `[K1:Leksikal]` komitmen para pemuda lintas daerah untuk melampaui batas kedaerahan—suatu langkah luar biasa pada zamannya— `[K5:Format-Tanda-Baca]` sekaligus melahirkan `[K2:Struktur-Kalimat]` ikrar Sumpah Pemuda yang abadi. Hal ini menjadi fondasi krusial `[K1:Leksikal]` bagi perjuangan kemerdekaan Indonesia di masa mendatang `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Selama dua hari pada 27-28 Oktober 1928, perwakilan organisasi pemuda seperti Jong Java, Jong Sumatranen Bond, dan Jong Celebes berkumpul di tiga gedung berbeda di Batavia. Di bawah pengawasan ketat polisi kolonial Hindia Belanda, peserta rapat bahkan dilarang melafalkan kata "merdeka" secara terbuka.

Menjelang penutupan rapat di Jalan Kramat Raya 106, panitia membacakan tiga butir keputusan yang dirumuskan Mohammad Yamin: satu tanah air, satu bangsa, dan menjunjung bahasa persatuan, bahasa Indonesia. Sejak malam itu, gagasan persatuan lintas daerah mulai menggantikan kerangka organisasi yang sebelumnya terpecah berdasarkan suku.

---

## Bagian 6: Edge Cases & Pengecualian Genre

- **Kutipan arsip atau pidato historis asli:** Jika sumber primer sejarah sendiri menggunakan gaya retoris atau metafora megah, pertahankan apa adanya di dalam tanda kutip tanpa menandainya sebagai `[K1:Leksikal]`.
- **Tabel lini masa terpisah:** Daftar kronologi bertanggal sah disajikan dalam bentuk poin atau tabel sebagai pelengkap di luar prosa utama, bukan menggantikan analisis sebab-akibat.
- **Pernyataan ketidakpastian sumber arsip:** Menyatakan batas bukti (*"Belum ada catatan pajak yang memastikan jumlah penduduk desa itu pada 1830"*) adalah disiplin historiografi yang baik, bukan `[K4:Nada-Sikap]` *hedging* artifisial.

---

## Bagian 7: Daftar Periksa Verifikasi Cepat (Checklist)

Jawab **Ya** atau **Tidak** sebelum teks sejarah dinyatakan lolos `[Asumsi]`:

1. Apakah paragraf pembuka langsung menempatkan pembaca pada waktu, tempat, dan peristiwa konkret tanpa klise *"Sepanjang sejarah..."*? (Ya/Tidak)
2. Apakah pelaku sejarah (tokoh, lembaga, kelompok) disebut secara jelas dalam kalimat aktif? (Ya/Tidak)
3. Apakah hiperbola warisan (*pivotal*, *abadi*, *permadani sejarah*, *bukti nyata*) sudah diganti dengan dampak historis terukur? (Ya/Tidak)
4. Apakah ekor klausa partisipial yang memaksakan kesimpulan ke masa kini sudah dipecah? (Ya/Tidak)
5. Apakah teks bebas dari pola *"bukan sekadar X, melainkan Y"* yang berulang? (Ya/Tidak)
6. Apakah keseimbangan argumen bertumpu pada bukti sejarah, bukan *both-sidesism* artifisial? (Ya/Tidak)
7. Apakah penutup teks berhenti pada konsekuensi historis nyata tanpa petuah moral umum (*"mengingatkan kita..."*)? (Ya/Tidak)
8. Apakah alur sebab-akibat disajikan dalam prosa mengalir tanpa daftar poin berfrasa tebal dan *em-dash* berlebihan? (Ya/Tidak)
