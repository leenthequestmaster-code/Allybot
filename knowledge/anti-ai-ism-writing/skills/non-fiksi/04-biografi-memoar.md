---
name: 04-biografi-memoar
category: non-fiksi
modes: [write_edit, audit]
language: id
version: "1.0"
description: "Skill khusus penulisan dan audit biografi, profil tokoh, serta memoar berbahasa Indonesia agar menjaga suara personal yang hidup, detail manusiawi konkret, dan bebas dari hagiografi klise maupun normalisasi suara khas LLM. Aktif untuk kisah hidup dan profil; tidak aktif untuk kronik sejarah makro atau fiksi rekaan."
---

# Skill Non-Fiksi 04: Biografi, Profil Tokoh, & Memoar

## Bagian 1: Identitas, Ruang Lingkup, & Batas Pakai

Biografi dan memoar kehilangan nyawanya saat suara personal penulis atau kekhasan watak tokoh diratakan oleh penyuntingan LLM. Studi van Nuenen (2026) atas 300 narasi pribadi membuktikan bahwa GPT-5.4, Claude, dan Gemini secara konsisten menormalisasi suara penulis: menurunkan pronomina orang pertama dan kontraksi percakapan sambil menaikkan panjang kata dan elaborasi tanda baca sehingga tulisan terasa berjarak.
1. **Mode 1 (Menulis & Menyunting Natural):** Menulis atau merapikan biografi, profil tokoh, dan memoar dalam bahasa Indonesia tanpa menghapus kehangatan suara personal, kontradiksi manusiawi, dan detail indrawi nyata.
2. **Mode 2 (Audit Teks Berbasis 5 Kategori Taksonomi):** Mengaudit draf biografi/memoar untuk menandai pemujaan tokoh berlebih (hagiografi), normalisasi suara, dan klise perjalanan hidup.

**Konteks penggunaan tepat:**
- Memoar pribadi, profil tokoh komunitas/seniman/ilmuwan, bab biografi populer, dan catatan otobiografis.
- Menjaga otentisitas suara penulis setelah riset menunjukkan teks hasil *post-editing* manusia pun masih berisiko menyimpan jejak stilistik LLM (arXiv:2604.24444, 2026).

**Bukan cakupan skill ini (Batas Pakai):**
- Historiografi makro tentang perang, ekonomi, atau kebijakan negara (gunakan skill sejarah & historiografi).
- Cerita pendek atau novel fiksi dengan tokoh imajiner (gunakan skill narasi).
- Penentuan status "buatan AI atau manusia" untuk audit forensik (detektor komersial mencatat *false positive* 61,22% pada non-native; Liang et al., 2023).

---

## Bagian 2: Pemetaan 5 Kategori Taksonomi Riset pada Genre Biografi & Memoar

1. **K1: Leksikal (`[K1:Leksikal]`):**
   - *Wujud di biografi/memoar:* Kata puitis seragam dan pemujaan abstrak (*"bukti nyata ketangguhan"*, *"permadani kenangan"*, *"momen pivotal dalam hidupnya"*, *"kebersamaan/camaraderie yang hangat"*, *"menyelami perjalanan batin"*).
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan kata puitis dan formal LLM: *camaraderie* (162x), *tapestry* (155x) (Reinhart et al., *PNAS* 2025), *delves* (28,0x) (Kobak et al., 2025), dan *pivotal* (Liang et al., 2024). Data kuantitatif khusus korpus memoar bahasa Indonesia masih `[Belum terverifikasi di sumber]`.

2. **K2: Struktur Kalimat (`[K2:Struktur-Kalimat]`):**
   - *Wujud di biografi/memoar:* Kontras klise (*"Ia bukan sekadar perajin kain, melainkan penjaga tradisi"*), ekor klausa partisipial yang menafsirkan emosi tokoh secara eksplisit (*"...sehingga mengajarkan saya arti ketabahan"*), dan ritme kalimat seragam yang mematikan jeda emosional.
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan *present participial clauses* (+527%), nominalisasi (+214%) (Reinhart et al., *PNAS* 2025), dan pola *not-X-but-Y* (>1.000x; Paech et al., ICLR 2026).

3. **K3: Retorika & Transisi (`[K3:Retorika-Transisi]`):**
   - *Wujud di biografi/memoar:* Pembuka klise perjalanan hidup (*"Perjalanan hidupnya penuh liku dan inspirasi..."*), penanda metawacana (*"Penting untuk diingat bahwa masa kecilnya..."*), dan penutup berupa petuah hidup seragam (*"Pada akhirnya, kisahnya mengajarkan kita bahwa kegigihan selalu membuahkan hasil"*).
   - *Rujukan bukti riset:* **Empiris parsial** pada repetisi pembuka/ritme paragraf (SlopBench, 2026) dan eksposisi berlebihan pada prosa (Chakrabarty et al., CHI 2025).

4. **K4: Nada & Sikap (`[K4:Nada-Sikap]`):**
   - *Wujud di biografi/memoar:* **Normalisasi suara** (memoar orang pertama berubah menjadi dingin, terlalu rapi, dan kehilangan kata ganti *aku/saya* yang akrab), serta nada hagiografis (memuji tokoh tanpa cela, turunan perilaku *sycophancy*).
   - *Rujukan bukti riset:* **Empiris parsial** pada normalisasi suara di 300 narasi pribadi (van Nuenen, 2026); **empiris kuat** pada *sycophancy* (Sharma et al., ICLR 2024; OpenAI, 2025); **empiris parsial** pada nuansa budaya lokal Indonesia (IndoSafety, EMNLP 2025).

5. **K5: Format & Tanda Baca (`[K5:Format-Tanda-Baca]`):**
   - *Wujud di biografi/memoar:* Elaborasi tanda baca berlebih (terutama *em-dash* bertubi-tubi di kalimat reflektif) dan memecah kisah hidup menjadi daftar poin berfrasa tebal (**Masa Kecil:**, **Karier:**, **Warisan:**).
   - *Rujukan bukti riset:* **Empiris parsial** pada peningkatan elaborasi tanda baca saat LLM menyunting narasi pribadi (van Nuenen, 2026); **observasi komunitas** (Assamad, 2025; Wikipedia AISIGNS).

---

## Bagian 3: Mode 1: Panduan Menulis & Menyunting Natural

### Aturan Operasional Terukur
1. **Pertahankan pronomina orang pertama dan diksi akrab pada memoar:** Jangan mengubah *"aku"* atau *"saya"* menjadi konstruksi pasif impersonal atau mengganti istilah keseharian keluarga dengan kata baku yang dingin (van Nuenen, 2026).
2. **Tunjukkan watak lewat kebiasaan kecil, bukan label pujian:** Ganti sifat abstrak (*gigih*, *inspiratif*, *penuh dedikasi*) dengan tindakan konkret yang terlihat atau terdengar (mis. bangun pukul empat pagi, meminjam buku lusuh, tetap praktik saat hujan deras).
3. **Biarkan keraguan dan kontradiksi tokoh tetap hadir `[Asumsi]`:** Biografi yang kredibel memuat keraguan, kesalahan, atau pilihan sulit tokoh, bukan hanya daftar prestasi tanpa cacat.
4. **Potong kalimat petuah moral di akhir bab/paragraf:** Akhiri adegan atau profil pada gambar, ucapan, atau perubahan nyata tanpa menuliskan *"Hal ini mengajarkan saya bahwa..."*.
5. **Gunakan *style exemplars* dari catatan asli penulis:** Saat menyunting memoar, simpan minimal 2-3 ungkapan khas penulis asli agar ritme personalnya tidak hilang (Reif et al., 2022).

### Tabel Padanan Pola Robotic/Kalke ke Biografi & Memoar Natural

*Catatan: Padanan bahasa Indonesia di bawah ini bersifat operasional `[Asumsi]`.*

| No | Pola/Frasa Robotic atau Kalke | Kategori | Alternatif Bahasa Indonesia Natural |
| :--- | :--- | :--- | :--- |
| 1 | "Ia bukan sekadar guru desa, melainkan pelita harapan bagi generasi muda." | `[K2:Struktur-Kalimat]` | "Selama dua puluh tahun, ia mengajar dua kelas sekaligus di sekolah kayu yang atapnya bocor." |
| 2 | "Permadani kenangan masa kecil yang rumit dan penuh kehangatan..." | `[K1:Leksikal]` | "Bau kayu bakar dari dapur nenek dan suara hujan di seng tua..." |
| 3 | "Perjalanan hidupnya menjadi bukti nyata (testament) kekuatan tekad manusia." | `[K1:Leksikal]` | "Tiga kali bengkelnya bangkrut sebelum ia menemukan pola kerja yang bertahan." |
| 4 | "...sehingga mengajarkan saya makna sejati dari kesabaran dan ketabahan." | `[K2:Struktur-Kalimat]` | Hapus tafsiran moral; biarkan tindakan tokoh berbicara sendiri. |
| 5 | "Momen tersebut menjadi titik balik pivotal dalam kehidupan pribadinya." | `[K1:Leksikal]` | "Sejak malam ibunya dirawat di rumah sakit kabupaten, ia memutuskan pulang kampung." |
| 6 | "Penting untuk dicatat bahwa masa mudanya dilalui dalam keterbatasan ekonomi." | `[K3:Retorika-Transisi]` | "Saat kuliah semester tiga, ia berhenti menyewa kos dan tidur di ruang arsip kampus." |
| 7 | "Di balik sosoknya yang bersahaja, tersimpan dedikasi yang luar biasa." | `[K3:Retorika-Transisi]` | "Ia jarang berbicara panjang di rapat, tetapi catatan lapangannya selalu paling lengkap." |
| 8 | "Kenangan itu—yang masih terpatri kuat di benak saya—tak pernah pudar." | `[K5:Format-Tanda-Baca]` | "Sampai sekarang saya masih ingat jelas aroma minyak kayu putih di kamarnya." |
| 9 | "**Latar Belakang:** Lahir di Solo. **Karya:** Tenun tradisional." (di tengah profil) | `[K5:Format-Tanda-Baca]` | "Lahir di pinggiran Solo pada 1962, ia mengenal alat tenun bukan mesin sejak usia sepuluh tahun." |
| 10 | "Pada akhirnya, kisahnya menginspirasi kita semua untuk tidak pernah menyerah." | `[K3:Retorika-Transisi]` | Tutup dengan detail adegan kini: "Sore itu ia kembali merapikan benang sebelum lampu teras menyala." |
| 11 | "Rasa kehilangan yang mendalam dirasakan oleh seluruh anggota keluarga." | `[K2:Struktur-Kalimat]` | "Tiga hari setelah pemakaman, tidak ada seorang pun di rumah kami yang berani menyalakan radio." |

---

## Bagian 4: Mode 2: Panduan Audit Teks

### Prosedur Audit Bernomor
1. **Cek keutuhan suara penulis/tokoh:** Pastikan sudut pandang (*aku/saya* untuk memoar; *ia/nama tokoh* untuk biografi) tidak terdengar datar dan berjarak.
2. **Tandai seluruh pola `K1` sampai `K5`** langsung pada teks input, dengan perhatian khusus pada normalisasi suara & hagiografi (`K4`), kontras klise (`K2`), dan penutup petuah moral (`K3`).
3. **Bandingkan proporsi detail indrawi/konkret vs. label sifat abstrak `[Asumsi]`:** Tandai paragraf yang hanya berisi pujian tanpa tindakan nyata.
4. **Tetapkan tingkat keparahan per kategori** dan tulis saran perbaikan yang mengembalikan detail manusiawi.

### Rubrik Tingkat Keparahan per Kategori `[Asumsi]`
- **Ringan (1):** 1 pola klise terisolasi; suara personal dan detail konkret tetap dominan.
- **Sedang (2):** 2-3 pola yang membuat kisah hidup terasa seperti profil brosur motivasi.
- **Berat (3):** >3 pola, suara personal terhapus total oleh gaya formal datar, atau seluruh profil berubah menjadi pemujaan tanpa cela.

### Sintaks Penandaan Langsung
`[K1:Leksikal]`, `[K2:Struktur-Kalimat]`, `[K3:Retorika-Transisi]`, `[K4:Nada-Sikap]`, `[K5:Format-Tanda-Baca]`.

### Template Laporan Audit Siap Pakai

```markdown
### Laporan Audit Biografi, Profil Tokoh, & Memoar
- **Jenis Teks & Sudut Pandang:** <memoar / biografi / profil> | <orang pertama / ketiga>
- **Temuan per Kategori:**
  - K1 (Leksikal): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K2 (Struktur Kalimat): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K3 (Retorika & Transisi): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K4 (Nada & Sikap): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K5 (Format & Tanda Baca): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
- **Teks Bertanda:** <teks dengan tag [K1:...] s.d. [K5:...]>
- **Prioritas Perbaikan:**
  1. <pola> -> <revisi konkret berbasis detail manusiawi>
```

---

## Bagian 5: Contoh Sebelum & Sesudah Realistis (Bahasa Indonesia)

### Contoh 1: Memoar Masa Kecil di Rumah Nenek Saat Musim Hujan

**(a) Teks Awal Robotic:**
Masa kecil di rumah nenek merupakan permadani kenangan yang sangat berharga dan tak terlupakan. Rumah kayu tersebut bukan sekadar tempat tinggal, melainkan ruang kehangatan, kebersamaan, dan ketenangan jiwa. Setiap sore ketika hujan turun—yang selalu membawa kesejukan tersendiri—nenek menyiapkan teh hangat di dapur, sehingga mengajarkan makna kesederhanaan yang mendalam.

Pada akhirnya, kenangan tersebut menjadi bukti nyata bahwa kebahagiaan sejati sering ditemukan dalam hal-hal sederhana di sekitar kita.

**(b) Hasil Audit Bertanda Taksonomi:**
Masa kecil di rumah nenek merupakan permadani kenangan `[K1:Leksikal]` yang sangat berharga dan tak terlupakan. Rumah kayu tersebut bukan sekadar tempat tinggal, melainkan ruang kehangatan, kebersamaan, dan ketenangan jiwa `[K2:Struktur-Kalimat]`. Setiap sore ketika hujan turun—yang selalu membawa kesejukan tersendiri— `[K5:Format-Tanda-Baca]` nenek menyiapkan teh hangat di dapur, sehingga mengajarkan makna kesederhanaan yang mendalam `[K2:Struktur-Kalimat]` `[K4:Nada-Sikap]`.

Pada akhirnya `[K3:Retorika-Transisi]`, kenangan tersebut menjadi bukti nyata `[K1:Leksikal]` bahwa kebahagiaan sejati sering ditemukan dalam hal-hal sederhana di sekitar kita `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Di rumah nenek, musim hujan selalu datang bersama bunyi tetesan air ke ember kaleng di ruang tengah. Aku biasa duduk di bangku kayu pendek dekat tungku, mengawasi nenek meniup bara sambil menyeduh teh tubruk dengan gula aren.

Kami jarang mengobrol panjang. Nenek cuma mengingatkan supaya aku tidak lupa mengganti kaus kaki basah sebelum magrib. Sampai sekarang, setiap kali mencium bau tanah basah di sore hari, aku masih langsung teringat cangkir seng bergambar bunga di atas meja dapurnya.

---

### Contoh 2: Profil Singkat Perajin Tenun Lokal

**(a) Teks Awal Robotic:**
Di tengah gempuran industri tekstil modern, Ibu Maria hadir sebagai sosok inspiratif yang luar biasa. Ia bukan hanya penenun ulung, tetapi juga penjaga warisan leluhur yang penuh dedikasi. Berikut ringkasan kiprahnya:
- **Pengalaman:** Menenun sejak remaja dengan pewarna alami.
- **Misi:** Melestarikan motif adat agar dikenal generasi muda.

Penting untuk dicatat bahwa ketekunannya menggarisbawahi betapa pentingnya menjaga kearifan lokal di era globalisasi.

**(b) Hasil Audit Bertanda Taksonomi:**
Di tengah gempuran industri tekstil modern `[K3:Retorika-Transisi]`, Ibu Maria hadir sebagai sosok inspiratif yang luar biasa `[K4:Nada-Sikap]`. Ia bukan hanya penenun ulung, tetapi juga penjaga warisan leluhur `[K2:Struktur-Kalimat]` yang penuh dedikasi. Berikut ringkasan kiprahnya:
- **Pengalaman:** Menenun sejak remaja dengan pewarna alami. `[K5:Format-Tanda-Baca]`
- **Misi:** Melestarikan motif adat agar dikenal generasi muda. `[K5:Format-Tanda-Baca]`

Penting untuk dicatat bahwa `[K3:Retorika-Transisi]` ketekunannya menggarisbawahi `[K1:Leksikal]` betapa pentingnya menjaga kearifan lokal di era globalisasi `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Tangan Ibu Maria masih menyisakan noda biru tua dari rendaman daun tarum yang ia olah sejak pagi. Di teras rumahnya, selembar kain tenun ikat baru selesai separuh setelah hampir dua bulan dikerjakan.

Ia mengaku sempat ragu melatih remaja kampungnya karena banyak yang lebih memilih merantau ke kota dengan upah bulanan pasti. Namun, sejak tiga keponakannya mulai memasarkan kain lewat pesanan daring tanpa tengkulak, empat perempuan muda di dusun itu kembali duduk di depan alat tenun tiap akhir pekan.

---

### Contoh 3: Biografi Singkat Dokter Puskesmas Perintis

**(a) Teks Awal Robotic:**
Keputusan dr. Hendra untuk bertugas di pulau terpencil pada 1988 merupakan momen pivotal yang mengubah hidupnya. Di satu sisi fasilitas kesehatan di sana sangat terbatas, namun di sisi lain semangat pengabdiannya tidak pernah surut—sebuah dedikasi yang patut diteladani. Selama dua dekade, pelayanannya menjadi bukti nyata komitmen kemanusiaan yang tulus.

**(b) Hasil Audit Bertanda Taksonomi:**
Keputusan dr. Hendra untuk bertugas di pulau terpencil pada 1988 merupakan momen pivotal `[K1:Leksikal]` yang mengubah hidupnya. Di satu sisi fasilitas kesehatan di sana sangat terbatas, namun di sisi lain semangat pengabdiannya tidak pernah surut `[K4:Nada-Sikap]`—sebuah dedikasi yang patut diteladani `[K5:Format-Tanda-Baca]` `[K4:Nada-Sikap]`. Selama dua dekade, pelayanannya menjadi bukti nyata `[K1:Leksikal]` komitmen kemanusiaan yang tulus `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Ketika dr. Hendra turun dari kapal kayu di dermaga pulau itu pada 1988, puskesmas tempatnya bertugas hanya memiliki satu lemari obat dan generator listrik yang menyala empat jam semalam. Bulan pertama, ia nyaris mengajukan pindah karena pasokan antibiotik terlambat datang akibat gelombang tinggi.

Ia batal pergi setelah seorang nelayan mengantarkan istrinya melahirkan dengan perahu dayung di tengah badai. Dua puluh tahun kemudian, saat pensiun, dua mantan pasien yang dulu ia bantu persalinannya sudah kembali ke pulau itu sebagai bidan desa.

---

## Bagian 6: Edge Cases & Pengecualian Genre

- **Refleksi personal yang memang spesifik:** Kalimat reflektif di memoar sah dipakai selama berakar pada pengalaman konkret penulis (*"Baru setelah ayah sakit, saya sadar tidak pernah menanyakan nama teman-teman masa mudanya"*), bukan petuah universal klise.
- **Kutipan langsung tokoh:** Jika tokoh dalam wawancara memang mengucapkan kalimat berbunga atau formal, pertahankan verbatim dalam tanda kutip.
- **Biodata ringkas di kotak samping (*sidebar*):** Daftar riwayat lahir-pendidikan-karya sah berbentuk poin jika ditempatkan sebagai kotak biodata terpisah dari badan profil.

---

## Bagian 7: Daftar Periksa Verifikasi Cepat (Checklist)

Jawab **Ya** atau **Tidak** sebelum biografi, profil tokoh, atau memoar dinyatakan lolos `[Asumsi]`:

1. Apakah suara personal (termasuk pronomina *aku/saya* pada memoar) tetap terasa akrab dan tidak dinormalisasi menjadi dingin? (Ya/Tidak)
2. Apakah karakter tokoh ditunjukkan lewat tindakan, ucapan, atau kebiasaan kecil, bukan pujian abstrak (*inspiratif*, *penuh dedikasi*)? (Ya/Tidak)
3. Apakah tulisan bebas dari klise *"permadani kenangan"*, *"momen pivotal"*, dan *"bukti nyata (testament)"*? (Ya/Tidak)
4. Apakah teks bebas dari kontras klise *"Ia bukan sekadar X, melainkan Y"*? (Ya/Tidak)
5. Apakah keraguan, keterbatasan, atau konflik manusiawi tokoh tetap tampak (tidak jatuh ke hagiografi)? (Ya/Tidak)
6. Apakah akhir paragraf/tulisan berhenti pada adegan atau fakta hidup nyata, bukan petuah moral (*"Pada akhirnya, kisahnya mengajarkan kita..."*)? (Ya/Tidak)
7. Apakah kisah hidup disajikan dalam prosa mengalir tanpa daftar poin berfrasa tebal di tengah narasi? (Ya/Tidak)
8. Apakah penggunaan *em-dash* (`—`) sudah dibatasi agar ritme refleksi tetap alami dalam bahasa Indonesia? (Ya/Tidak)
