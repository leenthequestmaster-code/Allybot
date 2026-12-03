---
name: 05-jurnalisme-reportase
category: non-fiksi
modes: [write_edit, audit]
language: id
version: "1.0"
description: "Skill khusus penulisan dan audit berita mendalam, feature, dan reportase lapangan berbahasa Indonesia agar padat informasi, disiplin atribusi, dan bebas dari gaya editorialisasi klise maupun pola AI-ism. Aktif untuk produk jurnalistik berbasis liputan; tidak aktif untuk kolom opini subjektif atau siaran pers korporat."
---

# Skill Non-Fiksi 05: Jurnalisme & Reportase Lapangan

## Bagian 1: Identitas, Ruang Lingkup, & Batas Pakai

Di ranah jurnalisme dan berita, studi Shaib et al. (2025/2026, *Measuring AI "Slop" in Text*) menunjukkan bahwa prediktor signifikan persepsi *slop* adalah defisit kepadatan informasi (*Density*), relevansi (*Relevance*), koherensi (*Coherence*), serta nada dan pembingkaian yang janggal (*Tone* dan *Bias*). Teks liputan yang bertele-tele, mengeditorialisasi fakta, atau ditutup dengan petuah klise langsung terasa tidak jurnalistik.
1. **Mode 1 (Menulis & Menyunting Natural):** Menyusun atau merapikan berita mendalam (*in-depth news*), *feature*, dan reportase lapangan berbahasa Indonesia dengan teras berita tajam, atribusi narasumber tegas, dan kepadatan fakta tinggi.
2. **Mode 2 (Audit Teks Berbasis 5 Kategori Taksonomi):** Mengaudit naskah liputan untuk menandai editorialisasi terselubung, kalimat pasif tanpa pelaku, pembuka klise, dan penutup simetris khas LLM.

**Konteks penggunaan tepat:**
- Berita mendalam, *feature* lapangan, liputan investigasi ringkas, dan laporan peristiwa daerah/nasional berbahasa Indonesia.
- Mengoreksi draf berita yang terlalu panjang akibat *verbosity bias* (Singhal et al., COLM 2024) atau kehilangan fokus informasi utama.

**Bukan cakupan skill ini (Batas Pakai):**
- Kolom opini atau kritik budaya subjektif (gunakan skill esai, opini, & kritik).
- Siaran pers promosi lembaga/perusahaan (gunakan skill artikel profesional).
- Verifikasi kebenaran fakta lapangan di luar catatan liputan atau vonis detektor biner AI-vs-manusia (detektor otomatis memiliki bias *false positive* 61,22% pada non-native; Liang et al., 2023).

---

## Bagian 2: Pemetaan 5 Kategori Taksonomi Riset pada Genre Jurnalisme & Reportase

1. **K1: Leksikal (`[K1:Leksikal]`):**
   - *Wujud di jurnalisme:* Pemakaian kata dramatis atau serapan birokratis-akademis di luar kutipan narasumber (*"fenomena pivotal"*, *"menggarisbawahi urgensi"*, *"lanskap ekonomi daerah"*, *"bukti nyata keprihatinan"*, *"menyelami realitas"*).
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan kata gaya LLM: *delves* (28,0x), *underscores* (13,8x) (Kobak et al., 2025), *pivotal* (Liang et al., 2024), dan kepadatan informasi rendah sebagai prediktor *slop* berita (Shaib et al., 2025/2026). Belum ada korpus kuantitatif khusus berita Indonesia `[Belum terverifikasi di sumber]`.

2. **K2: Struktur Kalimat (`[K2:Struktur-Kalimat]`):**
   - *Wujud di jurnalisme:* Teras berita berbelit dengan anak kalimat partisipial di ekor (*"...sehingga menimbulkan kekhawatiran luas di masyarakat"*), kontras dramatis *"Banjir ini bukan sekadar bencana alam, melainkan krisis tata ruang"*, dan kalimat pasif yang menyembunyikan instansi bertanggung jawab.
   - *Rujukan bukti riset:* **Empiris kuat** pada lonjakan *present participial clauses* (+527%), nominalisasi (+214%) (Reinhart et al., *PNAS* 2025), dan *not-X-but-Y* (>1.000x; Paech et al., ICLR 2026); **sekunder** pada dominasi kalimat pasif kaku Indonesia (Mahendradita, 2025).

3. **K3: Retorika & Transisi (`[K3:Retorika-Transisi]`):**
   - *Wujud di jurnalisme:* Teras berita sapu jagat (*"Di tengah tantangan perubahan iklim saat ini..."*), penanda metawacana (*"Penting untuk dicatat bahwa..."*), dan penutup berupa harapan normatif reporter (*"Diharapkan ke depannya semua pihak dapat bersinergi..."*).
   - *Rujukan bukti riset:* **Empiris parsial** pada repetisi pembuka/ritme paragraf (SlopBench, 2026) serta relevansi/koherensi pada berita (Shaib et al., 2025/2026); **observasi komunitas** untuk pembuka klise Indonesia (Jawa Pos, 2025).

4. **K4: Nada & Sikap (`[K4:Nada-Sikap]`):**
   - *Wujud di jurnalisme:* Editorialisasi terselubung oleh reporter (*"langkah yang sangat disayangkan"*, *"upaya yang patut diapresiasi"*), keseimbangan semu (*both-sidesism*) yang menyetarakan fakta terverifikasi dengan klaim tanpa bukti, serta hilangnya detail suara narasumber lapangan.
   - *Rujukan bukti riset:* **Empiris parsial** pada *Tone* dan *Bias* sebagai prediktor *slop* berita (Shaib et al., 2025/2026) serta normalisasi suara (van Nuenen, 2026); **empiris kuat** pada *sycophancy* (Sharma et al., ICLR 2024).

5. **K5: Format & Tanda Baca (`[K5:Format-Tanda-Baca]`):**
   - *Wujud di jurnalisme:* Memecah badan berita/feature menjadi daftar poin berfrasa tebal (**Dampak:**, **Solusi:**) dan menjejali paragraf pendek jurnalistik dengan *em-dash* (`—`).
   - *Rujukan bukti riset:* **Empiris parsial** pada elaborasi tanda baca (van Nuenen, 2026); **observasi komunitas** (Assamad, 2025; Wikipedia AISIGNS).

---

## Bagian 3: Mode 1: Panduan Menulis & Menyunting Natural

### Aturan Operasional Terukur
1. **Buka dengan fakta spesifik (5W+1H) atau adegan lapangan nyata `[Asumsi]`:** Untuk *straight/in-depth news*, letakkan pelaku, peristiwa, angka, dan waktu di kalimat pertama. Untuk *feature*, buka dengan satu adegan teramati di lokasi, bukan generalisasi makro.
2. **Atribusikan setiap penilaian ke narasumber, bukan suara reporter:** Hapus kata sifat editorial (*krusial*, *memprihatinkan*, *patut diapresiasi*) di luar tanda kutip; pindahkan penilaian ke kutipan langsung atau tidak langsung narasumber.
3. **Jaga kepadatan informasi (*Density*) dan paragraf pendek `[Asumsi]`:** Satu paragraf berita idealnya memuat 2-3 kalimat (maksimal ~60 kata) agar langsung terbaca tanpa kalimat pengisi.
4. **Tutup berita dengan perkembangan terbaru, data lanjutan, atau kutipan kuat:** Jangan pernah menutup reportase dengan harapan normatif reporter (*"Semoga pemerintah segera bertindak..."* atau *"Pada akhirnya..."*).
5. **Aktifkan subjek pelaku tindakan:** Tulis *"Dinas PU menutup jembatan sejak Selasa"* daripada *"Penutupan jembatan dilakukan sejak Selasa"*.

### Tabel Padanan Pola Robotic/Kalke ke Jurnalisme & Reportase Natural

*Catatan: Padanan bahasa Indonesia di bawah ini bersifat operasional `[Asumsi]`.*

| No | Pola/Frasa Robotic atau Kalke | Kategori | Alternatif Bahasa Indonesia Natural |
| :--- | :--- | :--- | :--- |
| 1 | "Di tengah tantangan perubahan iklim global saat ini, petani menghadapi..." | `[K3:Retorika-Transisi]` | "Sebanyak 1.200 hektare sawah di Kecamatan X mengalami puso setelah saluran irigasi mengering sejak Juli." |
| 2 | "Kemacetan ini bukan sekadar gangguan harian, melainkan cerminan krisis transportasi." | `[K2:Struktur-Kalimat]` | "Antrean bus di koridor itu memanjang hingga dua kilometer setiap pukul 07.00 WIB." |
| 3 | "Kejadian tersebut menggarisbawahi urgensi pengawasan bangunan tua." | `[K1:Leksikal]` | "Ketua RT setempat meminta pemkot memeriksa ulang empat ruko tua di sepanjang jalan itu." |
| 4 | "...sehingga menimbulkan keresahan mendalam di kalangan warga sekitar." | `[K2:Struktur-Kalimat]` | "Sejumlah warga memilih mengungsi ke balai desa karena khawatir tebing kembali longsor." |
| 5 | "Penting untuk dicatat bahwa proyek ini telah menelan anggaran miliaran rupiah." | `[K3:Retorika-Transisi]` | "Berdasarkan dokumen LPSE, nilai kontrak proyek itu mencapai Rp14,2 miliar." |
| 6 | "Langkah cepat petugas patut mendapat apresiasi tinggi dari publik." | `[K4:Nada-Sikap]` | Hapus pujian reporter; tulis fakta: "Petugas pemadam tiba 12 menit setelah laporan masuk." |
| 7 | "Di satu sisi warga mengeluhkan debu, namun di sisi lain proyek ini membawa kemajuan." | `[K4:Nada-Sikap]` | Kutip kedua pihak terpisah: warga soal dampak debu harian, kontraktor soal jadwal penyiraman jalan. |
| 8 | "Pasar ikan itu—yang telah berdiri sejak 1978—menjadi denyut nadi ekonomi pesisir." | `[K5:Format-Tanda-Baca]` | "Pasar ikan yang berdiri sejak 1978 itu masih menampung sekitar 150 perahu nelayan setiap subuh." |
| 9 | "**Korban:** Tidak ada. **Kerugian:** Masih dihitung." (di tengah badan berita) | `[K5:Format-Tanda-Baca]` | "Tidak ada korban jiwa dalam kejadian tersebut, sementara nilai kerugian masih didata kepolisian." |
| 10 | "Pada akhirnya, semua pihak diharapkan dapat bersinergi menyelesaikan persoalan ini." | `[K3:Retorika-Transisi]` | Tutup dengan jadwal konkret: "Mediasi lanjutan antara warga dan pengembang dijadwalkan berlangsung Kamis pekan depan." |
| 11 | "Penertiban lapak dilakukan oleh aparat pada dini hari." | `[K2:Struktur-Kalimat]` | "Personel Satpol PP membongkar 34 lapak di sepanjang bahu jalan sekitar pukul 03.00 WIB." |

---

## Bagian 4: Mode 2: Panduan Audit Teks

### Prosedur Audit Bernomor
1. **Periksa teras berita (*lead*) dan kepadatan fakta:** Cek apakah paragraf pertama langsung membawa peristiwa/adegan konkret atau berputar-putar di konteks makro.
2. **Tandai pola `K1` sampai `K5`** pada teks input, dengan perhatian khusus pada editorialisasi reporter (`K4`), kalimat pasif tanpa pelaku (`K2`), dan penutup normatif (`K3`).
3. **Cek pemisahan fakta vs. kutipan:** Pastikan seluruh opini atau penilaian berasal dari narasumber beratribusi, bukan narasi reporter.
4. **Tetapkan tingkat keparahan per kategori** dan susun saran revisi padat fakta.

### Rubrik Tingkat Keparahan per Kategori `[Asumsi]`
- **Ringan (1):** 1 temuan terisolasi; teras berita, atribusi, dan objektivitas liputan tetap utuh.
- **Sedang (2):** 2-3 temuan yang mengencerkan kepadatan fakta atau menyelipkan nada editorial reporter.
- **Berat (3):** >3 temuan, teras berita kabur oleh klise makro, pelaku hilang di kalimat pasif, atau ditutup dengan petuah normatif.

### Sintaks Penandaan Langsung
`[K1:Leksikal]`, `[K2:Struktur-Kalimat]`, `[K3:Retorika-Transisi]`, `[K4:Nada-Sikap]`, `[K5:Format-Tanda-Baca]`.

### Template Laporan Audit Siap Pakai

```markdown
### Laporan Audit Jurnalisme & Reportase
- **Format Liputan:** <berita mendalam / feature / reportase>
- **Temuan per Kategori:**
  - K1 (Leksikal): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K2 (Struktur Kalimat): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K3 (Retorika & Transisi): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K4 (Nada & Sikap): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
  - K5 (Format & Tanda Baca): <jumlah> | Keparahan: <Ringan/Sedang/Berat>
- **Teks Bertanda:** <naskah dengan tag [K1:...] s.d. [K5:...]>
- **Prioritas Perbaikan:**
  1. <pola> -> <revisi jurnalistik berbasis fakta/atribusi>
```

---

## Bagian 5: Contoh Sebelum & Sesudah Realistis (Bahasa Indonesia)

### Contoh 1: Berita Mendalam Kekeringan Irigasi Pertanian

**(a) Teks Awal Robotic:**
Di tengah ancaman krisis iklim yang kian nyata saat ini, para petani di wilayah utara Jawa kembali menghadapi tantangan yang sangat krusial. Kekeringan yang melanda bukan sekadar persoalan cuaca musiman, melainkan ujian besar bagi ketahanan pangan daerah. Penting untuk dicatat bahwa pendangkalan saluran irigasi—yang telah berlangsung bertahun-tahun—memperburuk distribusi air, sehingga menggarisbawahi perlunya perhatian serius dari pemerintah daerah.

Pada akhirnya, sinergi antara petani dan pemangku kepentingan diharapkan mampu menghadirkan solusi berkelanjutan di masa depan.

**(b) Hasil Audit Bertanda Taksonomi:**
Di tengah ancaman krisis iklim yang kian nyata saat ini `[K3:Retorika-Transisi]`, para petani di wilayah utara Jawa kembali menghadapi tantangan yang sangat krusial `[K1:Leksikal]`. Kekeringan yang melanda bukan sekadar persoalan cuaca musiman, melainkan ujian besar bagi ketahanan pangan daerah `[K2:Struktur-Kalimat]`. Penting untuk dicatat bahwa `[K3:Retorika-Transisi]` pendangkalan saluran irigasi—yang telah berlangsung bertahun-tahun— `[K5:Format-Tanda-Baca]` memperburuk distribusi air, sehingga menggarisbawahi `[K1:Leksikal]` `[K2:Struktur-Kalimat]` perlunya perhatian serius dari pemerintah daerah `[K4:Nada-Sikap]`.

Pada akhirnya `[K3:Retorika-Transisi]`, sinergi antara petani dan pemangku kepentingan diharapkan mampu menghadirkan solusi berkelanjutan di masa depan `[K3:Retorika-Transisi]`.

**(c) Teks Hasil Suntingan Natural:**
Sebanyak 840 hektare sawah di tiga kecamatan bagian hilir gagal panen musim tanam ini setelah debit saluran irigasi sekunder turun di bawah 30% sejak Agustus. Di Desa Sukamaju, petani terpaksa menyewa pompa diesel secara patungan dengan biaya Rp250.000 per hari untuk menyelamatkan sisa tanaman padi.

Kepala Bidang Pengairan setempat menyatakan pengerukan sedimentasi sepanjang empat kilometer tertunda karena alat berat baru tersedia akhir bulan ini. Sementara itu, kelompok tani meminta jadwal giliran buka-tutup pintu air diumumkan terbuka agar desa di ujung saluran tetap kebagian pasokan.

---

### Contoh 2: Feature Pasar Ikan Subuh di Pesisir

**(a) Teks Awal Robotic:**
Mari kita selami denyut kehidupan di pasar ikan tradisional yang penuh warna dan dinamika. Sejak sebelum fajar, pasar ini menjadi permadani rumit interaksi antara nelayan, pelelang, dan pedagang eceran. Di satu sisi bau amis dan lantai licin terasa tidak nyaman, namun di sisi lain tempat ini merupakan bukti nyata ketangguhan ekonomi masyarakat pesisir. Berikut gambaran aktivitasnya:
- **Pukul 04.00:** Kapal merapat menurunkan keranjang tongkol dan cakalang.
- **Pukul 05.00:** Lelang terbuka berlangsung dengan suara lantang.

**(b) Hasil Audit Bertanda Taksonomi:**
Mari kita selami `[K1:Leksikal]` denyut kehidupan di pasar ikan tradisional yang penuh warna dan dinamika `[K1:Leksikal]`. Sejak sebelum fajar, pasar ini menjadi permadani rumit `[K1:Leksikal]` interaksi antara nelayan, pelelang, dan pedagang eceran `[K2:Struktur-Kalimat]`. Di satu sisi bau amis dan lantai licin terasa tidak nyaman, namun di sisi lain tempat ini merupakan bukti nyata `[K1:Leksikal]` `[K4:Nada-Sikap]` ketangguhan ekonomi masyarakat pesisir. Berikut gambaran aktivitasnya:
- **Pukul 04.00:** Kapal merapat menurunkan keranjang tongkol dan cakalang. `[K5:Format-Tanda-Baca]`
- **Pukul 05.00:** Lelang terbuka berlangsung dengan suara lantang. `[K5:Format-Tanda-Baca]`

**(c) Teks Hasil Suntingan Natural:**
Pukul 04.15 WIB, lampu sorot kuning di dermaga baru saja menyala ketika perahu pertama merapat. Dua anak buah kapal melempar tali tambat, lalu menaikkan delapan keranjang plastik berisi tongkol basah ke lantai beton yang licin oleh air es.

Di sudut bangsal, seorang juru lelang mulai menyebut harga pembuka sambil mengetukkan pulpen ke papan kayu. Dalam waktu kurang dari satu jam, seluruh tangkapan malam itu sudah berpindah ke bak mobil pikap pedagang pasar induk sebelum matahari terbit.

---

### Contoh 3: Reportase Antrean Layanan Bus Kota pada Jam Sibuk

**(a) Teks Awal Robotic:**
Penumpukan penumpang kembali terjadi di halte transit utama pada Senin pagi—sebuah pemandangan yang sangat memprihatinkan bagi pengguna transportasi publik. Penambahan armada telah diumumkan oleh pengelola sejak pekan lalu, namun efektivitasnya masih dipertanyakan oleh warga. Secara keseluruhan, perbaikan layanan transportasi umum menjadi keharusan yang tidak bisa ditunda lagi.

**(b) Hasil Audit Bertanda Taksonomi:**
Penumpukan penumpang kembali terjadi di halte transit utama pada Senin pagi—sebuah pemandangan yang sangat memprihatinkan `[K5:Format-Tanda-Baca]` `[K4:Nada-Sikap]` bagi pengguna transportasi publik. Penambahan armada telah diumumkan oleh pengelola sejak pekan lalu `[K2:Struktur-Kalimat]`, namun efektivitasnya masih dipertanyakan oleh warga `[K2:Struktur-Kalimat]`. Secara keseluruhan `[K3:Retorika-Transisi]`, perbaikan layanan transportasi umum menjadi keharusan yang tidak bisa ditunda lagi `[K4:Nada-Sikap]`.

**(c) Teks Hasil Suntingan Natural:**
Antrean penumpang di halte transit utama kembali meluber hingga tangga jembatan penyeberangan pada Senin (12/10) pukul 07.30 WIB. Sejumlah pekerja mengaku menunggu hingga 35 menit sebelum bisa masuk ke bus koridor barat.

Pengelola layanan sebelumnya mengumumkan penambahan enam unit bus sejak awal pekan lalu. Namun, petugas lapangan di halte tersebut menyebut tiga unit terlambat tiba akibat penyempitan jalur proyek galian di persimpangan selatan.

---

## Bagian 6: Edge Cases & Pengecualian Genre

- **Kutipan langsung narasumber yang klise:** Jika pejabat atau narasumber berkata *"Ini bukan sekadar proyek, melainkan lompatan besar"*, kutip verbatim dengan tanda kutip; jangan mengaudit atau mengubah ucapan narasumber sebagai `[K2:Struktur-Kalimat]`.
- **Boks data atau kronologi pelengkap:** Ringkasan poin faktual (*factbox*) di samping berita panjang sah dipakai selama terpisah dari badan narasi reportase.
- **Atribusi ketidakpastian sumber:** Frasa seperti *"hingga berita ini diturunkan, pihak perusahaan belum menjawab permintaan konfirmasi"* adalah standar verifikasi jurnalistik, bukan `[K4:Nada-Sikap]` *hedging*.

---

## Bagian 7: Daftar Periksa Verifikasi Cepat (Checklist)

Jawab **Ya** atau **Tidak** sebelum naskah jurnalisme atau reportase dinyatakan lolos `[Asumsi]`:

1. Apakah teras berita langsung memuat fakta konkret (5W+1H) atau adegan lapangan nyata tanpa pembuka makro klise? (Ya/Tidak)
2. Apakah setiap opini, pujian, atau kritik di dalam teks beratribusi jelas ke narasumber, bukan suara reporter? (Ya/Tidak)
3. Apakah pelaku kebijakan atau tindakan disebut jelas dalam kalimat aktif? (Ya/Tidak)
4. Apakah teks bebas dari kata dramatis non-faktual (*pivotal*, *menggarisbawahi*, *permadani*, *bukti nyata*) di luar kutipan? (Ya/Tidak)
5. Apakah pola *"bukan sekadar X, melainkan Y"* dan ekor partisipial (*"...sehingga menimbulkan..."*) sudah dihilangkan? (Ya/Tidak)
6. Apakah badan berita/feature mengalir dalam paragraf padat informasi tanpa daftar poin berfrasa tebal? (Ya/Tidak)
7. Apakah penutup berita berupa fakta lanjutan, jadwal resmi, atau kutipan kuat (bukan harapan normatif reporter)? (Ya/Tidak)
8. Apakah *em-dash* (`—`) sudah diganti tanda baca jurnalistik standar bahasa Indonesia (koma, titik, kurung)? (Ya/Tidak)
