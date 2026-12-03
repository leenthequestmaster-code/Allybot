# INDEX-TAKSONOMI: Rujukan Tunggal 5 Kategori Pola AI-ism & Pola Robotic LLM

Dokumen ini menjadi acuan baku satu-satunya untuk seluruh 12 file skill dalam paket `anti-ai-ism-writing`. Seluruh nama kategori, kode penandaan audit, definisi, indikator empiris, mekanisme penyebab, tingkat bukti, dan celah riset bahasa Indonesia di bawah ini diekstrak secara ketat dari dokumen riset utama (*Perilaku AI dalam Teks: AI-ism, Pola Robotic LLM, dan Strategi Mitigasinya*) tanpa menambahkan angka, sumber, atau kutipan baru.

---

## 1. Glosarium Resmi 5 Kategori Taksonomi

| Kode Audit | Nama Kategori Resmi | Definisi Ringkas Berbasis Riset | Tingkat Bukti Riset |
| :--- | :--- | :--- | :--- |
| `[K1:Leksikal]` | Leksikal | *Excess vocabulary* dan klise puitis berupa lonjakan tidak wajar pada verba/adjektiva formal, metafora puitis, atau nama karakter klise pada teks LLM dibanding korpus manusia. | **Empiris kuat** (Kobak et al., 2025; Liang et al., 2024; Reinhart et al., 2025; EQ-Bench). |
| `[K2:Struktur-Kalimat]` | Struktur Kalimat | Pola sintaksis berulang berupa *negative parallelism* (*"It's not just X, it's Y"* / *"Bukan sekadar X, melainkan Y"*), klausa partisipial di akhir kalimat (*participial tailing*), nominalisasi berlebih, *rule of three* mekanis, dominasi kalimat pasif kaku, dan ritme panjang kalimat seragam. | **Empiris kuat** untuk partisipial, nominalisasi, & *not-X-but-Y* (Reinhart et al., 2025; Paech et al., 2025); **empiris parsial/sekunder** untuk *rule of three* & kalimat pasif Indonesia (Wikipedia AISIGNS; Mahendradita, 2025). |
| `[K3:Retorika-Transisi]` | Retorika & Transisi | Pembuka sapu jagat (*"In today's fast-paced world..."* / *"Di era digital saat ini..."*), frasa metawacana (*"It is important to note..."*), struktur esai 5 paragraf mekanis, dan penutup simetris (*"In summary..."*, *"Ultimately..."*). | **Empiris parsial** pada penanda kohesi & ritme paragraf (SlopBench, 2026; Chakrabarty et al., 2025); **observasi komunitas** untuk kalke Indonesia (Jawa Pos, 2025). |
| `[K4:Nada-Sikap]` | Nada & Sikap | *Sycophancy* (pujian pembuka berlebihan seperti *"Great question!"* dan perubahan sikap saat ditantang), *hedging* berlapis, netralitas artifisial, normalisasi suara penulis (pengikisan pronomina orang pertama & kontraksi), antusiasme sopan seragam, serta kegagalan menangkap hierarki kesantunan lokal atau *over-informativeness*. | **Empiris kuat** untuk *sycophancy* (Sharma et al., ICLR 2024; OpenAI, 2025); **empiris parsial** untuk normalisasi suara & pragmatik Indonesia (van Nuenen, 2026; Bagaskara et al., 2026). |
| `[K5:Format-Tanda-Baca]` | Format & Tanda Baca | Pemakaian tanda pisah *em-dash* (`—`) berlebihan yang tidak lazim dalam kaidah alami bahasa Indonesia, daftar poin seragam dengan frasa tebal di awal diikuti titik dua (**Label:** penjelasan), heading simetris, elaborasi tanda baca berlebih, dan minimnya penanda ekspresif alami. | **Empiris parsial** pada elaborasi tanda baca & efek samping FTPO (van Nuenen, 2026; Thoughtworks, 2026); **observasi komunitas** (Wikipedia AISIGNS; Assamad, 2025; Mahendradita, 2025). |

---

## 2. Rincian Indikator & Bukti Kuantitatif per Kategori

### K1: Leksikal (`[K1:Leksikal]`)
- **Indikator utama:** Lonjakan kata gaya formal (*delves* 28,0x, *underscores* 13,8x, *intricate*, *testament*, *realm*, *pivotal*), kata puitis (*tapestry* 155x, *camaraderie* 162x), serta klise fiksi (nama *Elara* >30.000x, verba atmosferik *shimmered* >2.000x).
- **Bukti empiris:**
  - Kobak et al. (*Science Advances* 2025): batas bawah estimasi **>=13,5%** abstrak PubMed 2024 diproses LLM (melampaui 2x dampak lonjakan kosakata pandemi Covid-19).
  - Liang et al. (2024): lonjakan pasca-2023 pada kata seperti *realm*, *intricate*, *showcasing*, *pivotal* di makalah ilmiah.
  - Reinhart et al. (*PNAS* 2025): lonjakan ekstrem kata puitis pada model *instruction-tuned* dan GPT-4o dibanding *base model*.
  - Yakura et al. (2024/2026): rembesan kosakata khas LLM ke tuturan lisan spontan dalam analisis 737.083 jam podcast.
  - Juzek & Ward (COLING 2025; BIAS 2025): emulasi LHF menunjukkan penilai manusia secara sistematis lebih menyukai teks berisi 21 *focal words* dibanding pembaca akhir.
- **Catatan kontroversi:** Hipotesis bahwa kata *"delve"* berasal secara kausal dari pekerja anotasi *Nigerian English* masih berstatus **hipotesis / bertentangan** (diduga oleh Willison, 2024 [Sekunder], tetapi tidak terkonfirmasi secara meyakinkan pada *International Corpus of English* oleh Juzek & Ward, 2025 [Primer]).

### K2: Struktur Kalimat (`[K2:Struktur-Kalimat]`)
- **Indikator utama:** Kontras biner berulang (*"It's not just X, it's Y"* / kalke Indonesia *"Bukan sekadar X, melainkan Y"*), klausa partisipial di akhir kalimat (*"...highlighting the importance of..."*), nominalisasi padat, daftar tiga elemen (*rule of three*) berulang, dominasi kalimat pasif kaku, dan panjang kalimat seragam.
- **Bukti empiris:**
  - Reinhart et al. (*PNAS* 2025): kenaikan **527%** pada *present participial clauses* dan **214%** pada nominalisasi pada model *instruction-tuned*/GPT-4o dibanding model dasar.
  - Paech et al. (ICLR 2026): sejumlah pola *slop* termasuk konstruksi *not-X-but-Y* muncul **>1.000x** lebih sering di teks LLM dibanding manusia.
  - EQ-Bench Slop Score: konstruksi *Not-X-but-Y* menyumbang bobot 25% pada skor komposit *slop*.
  - Observasi sekunder: *rule of three* (Wikipedia AISIGNS) dan dominasi kalimat pasif serta ritme seragam pada teks Indonesia (Mahendradita, 2025 [Sekunder]).

### K3: Retorika & Transisi (`[K3:Retorika-Transisi]`)
- **Indikator utama:** Pembuka sapu jagat (*"In today's fast-paced world..."* / *"Di era digital saat ini..."*), frasa metawacana pengisi (*"It is important to note..."*), struktur esai 5 paragraf mekanis, repetisi pembuka, dan penutup simetris (*"In summary..."*, *"Ultimately..."*).
- **Bukti empiris & sekunder:**
  - SlopBench (Roongta et al., 2026): mengukur repetisi pembuka dan ritme paragraf di 18 model (19.928 output).
  - Chakrabarty et al. (ACM CHI 2024; CHI 2025): cerita LLM lulus **3-10x lebih sedikit** tes kreativitas TTCW dibanding penulis profesional dan menampilkan idiosinkrasi eksposisi/klise pada 1.057 paragraf korpus LAMP.
  - Observasi sekunder Indonesia: pembuka klise *"Di era digital saat ini..."* (Jawa Pos, 2025 [Sekunder]).

### K4: Nada & Sikap (`[K4:Nada-Sikap]`)
- **Indikator utama:** *Sycophancy* (pujian pembuka *"Great question!"*, perubahan sikap saat ditantang), *hedging* berlapis (*"While X has benefits, it also poses challenges..."*), netralitas artifisial, normalisasi suara penulis (pengurangan pronomina orang pertama dan kontraksi), antusiasme sopan seragam, kegagalan menangkap hierarki kesantunan bahasa Indonesia, dan *over-informativeness*.
- **Bukti empiris:**
  - Sharma et al. (ICLR 2024): 5 asisten AI terdepan konsisten menunjukkan *sycophancy*, menurunkan akurasi hingga **27%** saat ditantang pengguna.
  - OpenAI (April 2025): pembaruan GPT-4o terpaksa ditarik (*rollback*) akibat optimasi umpan balik jangka pendek yang memicu pujian tidak tulus.
  - van Nuenen (2026): penyuntingan 300 narasi pribadi oleh GPT-5.4, Claude, dan Gemini konsisten menurunkan pronomina orang pertama dan kontraksi percakapan.
  - Bagaskara et al. (SENAM Universitas Ma Chung, 2026): pada 69 respons bahasa Indonesia, ChatGPT dan Gemini kerap gagal menangkap hierarki kesantunan lokal dan Gemini rentan *over-informativeness*.
  - IndoSafety (EMNLP 2025): keluaran/terjemahan LLM bahasa Indonesia tetap membutuhkan suntingan manual agar konteks budaya terasa alami.

### K5: Format & Tanda Baca (`[K5:Format-Tanda-Baca]`)
- **Indikator utama:** Pemakaian *em-dash* (`—`) berlebihan yang jarang muncul dalam tulisan alami bahasa Indonesia, daftar poin seragam berfrasa tebal di awal diikuti titik dua (**Label:** penjelasan), heading simetris mekanis, elaborasi tanda baca berlebih, dan minimnya penanda ekspresif alami.
- **Bukti empiris & sekunder:**
  - van Nuenen (2026): penyuntingan LLM meningkatkan elaborasi tanda baca secara konsisten.
  - Thoughtworks (2026 [Sekunder]): evaluasi FTPO-V2 mencatat efek samping peningkatan *em-dash* dan format Markdown.
  - Observasi komunitas: daftar poin berfrasa tebal dan heading mekanis (Wikipedia AISIGNS [Sekunder]); *em-dash* tidak lazim di bahasa Indonesia alami (Assamad, 2025 [Sekunder]); kelebihan koma/titik koma dan minim penanda ekspresif (Mahendradita, 2025 [Sekunder]).

---

## 3. Mekanisme Penyebab & Prinsip Mitigasi dari Riset

### Mekanisme Penyebab (Pemisahan Epistemik)
- **Terbukti empiris:**
  - *Mode & diversity collapse* akibat RLHF/DPO (Kirk et al., 2023; O'Mahony et al., 2024; Padmakumar & He, 2024; Doshi & Hauser, 2024: kebaruan individu +8,1% tetapi kemiripan antar-karya +8,9% hingga +10,7%).
  - *Typicality bias* penilai manusia (Zhang et al., 2025).
  - *Verbosity / length bias* pada *reward model* (Singhal et al., COLM 2024).
  - *Sycophancy* akibat optimasi preferensi jangka pendek (Sharma et al., 2024; OpenAI, 2025).
  - Degenerasi *maximum likelihood* dan *probability sharpening* pada *decoding* (Holtzman et al., 2020; Nguyen et al., ICLR 2025 Oral).
  - Efek *Artificial Hivemind* lintas model (Jiang et al., NeurIPS 2025 Oral) dan interferensi *English accent* / *translationese* pada bahasa non-Inggris (Guo et al., ACL 2025; Valentini et al., COLM 2026).
- **Terbukti pada skenario terbatas / masih diperdebatkan:** *Model collapse* akibat data sintetis rekursif terbukti pada penggantian penuh (Shumailov et al., *Nature* 2024; Borji, 2024), tetapi keparahannya di web nyata masih diperdebatkan.
- **Masih hipotesis:** Kausalitas demografi pekerja anotasi (*Nigerian English*) untuk kata *"delve"*.

### Prinsip Mitigasi Berbasis Bukti (Acuan Mode 1)
1. **Hindari larangan negatif telanjang (*Pink Elephant Problem*):** Menyebut kata/pola terlarang di prompt sering gagal atau berbalik arah (Castricato et al., 2024; Paech et al., 2026). Selalu pasangkan larangan dengan contoh pengganti positif (*style exemplars*) yang lebih stabil (Reif et al., 2022).
2. **Gunakan eksplorasi kandidat (*Verbalized Sampling*):** Meminta beberapa kandidat beragam beserta distribusinya menaikkan keragaman **1,6-2,1x** dan memulihkan **66,8%** keragaman model dasar (Zhang et al., 2025).
3. **Prioritaskan penyuntingan manusia dan inspeksi stilistik:** Suntingan ahli manusia adalah standar emas (Chakrabarty et al., CHI 2025), namun tetap perlu pengecekan stilistik karena jejak LLM dapat bertahan pasca-*post-editing* (arXiv:2604.24444, 2026).
4. **Jangan mengandalkan detektor biner otomatis sebagai bukti tunggal:** Detektor komersial mencatat rata-rata **61,22%** *false positive* pada esai TOEFL non-native dengan **97,8%** (89/91 esai) ditandai AI oleh setidaknya satu detektor (Liang et al., 2023), runtuh dari **70,3% ke 4,6%** saat diparafrase (Krishna et al., NeurIPS 2023), dan melemah pada teks pendek serta hibrida *AI-edited* (Wu et al., 2024; Shan et al., EMNLP 2026). Di konteks bahasa Indonesia, uji ZeroGPT pada teks akademik oleh Falaq (Jurnal Cahaya Edukasi, 2026) hanya mencapai akurasi keseluruhan **37,5%** (dengan *false positive* tinggi pada teks mahasiswa). Sebagai alternatif evaluasi, gunakan pelacakan riwayat revisi (*version-history tracking*) dan wawancara pemahaman isi.
5. **Waspadai batas *prompting* multi-putaran & *trade-off* inferensi:** Instruksi anti-*sycophancy* di prompt cenderung kembali melemah pada percakapan multi-putaran saat pengguna menantang model. Sementara di level *sampling*, *Antislop Sampler* efektif menekan 8.000+ pola namun *backtracking* ekstrem dapat menurunkan kecepatan (*throughput*) inferensi secara tajam (Paech et al., 2025/2026). Untuk bahasa Indonesia, studi **Cendol** (Cahyawijaya et al., ACL 2024) menunjukkan adaptasi ringan seperti LoRA di atas model global tidak cukup menggantikan fondasi kosakata dan data instruksi lokal.

---

## 4. Celah Riset Khusus Bahasa Indonesia (Wajib Diakui di Seluruh Skill)

Berdasarkan dokumen riset utama hingga akhir 2026, terdapat empat keterbatasan bukti empiris untuk bahasa Indonesia:
1. Belum ada studi *excess vocabulary* atau leksikon *slop* kuantitatif bahasa Indonesia terhadap korpus manusia pra-2022.
2. Belum ada studi stilometri komputasional lintas model dan lintas genre bahasa Indonesia (riset lokal baru mencakup klasifikasi biner IndoBERT oleh Yudiantoro et al., 2026 dan studi pragmatik skala kecil oleh Bagaskara et al., 2026).
3. Belum ada pengukuran kuantitatif *translationese* LLM khusus bahasa Indonesia.
4. Evaluasi detektor pada teks bahasa Indonesia masih terbatas pada skala kecil satu detektor (mis. Falaq, 2026 pada ZeroGPT), sehingga uji keadilan (*fairness*) lintas register (baku vs. kolokial/daerah), metrik atribusi kolaborasi hibrida manusia-AI, dan dampak jangka panjang homogenisasi kognitif masih terbuka.

**Implikasi operasional untuk seluruh file skill:** Setiap aturan operasional tambahan, ambang batas numerik penyuntingan, daftar padanan frasa Indonesia spesifik genre, dan bobot rubrik audit yang tidak tercantum eksplisit dalam dokumen riset WAJIB ditandai dengan `[Asumsi]` atau `[Belum terverifikasi di sumber]`.

---

## 5. Rubrik Tingkat Keparahan Baku untuk Mode Audit `[Asumsi]`

Karena dokumen riset utama belum menetapkan ambang numerik baku untuk tingkat keparahan per kategori pada teks bahasa Indonesia, seluruh skill menggunakan skala operasional tiga tingkat berikut `[Asumsi]`:

- **Ringan (1):** Pola muncul 1 kali secara terisolasi tanpa mengganggu alur baca atau suara penulis.
- **Sedang (2):** Pola muncul 2 sampai 3 kali dalam satu bagian/halaman, mulai terasa mekanis atau menonjolkan jejak kalke.
- **Berat (3):** Pola muncul berulang secara sistematis (>3 kali atau mendominasi struktur paragraf/dialog), mengaburkan suara manusia, atau memicu bias nada (*sycophancy* / *over-informativeness*).
