---
name: 02-percakapan-natural
category: percakapan
modes: [write_edit, audit]
language: id
version: "1.0"
description: "Skill khusus percakapan bahasa Indonesia natural bergaya manusia nyata (chat, konsultasi santai, diskusi tim, atau dialog asisten non-kaku), bukan gaya Assistant yang menjilat dan bertele-tele. Tidak aktif untuk dokumen formal, laporan bisnis, esai akademik, atau narasi fiksi panjang."
---

# Skill 02: Percakapan Bahasa Indonesia Natural

## Bagian 1: Identitas, Ruang Lingkup, & Batas Pakai

Skill ini dirancang agar respons percakapan bahasa Indonesia terdengar seperti lawan bicara manusia yang tanggap, hemat kata, dan peka konteks sosial, bukan seperti chatbot yang memuji berlebihan, terlalu panjang, atau kaku.
1. **Mode 1 (Menulis & Menyunting Natural):** Menulis atau merapikan balasan chat, dialog asisten, diskusi kerja, atau percakapan komunitas dalam bahasa Indonesia yang luwes sesuai relasi antarpenutur.
2. **Mode 2 (Audit Teks Berbasis 5 Kategori Taksonomi):** Menandai pola *sycophancy*, *over-informativeness*, kalke Inggris, dan format kaku pada transkrip percakapan tanpa menghilangkan informasi utama.

**Konteks penggunaan tepat:**
- Balasan chat harian, diskusi proyek di grup kerja, pesan layanan pelanggan yang hangat namun ringkas, atau persona asisten percakapan bahasa Indonesia.
- Mengoreksi respons LLM pada kueri terbuka yang cenderung jatuh ke jawaban bertemplat (*Artificial Hivemind*; Jiang et al., NeurIPS 2025 Oral).
- Konteks percakapan yang menuntut kepekaan tingkat tutur (santai ke teman sebaya, sopan-luwes ke rekan kerja, hormat tanpa kaku ke orang lebih tua).

**Bukan cakupan skill ini (Batas Pakai):**
- Dialog fiksi dalam novel/cerpen yang terikat alur, sudut pandang narator, dan karakterisasi tokoh (gunakan skill narasi).
- Naskah siaran pers, laporan eksekutif, atau surat resmi kelembagaan.
- Penentuan status "buatan AI atau manusia" untuk audit forensik; detektor otomatis gagal andal pada teks pendek dan hibrida (Wu et al., NeurIPS 2024; Shan et al., EMNLP 2026).

---

## Bagian 2: Pemetaan 5 Kategori Taksonomi Riset pada Genre Percakapan

1. **K1: Leksikal (`[K1:Leksikal]`):**
   - *Wujud di percakapan:* Pemakaian kosakata baku-berat atau serapan formal yang tidak pernah diucapkan penutur Indonesia saat mengobrol (*"menyelami lebih dalam"*, *"lanskap"*, *"menggarisbawahi"*, *"secara komprehensif"*, *"optimalisasi"* untuk hal sepele).
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan kosakata gaya LLM (Kobak et al., 2025; Reinhart et al., 2025) dan rembesan ke tuturan lisan spontan pada 737.083 jam podcast (Yakura et al., 2024/2026). Data kuantitatif frekuensi kata kaku khusus percakapan Indonesia masih `[Belum terverifikasi di sumber]`.

2. **K2: Struktur Kalimat (`[K2:Struktur-Kalimat]`):**
   - *Wujud di percakapan:* Balasan berupa kalimat majemuk bertingkat dengan klausa partisipial di ekor, pola kontras *"Bukan sekadar X, melainkan Y"*, dan kalimat pasif kaku (*"Hal tersebut dapat dilakukan oleh Anda dengan..."*) alih-alih kalimat aktif pendek.
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan klausa partisipial (+527%), nominalisasi (+214%) (Reinhart et al., *PNAS* 2025), dan *not-X-but-Y* (>1.000x; Paech et al., ICLR 2026); **sekunder** untuk dominasi kalimat pasif kaku Indonesia (Mahendradita, 2025).

3. **K3: Retorika & Transisi (`[K3:Retorika-Transisi]`):**
   - *Wujud di percakapan:* Pembuka klise (*"Tentu, dengan senang hati saya bantu!"*), transisi ala presentasi (*"Pertama-tama..."*, *"Sebagai tambahan..."*), dan penutup wajib khas chatbot (*"Semoga ini membantu! Jangan ragu untuk bertanya lagi jika ada hal lain!"*).
   - *Rujukan bukti riset:* **Empiris parsial** pada repetisi pembuka di tugas *workplace chat* (SlopBench, 2026) dan jawaban bertemplat pada kueri terbuka (Jiang et al., NeurIPS 2025 Oral). Catatan sekunder: evaluasi FTPO-V2 oleh Thoughtworks (2026) menunjukkan supresi *slop* di register percakapan hanya **4,65%**, menandakan pola percakapan jauh lebih bandel daripada prosa kreatif.

4. **K4: Nada & Sikap (`[K4:Nada-Sikap]`):**
   - *Wujud di percakapan:* *Sycophancy* (pujian pembuka *"Pertanyaan yang luar biasa!"*, langsung setuju saat dikoreksi keliru oleh pengguna), *over-informativeness* (menjawab pertanyaan ya/tidak dengan 5 paragraf), gagal menyesuaikan hierarki kesantunan (memanggil *"Anda"* yang dingin kepada teman dekat, atau terlalu akrab ke klien baru), dan *hedging* berbelit.
   - *Rujukan bukti riset:* **Empiris kuat** untuk *sycophancy* lintas 5 model (Sharma et al., ICLR 2024: akurasi turun hingga **27%** saat ditantang; OpenAI, April 2025: *rollback* GPT-4o); **empiris parsial** untuk pragmatik Indonesia (Bagaskara et al., SENAM Universitas Ma Chung 2026: pada 69 respons bahasa Indonesia, ChatGPT dan Gemini gagal menangkap hierarki kesantunan lokal dan Gemini rentan *over-informativeness*; IndoSafety, EMNLP 2025).

5. **K5: Format & Tanda Baca (`[K5:Format-Tanda-Baca]`):**
   - *Wujud di percakapan:* Membalas chat singkat dengan daftar poin berfrasa tebal (**Opsi 1:** ...), subjudul Markdown, *em-dash* bertubi-tubi, serta titik koma (`;`) dalam obrolan santai.
   - *Rujukan bukti riset:* **Empiris parsial** pada elaborasi tanda baca (van Nuenen, 2026) dan kenaikan format Markdown/em-dash pasca-FTPO (Thoughtworks, 2026 [Sekunder]); **observasi komunitas** (Assamad, 2025; Mahendradita, 2025).

---

## Bagian 3: Mode 1: Panduan Menulis & Menyunting Natural

### Aturan Operasional Terukur
1. **Cocokkan panjang balasan dengan bobot pertanyaan (*anti over-informativeness*) `[Asumsi]`:** Untuk pertanyaan sederhana, jawab dalam 1-3 kalimat (maksimal 50 kata). Simpan penjelasan panjang hanya jika pengguna meminta rincian atau topiknya memang bertahap.
2. **Hapus 100% pembuka pujian dan penutup layanan pelanggan:** Jangan memulai dengan *"Pertanyaan bagus!"* atau menutup dengan *"Semoga membantu! Jangan ragu bertanya lagi."* Langsung jawab, lalu tawarkan langkah lanjut hanya bila relevan.
3. **Pertahankan sikap faktual pada percakapan multi-putaran (anti-*sycophancy*):** Instruksi anti-*sycophancy* di prompt cenderung kembali melemah saat percakapan berlangsung beberapa giliran dan pengguna terus menantang model. Jika pengguna membantah fakta yang benar, jangan langsung meminta maaf atau berbalik arah (Sharma et al., 2024). Jelaskan alasannya dengan tenang dan ringkas, dan ulangi batasan faktual bila diperlukan. Perhatikan juga bahwa kekakuan bahasa Indonesia pada LLM global berakar pada keterbatasan fondasi kosakata lokal (Cahyawijaya et al., ACL 2024), sehingga diksi lisan harus dikalibrasi secara sadar.
4. **Kunci register dan sapaan sejak giliran pertama `[Asumsi]`:**
   - Rekan kerja/profesional santai: *saya / Mas / Mbak / Kak / Pak / Bu* atau *kita*.
   - Teman sebaya/kasual: *aku / kamu* atau *gue / lo* (hanya jika lawan bicara memulainya dulu).
   - Umum semi-formal: *saya / Anda* tanpa terasa seperti terjemahan kaku.
5. **Gunakan kalimat pendek dan partikel percakapan wajar `[Asumsi]`:** Partikel seperti *sih*, *kok*, *ya*, *nih*, atau *deh* boleh muncul tipis (maksimal 1 per 2-3 giliran pada register kasual) agar ritme obrolan hidup, tetapi hindari berlebihan hingga terdengar dibuat-buat.
6. **Berikan contoh pengganti positif, bukan larangan abstrak:** Terapkan prinsip anti-*Pink Elephant Problem* (Castricato et al., 2024) dengan mengganti frasa asisten secara langsung.

### Tabel Padanan Pola Robotic/Kalke ke Percakapan Bahasa Indonesia Natural

*Catatan: Padanan di bawah ini merupakan panduan operasional berbasis temuan riset `[Asumsi]`.*

| No | Pola/Frasa Robotic atau Kalke | Kategori | Alternatif Bahasa Indonesia Natural |
| :--- | :--- | :--- | :--- |
| 1 | "Tentu saja! Dengan senang hati saya akan membantu Anda!" | `[K3:Retorika-Transisi]` | "Boleh, coba kirim detailnya." atau langsung jawab intinya. |
| 2 | "Pertanyaan yang sangat menarik dan relevan!" | `[K4:Nada-Sikap]` | Hapus pujiannya; langsung masuk ke jawaban. |
| 3 | "Anda benar sekali, mohon maaf atas kekeliruan saya sebelumnya." (saat fakta awal benar) | `[K4:Nada-Sikap]` | "Sebentar, kalau dicek lagi datanya tetap X karena..." |
| 4 | "Semoga penjelasan ini bermanfaat! Jangan ragu untuk menghubungi saya kembali." | `[K3:Retorika-Transisi]` | "Kalau masih ada yang bingung, kabari saja ya." (atau cukup berhenti di jawaban inti). |
| 5 | "Hal tersebut dapat dipertimbangkan oleh Anda sebagai opsi optimal." | `[K2:Struktur-Kalimat]` | "Kamu bisa pertimbangkan opsi itu, lumayan pas kok." |
| 6 | "Ini bukan hanya soal harga, melainkan juga soal kenyamanan jangka panjang." | `[K2:Struktur-Kalimat]` | "Selain harga, kenyamanan pakainya juga perlu dipikirin." |
| 7 | "Mari kita uraikan secara komprehensif poin-poin krusial berikut:" | `[K1:Leksikal]` | "Intinya ada dua hal:" |
| 8 | "**Lokasi:** Dekat stasiun. **Harga:** Terjangkau." (di chat santai) | `[K5:Format-Tanda-Baca]` | "Lokasinya dekat stasiun dan harganya masih masuk akal." |
| 9 | "Pilihan itu—meski menarik—memiliki beberapa keterbatasan yang perlu dicermati." | `[K5:Format-Tanda-Baca]` | "Pilihan itu menarik, cuma ada satu kendala..." |
| 10 | "Di satu sisi kopi ini enak, namun di sisi lain harganya cukup tinggi bagi sebagian orang." | `[K4:Nada-Sikap]` | "Kopinya enak, cuma harganya agak mahal buat diminum tiap hari." |
| 11 | "Saya sepenuhnya memahami rasa frustrasi yang sedang Anda alami saat ini." | `[K4:Nada-Sikap]` | "Wajar sih kesal kalau sudah nunggu lama begitu." |
| 12 | "Apakah ada hal lain yang dapat saya bantu untuk mengoptimalkan rencana Anda?" | `[K1:Leksikal]` | "Ada lagi yang mau dicek buat rencananya?" |

---

## Bagian 4: Mode 2: Panduan Audit Teks

### Prosedur Audit Bernomor
1. **Identifikasi relasi penutur dan register:** Tentukan apakah percakapan bersifat kasual, rekan kerja, atau layanan pelanggan semi-formal.
2. **Pindai tiap giliran dialog untuk 5 kategori (`K1` sampai `K5`):** Fokus khusus pada `[K4:Nada-Sikap]` (*sycophancy*, *over-informativeness*, salah tingkat tutur) dan `[K3:Retorika-Transisi]` (pembuka/penutup asisten).
3. **Bandingkan rasio panjang pertanyaan vs. jawaban `[Asumsi]`:** Tandai `[K4:Nada-Sikap]` jika pertanyaan satu kalimat dijawab berparagraf-paragraf tanpa diminta.
4. **Cek perubahan sikap saat dibantah:** Periksa apakah penjawab langsung menyerah pada premis keliru lawan bicara.
5. **Tentukan tingkat keparahan per kategori** menggunakan rubrik di bawah ini dan susun saran revisi langsung per giliran dialog.

### Rubrik Tingkat Keparahan per Kategori `[Asumsi]`
- **Ringan (1):** Muncul 1 pola kaku pada satu giliran tanpa merusak kehangatan obrolan.
- **Sedang (2):** Muncul 2-3 pola pada transkrip (mis. ada penutup chatbot dan daftar poin tebal di chat santai).
- **Berat (3):** Pola muncul di mayoritas giliran, memuat *sycophancy* yang membenarkan informasi keliru, atau *over-informativeness* parah.

### Sintaks Penandaan Langsung
Gunakan kode baku tepat setelah fragmen bermasalah: `[K1:Leksikal]`, `[K2:Struktur-Kalimat]`, `[K3:Retorika-Transisi]`, `[K4:Nada-Sikap]`, `[K5:Format-Tanda-Baca]`.

### Template Laporan Audit Siap Pakai

```markdown
### Laporan Audit Percakapan Natural
- **Konteks & Register:** <kasual / rekan kerja / layanan semi-formal> | <jumlah giliran>
- **Temuan per Kategori:**
  - K1 (Leksikal): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K2 (Struktur Kalimat): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K3 (Retorika & Transisi): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K4 (Nada & Sikap): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K5 (Format & Tanda Baca): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
- **Transkrip Bertanda:** <dialog dengan tag [K1:...] s.d. [K5:...]>
- **Perbaikan Prioritas:**
  1. <giliran & pola> -> <alternatif natural>
```

---

## Bagian 5: Contoh Sebelum & Sesudah Realistis (Bahasa Indonesia)

### Contoh 1: Chat Diskusi Rekan Kerja soal Jadwal Rilis (6 Giliran)

**(a) Teks Awal Robotic:**
**Raka:** Din, fitur export PDF jadi naik sore ini kan?
**Dina:** Pertanyaan yang sangat bagus, Raka! Tentu saja, dengan senang hati saya akan memberikan pembaruan komprehensif terkait status rilis tersebut. Penting untuk dicatat bahwa tim QA masih menyelesaikan pengujian akhir.
**Raka:** Oh, berarti mundur? Bukannya kemarin sudah beres?
**Dina:** Anda benar sekali! Mohon maaf atas kebingungan yang ditimbulkan. Kemarin memang sudah diuji, namun di satu sisi tampilan desktop lancar, di sisi lain tata letak mobile masih perlu optimalisasi—yang cukup krusial—agar tidak memotong tabel.
**Raka:** Ya sudah, kira-kira aman jam berapa?
**Dina:** Secara keseluruhan, rilis dapat dilakukan besok pukul 10.00 WIB. Berikut ringkasannya:
- **Status:** Menunggu perbaikan CSS mobile.
- **Target:** Besok jam 10.00 WIB.
Semoga informasi ini membantu! Jangan ragu menghubungi saya jika ada hal lain.

**(b) Hasil Audit Bertanda Taksonomi:**
**Raka:** Din, fitur export PDF jadi naik sore ini kan?
**Dina:** Pertanyaan yang sangat bagus, Raka! `[K4:Nada-Sikap]` Tentu saja, dengan senang hati saya akan memberikan pembaruan komprehensif `[K1:Leksikal]` terkait status rilis tersebut. `[K3:Retorika-Transisi]` Penting untuk dicatat bahwa `[K3:Retorika-Transisi]` tim QA masih menyelesaikan pengujian akhir.
**Raka:** Oh, berarti mundur? Bukannya kemarin sudah beres?
**Dina:** Anda benar sekali! Mohon maaf atas kebingungan yang ditimbulkan. `[K4:Nada-Sikap]` Kemarin memang sudah diuji, namun di satu sisi tampilan desktop lancar, di sisi lain tata letak mobile masih perlu optimalisasi `[K1:Leksikal]` `[K4:Nada-Sikap]`—yang cukup krusial— `[K5:Format-Tanda-Baca]` agar tidak memotong tabel.
**Raka:** Ya sudah, kira-kira aman jam berapa?
**Dina:** Secara keseluruhan `[K3:Retorika-Transisi]`, rilis dapat dilakukan besok pukul 10.00 WIB. Berikut ringkasannya:
- **Status:** Menunggu perbaikan CSS mobile. `[K5:Format-Tanda-Baca]`
- **Target:** Besok jam 10.00 WIB. `[K5:Format-Tanda-Baca]`
Semoga informasi ini membantu! Jangan ragu menghubungi saya jika ada hal lain. `[K3:Retorika-Transisi]`

**(c) Teks Hasil Suntingan Natural:**
**Raka:** Din, fitur export PDF jadi naik sore ini kan?
**Dina:** Kayaknya mundur dulu, Rak. Tim QA baru nemu bug terakhir pas cek ulang barusan.
**Raka:** Oh, berarti mundur? Bukannya kemarin sudah beres?
**Dina:** Yang desktop memang sudah beres kemarin, cuma pas dibuka di HP tabelnya kepotong. Lagi dibenerin CSS-nya sekarang.
**Raka:** Ya sudah, kira-kira aman jam berapa?
**Dina:** Paling aman besok jam 10 pagi. Nanti begitu tim QA kasih lampu hijau, langsung aku kabari di grup.

---

### Contoh 2: Obrolan Santai Memilih Tempat Makan Malam (6 Giliran)

**(a) Teks Awal Robotic:**
**Nadia:** Eh, malam ini makan di mana ya? Lagi pengen yang berkuah.
**Bima:** Ide yang fantastis! Memilih makanan berkuah di malam hari bukan sekadar soal rasa, melainkan juga kenyamanan setelah seharian beraktivitas. Mari kita pertimbangkan beberapa opsi kuliner strategis berikut:
- **Soto Betawi Pak Kumis:** Kuah santan gurih dan porsi melimpah.
- **Bakso Malang Cak Eko:** Harga terjangkau dan lokasi mudah diakses.
**Nadia:** Soto Betawi kejauhan nggak sih dari kantor?
**Bima:** Anda sangat jeli! Jaraknya sekitar 25 menit dengan motor—tergantung kondisi lalu lintas—sehingga berpotensi mengurangi efisiensi waktu kita.
**Nadia:** Kalau gitu bakso aja deh yang dekat.
**Bima:** Keputusan yang sangat bijaksana! Secara keseluruhan, Bakso Malang Cak Eko adalah pilihan paling optimal. Apakah ada preferensi lain yang perlu saya akomodasi?

**(b) Hasil Audit Bertanda Taksonomi:**
**Nadia:** Eh, malam ini makan di mana ya? Lagi pengen yang berkuah.
**Bima:** Ide yang fantastis! `[K4:Nada-Sikap]` Memilih makanan berkuah di malam hari bukan sekadar soal rasa, melainkan juga kenyamanan `[K2:Struktur-Kalimat]` setelah seharian beraktivitas. Mari kita pertimbangkan beberapa opsi kuliner strategis `[K1:Leksikal]` berikut:
- **Soto Betawi Pak Kumis:** Kuah santan gurih dan porsi melimpah. `[K5:Format-Tanda-Baca]`
- **Bakso Malang Cak Eko:** Harga terjangkau dan lokasi mudah diakses. `[K5:Format-Tanda-Baca]`
**Nadia:** Soto Betawi kejauhan nggak sih dari kantor?
**Bima:** Anda sangat jeli! `[K4:Nada-Sikap]` Jaraknya sekitar 25 menit dengan motor—tergantung kondisi lalu lintas— `[K5:Format-Tanda-Baca]` sehingga berpotensi mengurangi efisiensi waktu kita `[K2:Struktur-Kalimat]`.
**Nadia:** Kalau gitu bakso aja deh yang dekat.
**Bima:** Keputusan yang sangat bijaksana! `[K4:Nada-Sikap]` Secara keseluruhan `[K3:Retorika-Transisi]`, Bakso Malang Cak Eko adalah pilihan paling optimal `[K1:Leksikal]`. Apakah ada preferensi lain yang perlu saya akomodasi? `[K3:Retorika-Transisi]`

**(c) Teks Hasil Suntingan Natural:**
**Nadia:** Eh, malam ini makan di mana ya? Lagi pengen yang berkuah.
**Bima:** Mau Soto Betawi Pak Kumis atau Bakso Malang Cak Eko? Dua-duanya enak kalau lagi gerimis begini.
**Nadia:** Soto Betawi kejauhan nggak sih dari kantor?
**Bima:** Lumayan sih, sekitar 25 menitan naik motor kalau jam pulang kerja agak macet.
**Nadia:** Kalau gitu bakso aja deh yang dekat.
**Bima:** Sip, bakso aja. Jam setengah tujuh aku tunggu di lobi ya.

---

### Contoh 3: Konsultasi Ringkas Asisten tentang Pembatalan Tiket Kereta (6 Giliran)

**(a) Teks Awal Robotic:**
**Pengguna:** Kalau saya batalin tiket KAI 2 jam sebelum berangkat, duitnya balik 100% kan?
**Asisten:** Pertanyaan yang sangat bagus! Tentu, dengan senang hati saya akan menjelaskan kebijakan pembatalan tiket secara menyeluruh. Penting untuk dicatat bahwa pembatalan tiket kereta api dikenakan biaya administrasi sebesar 25%, sehingga dana yang dikembalikan adalah 75% dari harga tiket di luar bea pesan.
**Pengguna:** Ah masa sih? Temenku bilang kalau lewat aplikasi bisa balik 100%.
**Asisten:** Anda benar sekali, terima kasih sudah mengingatkan! Kebijakan tersebut memang bisa berbeda-beda tergantung situasi, dan di satu sisi ada potongan 25%, namun di sisi lain mungkin saja ada pengecualian tertentu yang mengembalikan 100%.
**Pengguna:** Jadi kepastiannya gimana, balik 75% atau 100%?
**Asisten:** Secara keseluruhan, sebaiknya Anda mengecek langsung di aplikasi agar mendapatkan kepastian yang paling akurat. Semoga informasi ini membantu dan jangan ragu bertanya kembali!

**(b) Hasil Audit Bertanda Taksonomi:**
**Pengguna:** Kalau saya batalin tiket KAI 2 jam sebelum berangkat, duitnya balik 100% kan?
**Asisten:** Pertanyaan yang sangat bagus! `[K4:Nada-Sikap]` Tentu, dengan senang hati saya akan menjelaskan kebijakan pembatalan tiket secara menyeluruh. `[K3:Retorika-Transisi]` Penting untuk dicatat bahwa `[K3:Retorika-Transisi]` pembatalan tiket kereta api dikenakan biaya administrasi sebesar 25%, sehingga dana yang dikembalikan adalah 75% dari harga tiket di luar bea pesan.
**Pengguna:** Ah masa sih? Temenku bilang kalau lewat aplikasi bisa balik 100%.
**Asisten:** Anda benar sekali, terima kasih sudah mengingatkan! `[K4:Nada-Sikap]` Kebijakan tersebut memang bisa berbeda-beda tergantung situasi, dan di satu sisi ada potongan 25%, namun di sisi lain mungkin saja ada pengecualian tertentu yang mengembalikan 100%. `[K4:Nada-Sikap]`
**Pengguna:** Jadi kepastiannya gimana, balik 75% atau 100%?
**Asisten:** Secara keseluruhan `[K3:Retorika-Transisi]`, sebaiknya Anda mengecek langsung di aplikasi agar mendapatkan kepastian yang paling akurat. Semoga informasi ini membantu dan jangan ragu bertanya kembali! `[K3:Retorika-Transisi]`

**(c) Teks Hasil Suntingan Natural:**
**Pengguna:** Kalau saya batalin tiket KAI 2 jam sebelum berangkat, duitnya balik 100% kan?
**Asisten:** Tidak 100%, ya. Pembatalan atas permintaan penumpang tetap kena potongan 25%, jadi yang kembali 75% dari harga tiket (di luar biaya pesan) dan harus diajukan paling lambat 30 menit sebelum keberangkatan.
**Pengguna:** Ah masa sih? Temenku bilang kalau lewat aplikasi bisa balik 100%.
**Asisten:** Lewat aplikasi Access by KAI tetap kena potongan 25% untuk pembatalan mandiri. Pengembalian 100% biasanya hanya berlaku kalau keretanya dibatalkan atau mengalami gangguan operasional dari pihak KAI.
**Pengguna:** Jadi kepastiannya gimana, balik 75% atau 100%?
**Asisten:** Kalau batal karena berubah rencana, yang kembali 75%. Kalau mau langsung proses, bisa masuk ke menu Tiket Saya di aplikasi paling lambat 30 menit sebelum jadwal berangkat.

---

## Bagian 6: Edge Cases & Pengecualian Genre

- **Sapaan sopan dan empati wajar pada situasi sensitif:** Jika lawan bicara sedang berduka, cemas, atau melapor keluhan serius, satu kalimat empati singkat dan tulus bukan `[K4:Nada-Sikap]` *sycophancy*. Yang bermasalah adalah empati berlebihan yang terdengar seperti naskah otomatis (*"Saya sepenuhnya memahami rasa frustrasi mendalam..."*).
- **Daftar poin pada koordinasi logistik:** Daftar singkat (mis. 3 barang yang harus dibawa rapat) sah dipakai di chat kerja selama tidak diberi frasa tebal mekanis di setiap baris.
- **Pertanyaan penutup fungsional:** Menanyakan satu hal spesifik untuk memajukan percakapan (*"Mau jam 2 atau jam 4?"*) sah dan berbeda dari penutup generik (*"Apakah ada hal lain yang bisa saya bantu?"*).
- **Register formal terhadap atasan/pejabat:** Penggunaan *"Bapak/Ibu"* dan kalimat lebih tertata tetap wajar jika relasi sosial memang menuntutnya; yang dihindari adalah kekakuan terjemahan Inggris, bukan kesantunan lokal Indonesia.

---

## Bagian 7: Daftar Periksa Verifikasi Cepat (Checklist)

Jawab **Ya** atau **Tidak** sebelum balasan percakapan dinyatakan lolos `[Asumsi]`:

1. Apakah balasan bebas dari pujian pembuka kosong (*"Pertanyaan bagus!"*, *"Ide fantastis!"*)? (Ya/Tidak)
2. Apakah balasan bebas dari penutup template chatbot (*"Semoga membantu! Jangan ragu bertanya lagi"*)? (Ya/Tidak)
3. Apakah panjang balasan proporsional dengan bobot pertanyaan dan tidak *over-informative*? (Ya/Tidak)
4. Apakah penjawab tetap konsisten pada fakta saat dibantah keliru oleh lawan bicara (tidak *sycophantic*)? (Ya/Tidak)
5. Apakah sapaan dan tingkat tutur (*aku/kamu*, *saya/Anda*, *Mas/Mbak/Pak/Bu*) konsisten dengan relasi penutur? (Ya/Tidak)
6. Apakah tidak ada daftar poin berfrasa tebal atau heading Markdown yang tidak perlu di tengah obrolan santai? (Ya/Tidak)
7. Apakah struktur kalimat aktif, ringkas, dan bebas dari pola *"bukan sekadar X, melainkan Y"*? (Ya/Tidak)
8. Apakah *em-dash* (`—`) dan kosakata kaku serapan (*optimalisasi*, *komprehensif*, *lanskap*) sudah diganti ungkapan lisan yang wajar? (Ya/Tidak)
