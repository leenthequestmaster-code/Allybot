export interface CommandHelpEntry {
  readonly summary: string
  readonly description: string
  readonly usage: string
  readonly examples: readonly string[]
  readonly note?: string
  readonly type: 'Q' | 'R' | 'N' | 'C'
}

export const COMMAND_HELP_MAP: Readonly<Record<string, CommandHelpEntry>> = {
  // --- SEARCH & TOOLS ---
  google: {
    summary: 'Cari jawaban dan rangkuman informasi dari Google',
    description: 'Cari informasi penting dan jawaban praktis langsung dari Google tanpa perlu membuka peramban web.',
    usage: 'Format: !google <pertanyaan atau kata kunci>',
    examples: ['!google resep sayur lodeh praktis', '!google jadwal libur nasional tahun ini'],
    type: 'Q',
  },
  image: {
    summary: 'Cari foto atau gambar yang relevan dari internet',
    description: 'Temukan gambar atau foto berkualitas sesuai kata kunci yang kamu masukkan dari mesin pencari.',
    usage: 'Format: !image <nama gambar yang dicari>',
    examples: ['!image pemandangan gunung bromo', '!image kucing anggora lucu'],
    type: 'Q',
  },
  wiki: {
    summary: 'Baca penjelasan artikel lengkap dari Wikipedia',
    description: 'Buka ensiklopedia Wikipedia berbahasa Indonesia untuk mempelajari istilah, tokoh sejarah, atau peristiwa penting.',
    usage: 'Format: !wiki <topik atau istilah>',
    examples: ['!wiki planet mars', '!wiki candi borobudur'],
    type: 'Q',
  },
  gempa: {
    summary: 'Gempa terkini di sekitar Indonesia',
    description: 'Lihat gempa terbaru dari USGS. Cek BMKG untuk peringatan resmi gempa dan tsunami.',
    usage: 'Format: !gempa',
    examples: ['!gempa'],
    type: 'N',
  },
  buku: {
    summary: 'Cari buku di Open Library',
    description: 'Lihat penulis, tahun terbit, tautan, dan sampul bila tersedia.',
    usage: 'Format: !buku <judul atau penulis>',
    examples: ['!buku Laskar Pelangi'],
    type: 'Q',
  },
  lagu: {
    summary: 'Cari lagu di iTunes',
    description: 'Lihat judul, artis, dan tautan cuplikan 30 detik bila tersedia.',
    usage: 'Format: !lagu <judul atau artis>',
    examples: ['!lagu Duka Last Child'],
    type: 'Q',
  },
  nasihat: {
    summary: 'Nasihat acak',
    description: 'Baca nasihat berbahasa Inggris dari Advice Slip.',
    usage: 'Format: !nasihat',
    examples: ['!nasihat'],
    type: 'N',
  },
  negara: {
    summary: 'Cari negara di REST Countries',
    description: 'Lihat ibu kota, kawasan, dan jumlah penduduk dari data REST Countries v4.',
    usage: 'Format: !negara <nama Inggris atau kode negara>',
    examples: ['!negara Indonesia'],
    type: 'Q',
  },
  puzzle: {
    summary: 'Teka-teki harian Chess.com',
    description: 'Lihat posisi awal dan buka tautan Chess.com untuk mencoba solusi.',
    usage: 'Format: !puzzle',
    examples: ['!puzzle'],
    type: 'N',
  },
  cuaca: {
    summary: 'Pantau prakiraan cuaca terkini di kotamu',
    description: 'Cek suhu udara, angin, dan kondisi cuaca hari ini di kota tujuan.',
    usage: 'Format: !cuaca <nama kota>',
    examples: ['!cuaca Bandung', '!cuaca Jakarta'],
    type: 'C',
  },
  anime: {
    summary: 'Cari anime berdasarkan judul',
    description: 'Lihat jumlah episode, status, dan skor dari Jikan. Gunakan !animeart untuk membuat gambar.',
    usage: 'Format: !anime <judul>',
    examples: ['!anime Frieren'],
    type: 'Q',
  },
  deal: {
    summary: 'Cari diskon game di CheapShark',
    description: 'Lihat hingga lima penawaran game dengan harga dalam USD.',
    usage: 'Format: !deal [judul game]',
    examples: ['!deal Portal'],
    type: 'C',
  },
  joke: {
    summary: 'Baca lelucon acak dari JokeAPI',
    description: 'Lelucon berbahasa Inggris dengan filter aman.',
    usage: 'Format: !joke',
    examples: ['!joke'],
    type: 'N',
  },
  libur: {
    summary: 'Lihat hari libur nasional Indonesia',
    description: 'Cek kalender Nager.Date untuk tahun pilihan atau tahun berjalan di Jakarta.',
    usage: 'Format: !libur [tahun]',
    examples: ['!libur 2026'],
    type: 'C',
  },
  reaction: {
    summary: 'Kirim GIF reaksi dari NekosBest',
    description: 'Ketik !reaction untuk melihat kategori yang tersedia.',
    usage: 'Format: !reaction <kategori>',
    examples: ['!reaction hug'],
    type: 'Q',
  },
  trace: {
    summary: 'Kenali anime dari tangkapan layar',
    description: 'Kirim atau balas gambar hingga 3 MB untuk dicocokkan oleh trace.moe.',
    usage: 'Balas gambar dengan !trace',
    examples: ['!trace'],
    type: 'R',
  },
  kurs: {
    summary: 'Konversi mata uang via Frankfurter',
    description: 'Gunakan kode mata uang tiga huruf. Jumlah default adalah satu.',
    usage: 'Format: !kurs [jumlah] <asal> [tujuan]',
    examples: ['!kurs 100 usd idr'],
    type: 'Q',
  },
  pin: {
    summary: 'Temukan ide foto dan inspirasi gaya dari Pinterest',
    description: 'Cari hingga 10 gambar estetik, desain rumah, dan inspirasi gaya sekaligus dari Pinterest (otomatis jadi album untuk 2-10 gambar).',
    usage: 'Format: !pin <kata kunci> [1-10] (gunakan tanda kutip jika kata kunci berakhir angka)',
    examples: ['!pin dekorasi ruang tamu minimalis', '!pin cyberpunk 5', '!pin "persona 5" 4'],
    type: 'Q',
  },
  pixiv: {
    summary: 'Cari gambar ilustrasi dan karya seni dari Pixiv',
    description: 'Temukan hingga 10 karya ilustrasi anime, pemandangan, dan karya digital sekaligus dari Pixiv (otomatis jadi album untuk 2-10 gambar).',
    usage: 'Format: !pixiv <kata kunci> [1-10] (gunakan tanda kutip jika kata kunci berakhir angka)',
    examples: ['!pixiv pemandangan senja', '!pixiv raiden shogun 4', '!pixiv "fate grand order" 5'],
    type: 'Q',
  },
  ss: {
    summary: 'Lihat tangkapan layar tampilan halaman web dari tautan',
    description: 'Ambil gambar tangkapan layar tampilan situs internet secara otomatis tanpa harus mengunjungi web.',
    usage: 'Format: !ss <alamat tautan web>',
    examples: ['!ss https://wikipedia.org'],
    note: 'Hanya mendukung alamat web publik yang dapat diakses umum.',
    type: 'C',
  },
  qr: {
    summary: 'Buat atau pindai kode QR',
    description: 'Buat QR dari teks atau pindai gambar dari URL publik, kiriman, atau balasan lewat goQR.',
    usage: 'Format: !qr <teks> atau !qr read [URL gambar]',
    examples: ['!qr https://google.com', '!qr read', '!qr --text read'],
    note: 'Teks atau gambar dikirim ke goQR, layanan pihak ketiga. Jangan pakai untuk rahasia seperti kata sandi atau token. Maksimal 500 karakter atau gambar PNG, JPEG, GIF di bawah 1 MiB.',
    type: 'C',
  },
  pokemon: {
    summary: 'Cari Pokémon di PokéAPI',
    description: 'Cek tipe, kemampuan, dan statistik dasar Pokémon berdasarkan nama atau nomor.',
    usage: 'Format: !pokemon <nama atau nomor>',
    examples: ['!pokemon pikachu', '!pokemon 25'],
    type: 'Q',
  },
  series: {
    summary: 'Cari serial TV',
    description: 'Lihat ringkasan, genre, dan status serial dari TVmaze.',
    usage: 'Format: !series <judul>',
    examples: ['!series Breaking Bad'],
    type: 'Q',
  },
  arti: {
    summary: 'Cari arti kata bahasa Inggris',
    description: 'Baca definisi dalam bahasa Inggris dari Free Dictionary API.',
    usage: 'Format: !arti <kata bahasa Inggris>',
    examples: ['!arti hello'],
    type: 'Q',
  },
  avatar: {
    summary: 'Buat avatar dari nama',
    description: 'Pilih gaya identicon atau initials dari DiceBear. Gaya bawaan adalah identicon.',
    usage: 'Format: !avatar <nama> | <gaya opsional>',
    examples: ['!avatar Sari', '!avatar Sari Putri | initials'],
    type: 'Q',
  },
  kuis: {
    summary: 'Main kuis pilihan ganda',
    description: 'Jawab pertanyaan bahasa Inggris dari Open Trivia DB dalam dua menit.',
    usage: 'Format: !kuis atau !kuis <A/B/C/D>',
    examples: ['!kuis', '!kuis B'],
    type: 'C',
  },
  ayat: {
    summary: 'Baca ayat Al-Quran dan terjemahan Kemenag RI',
    description: 'Ambil ayat dari AlQuran Cloud. Kosongkan nomor untuk ayat acak.',
    usage: 'Format: !ayat [surah:ayat]',
    examples: ['!ayat 2:255', '!ayat'],
    type: 'C',
  },

  // --- DOWNLOADER & MEDIA ---
  dl: {
    summary: 'Simpan video atau foto dari Instagram, TikTok, Facebook, dan X',
    description: 'Unduh video Reels, TikTok tanpa tanda air, postingan media sosial, serta berkas unduhan langsung ke WhatsApp.',
    usage: 'Format: !dl <tautan postingan media sosial>',
    examples: [
      '!dl https://www.instagram.com/reel/xxx',
      '!dl https://vt.tiktok.com/xxx',
      '!dl https://www.facebook.com/watch?v=xxx',
    ],
    note: 'Untuk video Facebook hanya mendukung format video publik, bukan album foto pribadi.',
    type: 'Q',
  },
  terabox: {
    summary: 'Buka dan simpan berkas atau video dari tautan TeraBox',
    description: 'Ambil berkas atau video yang dibagikan melalui TeraBox tanpa perlu memasang aplikasi tambahan.',
    usage: 'Format: !terabox <tautan berkas TeraBox>',
    examples: ['!terabox https://terabox.app/s/xxx'],
    type: 'Q',
  },
  bypass: {
    summary: 'Buka alamat asli dari pemendek tautan yang terkunci',
    description: 'Buka tujuan akhir tautan yang dipersingkat atau dikunci oleh pengunci media sosial.',
    usage: 'Format: !bypass <tautan pemendek>',
    examples: ['!bypass https://sfl.gl/xxx', '!bypass https://sub2unlock.com/xxx'],
    type: 'Q',
  },
  sc: {
    summary: 'Dengarkan dan simpan lagu favorit dari SoundCloud',
    description: 'Cari rekaman musik di SoundCloud atau unduh langsung berkas audionya dari tautan.',
    usage: 'Format: !sc <judul lagu atau tautan musik>',
    examples: ['!sc lofi hip hop study'],
    type: 'Q',
  },
  yts: {
    summary: 'Telusuri video menarik dari YouTube',
    description: 'Cari daftar video di YouTube berdasarkan judul untuk melihat durasi, penonton, dan tautan tonton.',
    usage: 'Format: !yts <judul video yang dicari>',
    examples: ['!yts panduan belajar berkebun'],
    type: 'Q',
  },
  spotify: {
    summary: 'Dengarkan cuplikan lagu resmi dari katalog Spotify',
    description: 'Cari judul lagu di katalog Spotify untuk memutar pratinjau audio resmi dan melihat informasi artis.',
    usage: 'Format: !spotify <judul lagu atau tautan lagu>',
    examples: ['!spotify Sheila on 7 Sephia'],
    type: 'Q',
  },
  ytmp3: {
    summary: 'Unduh rekaman suara dari video YouTube',
    description: 'Ubah video YouTube menjadi berkas audio agar hemat kuota dan mudah didengarkan di ponsel.',
    usage: 'Format: !ytmp3 <tautan video YouTube>',
    examples: ['!ytmp3 https://youtu.be/xxx'],
    type: 'C',
  },
  ytmp4: {
    summary: 'Unduh rekaman video dari tautan YouTube',
    description: 'Simpan berkas video YouTube dengan kualitas terbaik langsung ke ruang obrolan.',
    usage: 'Format: !ytmp4 <tautan video YouTube>',
    examples: ['!ytmp4 https://youtu.be/xxx'],
    type: 'C',
  },
  tik: {
    summary: 'Simpan video TikTok jernih tanpa tanda air',
    description: 'Unduh video dari tautan TikTok dengan hasil bersih tanpa logo tanda air yang menutupi layar.',
    usage: 'Format: !tik <tautan video TikTok>',
    examples: ['!tik https://vt.tiktok.com/xxx'],
    type: 'C',
  },
  tik2mp3: {
    summary: 'Ambil rekaman musik suara latar dari video TikTok',
    description: 'Ekstrak nada musik atau suara percakapan latar dari video TikTok menjadi pesan audio.',
    usage: 'Format: !tik2mp3 <tautan video TikTok>',
    examples: ['!tik2mp3 https://vt.tiktok.com/xxx'],
    type: 'C',
  },

  // --- STIKER & KREASI MEDIA ---
  sticker: {
    summary: 'Ubah foto/video/GIF menjadi stiker WhatsApp',
    description: 'Ubah gambar, video, atau GIF menjadi stiker. Tambahkan teks tempel atas|bawah; video/GIF dipotong maks 6 detik.',
    usage: 'Balas media dengan !s, atau !sticker <teks atas> | <teks bawah> untuk stiker berteks.',
    examples: ['!s', '!sticker halo | dunia'],
    note: 'Video/GIF di atas 6 detik dipotong dan diberi tahu.',
    type: 'N',
  },
  toimg: {
    summary: 'Ubah stiker diam kembali menjadi berkas foto biasa',
    description: 'Kembalikan stiker diam menjadi gambar. Stiker animasi diarahkan ke !togif/!tovideo agar tidak jadi frame pertama saja.',
    usage: 'Balas stiker diam dengan mengetik !toimg.',
    examples: ['!toimg'],
    type: 'N',
  },
  togif: {
    summary: 'Ubah stiker bergerak menjadi format gambar gerak',
    description: 'Konversi stiker animasi bergerak menjadi format berkas gambar gerak GIF.',
    usage: 'Balas stiker bergerak dengan mengetik !togif.',
    examples: ['!togif'],
    type: 'N',
  },
  toaudio: {
    summary: 'Ambil suara musik atau percakapan dari rekaman video',
    description: 'Pisahkan suara audio dari video yang kamu kirimkan agar bisa didengarkan sebagai pesan suara.',
    usage: 'Balas rekaman video di obrolan dengan mengetik !toaudio.',
    examples: ['!toaudio'],
    type: 'N',
  },
  removebg: {
    summary: 'Buat latar belakang foto menjadi tembus pandang',
    description: 'Hapus latar belakang foto subjek secara rapi dan otomatis tanpa perlu diedit manual.',
    usage: 'Kirim foto dengan keterangan !removebg atau balas foto dengan !removebg.',
    examples: ['!removebg'],
    type: 'N',
  },
  hd: {
    summary: 'Tajamkan foto yang buram agar terlihat lebih jelas',
    description: 'Tingkatkan resolusi gambar atau foto lama yang agak pecah agar garis detailnya kembali tajam.',
    usage: 'Kirim foto dengan keterangan !hd atau balas foto yang ingin dijernihkan dengan !hd.',
    examples: ['!hd'],
    type: 'N',
  },
  smeme: {
    summary: 'Buat stiker meme berteks dari gambar, video/GIF, atau audio/VN',
    description: 'Tambahkan teks atas dan bawah ke gambar, video/GIF/stiker animasi (dipotong maks 6 detik), atau audio/VN yang jadi stiker bersuara dengan gelombang suara (durasi audio mengikuti aslinya). Teks wajib; tanpa teks untuk audio pakai !saudio.',
    usage: 'Balas gambar/video/GIF/audio lalu ketik: !smeme <teks atas> | <teks bawah> [ukuran%]',
    examples: ['!smeme sabar ya | ini ujian hidup', '!smeme ketika VN | jadi stiker bersuara'],
    type: 'C',
  },
  saudio: {
    summary: 'Buat stiker bersuara, opsional berteks',
    description: 'Video langsung jadi stiker bersuara, atau foto/stiker digabung VN/audio. Tambahkan teks tempel atas|bawah.',
    usage: 'Balas video dengan !saudio <teks atas> | <teks bawah>, atau foto/stiker lalu VN.',
    examples: ['!saudio halo | dunia'],
    type: 'C',
  },
  stickerwm: {
    summary: 'Pasang nama kamu sebagai pembuat pada stiker',
    description: 'Ubah gambar/video/GIF/stiker menjadi stiker dengan nama pack dan author kustom. Alias: !take dan !steal.',
    usage: 'Balas media dengan: !swm <nama paket> | <nama pembuat>',
    examples: ['!swm Koleksi Pribadi | Cyrus', '!take Koleksi Pribadi | Cyrus'],
    type: 'C',
  },
  qc: {
    summary: 'Buat gambar kutipan kata berlatar gelembung obrolan',
    description: 'Jadikan pesan tulisan temanmu di obrolan sebagai stiker kartu kutipan lengkap dengan foto profil pengirim.',
    usage: 'Balas pesan teks dengan !qc, atau ketik !qc <teks>',
    examples: ['!qc'],
    type: 'R',
  },
  iqc: {
    summary: 'Buat gambar stiker kutipan dengan tampilan khas ponsel',
    description: 'Ubah teks kutipan obrolan menjadi tampilan gelembung pesan elegan bergaya ponsel modern.',
    usage: 'Balas pesan teks dengan !iqc, atau ketik !iqc <teks>',
    examples: ['!iqc'],
    type: 'R',
  },
  brat: {
    summary: 'Buat gambar teks minimalis berlatar hijau terang',
    description: 'Tulis kalimat singkat dalam format poster teks minimalis berlatar warna hijau terang yang khas.',
    usage: 'Format: !brat <kalimat> atau balas pesan tulisan teman dengan !brat.',
    examples: ['!brat santai dulu kawan'],
    type: 'R',
  },
  bratvid: {
    summary: 'Buat video animasi tulisan bergerak yang menarik',
    description: 'Buat rekaman video singkat dengan animasi penulisan huruf kata demi kata berlatar warna khas.',
    usage: 'Format: !bratvid <kalimat>, atau balas pesan teks dengan !bratvid',
    examples: ['!bratvid semangat beraktivitas', '!bratvid (reply teks)'],
    type: 'R',
  },

  // --- ARTIFICIAL INTELLIGENCE ---
  ai: {
    summary: 'Berbincang santai atau minta bantuan ide ke asisten pintar',
    description: 'Tanyakan jawaban tugas, minta saran solusi, perbaiki tata bahasa, atau diskusikan ide apa pun.',
    usage: 'Format: !ai <pertanyaan atau instruksi>',
    examples: ['!ai buatkan pantun ulang tahun untuk ayah', '!ai jelaskan cara kerja fotosintesis'],
    type: 'R',
  },
  vn: {
    summary: 'Tanya Chlona, jawabannya dikirim sebagai pesan suara',
    description: 'Sama seperti !ai, tapi balasan Chlona dikirim sebagai voice note.',
    usage: 'Format: !vn <pertanyaan atau instruksi>',
    examples: ['!vn ceritakan dongeng singkat sebelum tidur'],
    type: 'R',
  },
  tts: {
    summary: 'Ubah pesan tulisan menjadi suara rekaman audio',
    description: 'Konversi naskah tulisan menjadi ucapan suara bahasa Indonesia yang ramah dan jelas.',
    usage: 'Format: !tts <kalimat yang ingin disuarakan>',
    examples: ['!tts Selamat pagi semuanya, semoga hari kalian menyenangkan'],
    type: 'Q',
  },
  img: {
    summary: 'Buat gambar ilustrasi baru dari kalimat deskripsi',
    description: 'Rancang lukisan dan gambar ilustrasi orisinal secara otomatis hanya dengan menjelaskan wujud objeknya.',
    usage: 'Format: !img <kalimat penggambaran objek>',
    examples: ['!img kucing kecil memakai topi jerami santai di tepi pantai'],
    type: 'C',
  },

  // --- IBADAH & KEAGAMAAN ---
  doa: {
    summary: 'Baca doa sehari-hari lengkap dengan artinya',
    description: 'Temukan doa sehari-hari lengkap dengan lafaz Arab, tulisan latin, dan arti terjemahannya.',
    usage: 'Format: !doa <nama doa>',
    examples: ['!doa sebelum makan', '!doa masuk masjid'],
    type: 'Q',
  },
  quran: {
    summary: 'Baca potongan ayat dan arti surah dalam Al-Qur\'an',
    description: 'Buka surah dan ayat dalam Al-Qur\'an lengkap dengan teks Arab dan terjemahan bahasa Indonesia.',
    usage: 'Format: !quran <nama atau nomor surah>',
    examples: ['!quran Al-Fatihah', '!quran 36'],
    type: 'Q',
  },
  sholat: {
    summary: 'Cek waktu dan jadwal ibadah sholat hari ini',
    description: 'Lihat jadwal waktu sholat lima waktu serta waktu imsak untuk wilayah kabupaten atau kota pilihanmu.',
    usage: 'Format: !sholat <nama kota>',
    examples: ['!sholat Surabaya', '!sholat Jakarta Selatan'],
    type: 'Q',
  },

  // --- SISTEM & INFORMASI ---
  ping: {
    summary: 'Cek kecepatan respons Allybot saat ini',
    description: 'Periksa seberapa cepat Allybot merespons dan apakah koneksinya ke WhatsApp berjalan lancar.',
    usage: 'Cukup ketik !ping di ruang obrolan.',
    examples: ['!ping'],
    type: 'N',
  },
  botprofile: {
    summary: 'Lihat profil Chlona, teman cerita Allyssea',
    description: 'Tampilkan perkenalan Chlona beserta poster GFX-nya — teman cerita yang bisa dipercaya, personal, dan tidak menghakimi.',
    usage: 'Cukup ketik !botprofile.',
    examples: ['!botprofile'],
    type: 'N',
  },
  diag: {
    summary: 'Periksa kondisi Allybot saat ini',
    description: 'Lihat apakah Allybot aktif, koneksinya terhubung, sudah aktif sejak kapan, dan kecepatan responsnya.',
    usage: 'Cukup ketik !diag.',
    examples: ['!diag'],
    type: 'N',
  },

  // --- GRUP & PENGATURAN ---
  groupinfo: {
    summary: 'Tampilkan data umum dan setelan grup obrolan ini',
    description: 'Lihat nama grup, tanggal pembuatan, pemilik grup, deskripsi, dan status fitur bot yang aktif di sini.',
    usage: 'Cukup ketik !groupinfo di dalam obrolan grup.',
    examples: ['!groupinfo'],
    type: 'N',
  },
  membercount: {
    summary: 'Hitung total orang yang bergabung di grup saat ini',
    description: 'Lihat ringkasan total anggota yang terdaftar dan perbandingan jumlah pengurus di grup ini.',
    usage: 'Cukup ketik !membercount di dalam grup.',
    examples: ['!membercount'],
    type: 'N',
  },
  admins: {
    summary: 'Tampilkan nama admin yang mengelola grup ini',
    description: 'Daftar seluruh kontak admin pengurus grup yang memiliki wewenang mengelola obrolan.',
    usage: 'Cukup ketik !admins.',
    examples: ['!admins'],
    type: 'C',
  },
  rules: {
    summary: 'Baca peraturan yang disepakati bersama di grup ini',
    description: 'Buka lembar tata tertib resmi grup agar seluruh anggota mengetahui batas etika percakapan.',
    usage: 'Cukup ketik !rules di dalam grup.',
    examples: ['!rules'],
    type: 'N',
  },
  link: {
    summary: 'Bagikan tautan resmi untuk mengajak teman masuk grup',
    description: 'Dapatkan tautan undangan resmi grup WhatsApp untuk dibagikan kepada teman baru.',
    usage: 'Cukup ketik !link di dalam grup.',
    examples: ['!link'],
    note: 'Hanya bisa dijalankan jika bot telah diberi wewenang sebagai admin grup.',
    type: 'N',
  },
  afk: {
    summary: 'Beri tahu teman bahwa kamu sedang rehat sejenak',
    description: 'Pasang status sedang tidak di tempat agar bot otomatis membalas jika ada anggota lain yang memanggil namamu.',
    usage: 'Format: !afk <alasan rehat opsional>',
    examples: ['!afk istirahat makan siang', '!afk'],
    type: 'C',
  },

  // --- KEAMANAN & MODERASI ---
  kick: {
    summary: 'Lepas anggota yang mengganggu kenyamanan obrolan',
    description: 'Keluarkan anggota tertentu dari grup karena melanggar tata tertib yang telah ditetapkan.',
    usage: 'Format: !kick @nama atau balas pesan anggota yang ingin dikeluarkan dengan mengetik !kick.',
    examples: ['!kick @anggota'],
    note: 'Perintah ini khusus untuk admin grup.',
    type: 'Q',
  },
  warn: {
    summary: 'Berikan poin teguran resmi pada anggota yang melanggar',
    description: 'Catat satu poin peringatan resmi kepada anggota yang berbuat gaduh atau tidak mematuhi tata tertib.',
    usage: 'Format: !warn @nama <alasan> atau balas pesan pelanggar dengan !warn <alasan>.',
    examples: ['!warn @anggota kata kurang sopan'],
    note: 'Jika poin teguran mencapai batas maksimal, anggota akan otomatis dikeluarkan.',
    type: 'Q',
  },
  unwarn: {
    summary: 'Kurangi satu poin teguran anggota yang sudah berbenah',
    description: 'Hapus satu catatan poin peringatan milik anggota yang telah meminta maaf atau berkelakuan baik.',
    usage: 'Format: !unwarn @nama atau balas pesan anggota dengan mengetik !unwarn.',
    examples: ['!unwarn @anggota'],
    note: 'Perintah ini khusus untuk admin grup.',
    type: 'Q',
  },
  warnings: {
    summary: 'Lihat riwayat teguran yang pernah diterima anggota',
    description: 'Periksa berapa sisa batas poin peringatan milikmu sendiri atau milik teman di obrolan.',
    usage: 'Format: !warnings (untuk diri sendiri) atau balas pesan anggota dengan !warnings.',
    examples: ['!warnings'],
    type: 'R',
  },
  lock: {
    summary: 'Batasi obrolan agar hanya pengurus yang bisa mengirim pesan',
    description: 'Tutup izin obrolan sementara agar ruang pesan tenang saat ada pengumuman penting dari pengurus.',
    usage: 'Cukup ketik !lock oleh admin grup.',
    examples: ['!lock'],
    type: 'N',
  },
  unlock: {
    summary: 'Izinkan kembali semua anggota mengobrol seperti biasa',
    description: 'Buka kembali akses percakapan agar seluruh anggota grup bisa saling berkirim pesan.',
    usage: 'Cukup ketik !unlock oleh admin grup.',
    examples: ['!unlock'],
    type: 'N',
  },
  antilink: {
    summary: 'Cegah pengiriman tautan berbahaya atau promosi liar',
    description: 'Nyalakan pengawas otomatis yang langsung menghapus kiriman tautan masuk grup tanpa izin.',
    usage: 'Format: !antilink <on|strict|off|status>.',
    examples: ['!antilink on', '!antilink strict', '!antilink status'],
    type: 'C',
  },
  antispam: {
    summary: 'Batasi pesan beruntun cepat yang mengganggu obrolan',
    description: 'Lindungi kenyamanan ruang grup dari anggota yang mengirimkan banyak pesan dalam waktu sangat singkat.',
    usage: 'Format: !antispam <on|off|status>.',
    examples: ['!antispam on', '!antispam off', '!antispam status'],
    type: 'C',
  },
  antitoxic: {
    summary: 'Tegur otomatis pesan yang memuat kata tidak pantas',
    description: 'Aktifkan pendeteksi kata kasar yang akan menegur dan menghapus kalimat yang melanggar kesopanan.',
    usage: 'Format: !antitoxic <on|off|status>.',
    examples: ['!antitoxic on', '!antitoxic off', '!antitoxic status'],
    type: 'C',
  },
  hidetag: {
    summary: 'Berikan kabar penting kepada seluruh anggota grup',
    description: 'Kirimkan pesan pengumuman penting yang memunculkan tanda notifikasi kepada seluruh anggota grup.',
    usage: 'Format: !hidetag <pesan pengumuman>',
    examples: ['!hidetag jadwal kerja bakti hari minggu pagi'],
    note: 'Gunakan dengan bijak hanya untuk hal yang benar-benar penting.',
    type: 'C',
  },
  del: {
    summary: 'Hapus pesan balasan bot yang keliru dari layar obrolan',
    description: 'Minta bot menarik kembali pesan yang telah dikirimnya agar ruang percakapan tetap rapi.',
    usage: 'Balas pesan bot yang ingin dibersihkan dengan mengetik !del.',
    examples: ['!del'],
    type: 'R',
  },

  // --- HIBURAN & PERMAINAN (FUN) ---
  catur: {
    summary: 'Main catur FIDE melawan teman atau AI Stockfish',
    description: 'Cek profil dan rating Chess.com atau main catur dengan jam, ELO, dan papan visual.',
    usage: 'Format: !catur <username> atau !catur @lawan [blitz|rapid|bullet|casual] atau !catur bot [1-4]',
    examples: ['!catur hikaru', '!catur @budi blitz', '!catur bot 2', '!catur open'],
    note: 'Saat permainan berlangsung, ketik notasi langkah langsung di chat seperti e4 atau Nf3.',
    type: 'C',
  },
  review: {
    summary: 'Buat video analisis MP4 dari pertandingan catur terakhir',
    description: 'Render ulang pertandingan catur yang sudah selesai menjadi video MP4 lengkap dengan evaluasi Stockfish dan nama pembukaan ECO.',
    usage: 'Ketik !review di grup tempat pertandingan selesai atau kirim ID match.',
    examples: ['!review'],
    type: 'C',
  },
  leaderboardchess: {
    summary: 'Lihat peringkat 10 pemain catur teratas per mode',
    description: 'Tampilkan papan klasemen ELO pemain catur Allybot untuk kategori Blitz, Rapid, atau Bullet.',
    usage: 'Format: !chesslb [blitz|rapid|bullet] (alias: !caturlb, !leaderboardchess)',
    examples: ['!chesslb', '!chesslb rapid', '!caturlb bullet'],
    type: 'C',
  },
  elochess: {
    summary: 'Cek kartu profil Multi-ELO dan statistik catur pemain',
    description: 'Tampilkan kartu visual rating Bullet, Blitz, Rapid, Puzzle, peringkat global, dan catatan kemenangan melawan bot.',
    usage: 'Format: !elochess [@pemain]',
    examples: ['!elochess', '!elochess @budi'],
    type: 'C',
  },
  connect4: {
    summary: 'Main Connect 4 (7x6) melawan teman atau bot AI',
    description: 'Jatuhkan koin ke kolom 1-7 dan susun empat koin sejajar secara mendatar, tegak, atau diagonal.',
    usage: 'Format: !connect4 @lawan | !connect4 bot [1-3] | !connect4 <1-7>',
    examples: ['!c4 @budi', '!c4 bot 2', '!c4 4'],
    type: 'C',
  },
  tictactoe: {
    summary: 'Main Tic-Tac-Toe (3x3) melawan teman atau bot AI',
    description: 'Susun tiga simbol X atau O berurutan di papan 3x3 menggunakan angka keypad 1-9 atau koordinat a1-c3.',
    usage: 'Format: !tictactoe @lawan | !tictactoe bot [1-3] | !ttt <1-9|a1-c3>',
    examples: ['!ttt @budi', '!ttt bot 3', '!ttt 5'],
    type: 'C',
  },
  dam: {
    summary: 'Main Dam / Checkers 8x8 dengan aturan wajib makan',
    description: 'Mainkan papan Dam 8x8 melawan teman atau bot AI lengkap dengan lompatan berantai dan promosi Raja.',
    usage: 'Format: !dam @lawan | !dam bot [1-3] | !dam <asal tujuan>',
    examples: ['!dam @budi', '!dam bot 2', '!dam c3 d4'],
    type: 'C',
  },
  random: {
    summary: 'Pilih angka acak dalam rentang minimum dan maksimum',
    description: 'Hasilkan satu bilangan bulat acak di antara dua angka batas yang kamu tentukan.',
    usage: 'Format: !random <min> <max>',
    examples: ['!random 1 100', '!random 10 20'],
    type: 'C',
  },
  choose: {
    summary: 'Pilih satu opsi secara acak dari daftar pilihan',
    description: 'Bantu ambil keputusan cepat dengan memilih satu opsi acak dari beberapa pilihan yang dipisahkan tanda |.',
    usage: 'Format: !choose <opsi 1> | <opsi 2> [| opsi lainnya]',
    examples: ['!choose teh | kopi', '!choose nasi goreng | mie ayam | bakso'],
    type: 'C',
  },
  flip: {
    summary: 'Lempar koin acak antara Kepala atau Ekor',
    description: 'Lempar koin virtual untuk membantu menentukan pilihan dua sisi secara adil.',
    usage: 'Cukup ketik !flip.',
    examples: ['!flip'],
    type: 'N',
  },
  roll: {
    summary: 'Lempar dadu dengan notasi jumlah dan jumlah sisi',
    description: 'Gulirkan hingga 10 dadu sekaligus (2 sampai 100 sisi per dadu) dan tampilkan rincian serta totalnya.',
    usage: 'Format: !roll <jumlah>d<sisi>',
    examples: ['!roll 2d6', '!roll 1d20'],
    type: 'C',
  },
  truth: {
    summary: 'Dapatkan pertanyaan jujur ringan untuk bermain bersama',
    description: 'Ambil satu pertanyaan truth santai dan aman dari daftar kurasi untuk menghidupkan suasana obrolan.',
    usage: 'Cukup ketik !truth.',
    examples: ['!truth'],
    type: 'N',
  },
  dare: {
    summary: 'Dapatkan tantangan seru yang aman untuk anggota grup',
    description: 'Ambil satu tantangan ringan dan ramah grup untuk permainan Truth or Dare bersama teman.',
    usage: 'Cukup ketik !dare.',
    examples: ['!dare'],
    type: 'N',
  },
  rps: {
    summary: 'Main suit batu gunting kertas PvP lewat Private Chat',
    description: 'Tantang teman di grup untuk bertanding Suit PvP (batu-gunting-kertas) secara rahasia lewat DM bot lalu umumkan hasilnya di grup.',
    usage: 'Format: !rps challenge @pemain (di grup) lalu !rps <batu|gunting|kertas> (di PM)',
    examples: ['!rps challenge @budi', '!rps batu', '!rps status'],
    note: 'Pastikan kedua pemain pernah mengirim chat pribadi ke bot agar DM tantangan dan hasil bisa terkirim.',
    type: 'C',
  },
  '8ball': {
    summary: 'Tanya bola ajaib untuk mendapatkan jawaban acak',
    description: 'Ajukan pertanyaan ya/tidak atau prediksi santai kepada bola ajaib dan lihat jawabannya.',
    usage: 'Format: !8ball <pertanyaan>',
    examples: ['!8ball apakah hari ini bakal hujan?'],
    type: 'C',
  },
  potret: {
    summary: 'Lihat satu potret Chlona',
    description: 'Tampilkan satu potret Chlona dari perpustakaan visual yang sudah dikurasi, dipilih acak tanpa pengulangan berurutan.',
    usage: 'Cukup ketik !potret.',
    examples: ['!potret'],
    type: 'N',
  },
  stikerchlona: {
    summary: 'Kirim stiker chibi Chlona (30 ekspresi)',
    description: 'Kirim satu stiker chibi Chlona dari 30 ekspresi. Tanpa argumen dipilih acak; pakai nomor atau nama ekspresi untuk memilih, list untuk katalog, dan pack untuk menerima satu paket penuh yang bisa disimpan ke WhatsApp.',
    usage: 'Format: !stikerchlona [nomor/nama/list/pack]',
    examples: ['!stikerchlona', '!stikerchlona 8', '!stikerchlona kopi', '!stikerchlona list', '!stikerchlona pack'],
    type: 'C',
  },
  wordle: {
    summary: 'Tebak kata baku 5 huruf KBBI dalam 6 percobaan',
    description: 'Permainan tebak kata 5 huruf bahasa Indonesia dengan petunjuk warna hijau, kuning, dan abu-abu pada papan visual.',
    usage: 'Format: !wordle start | !wordle <kata 5 huruf>',
    examples: ['!wordle start', '!wordle rumah'],
    type: 'C',
  },
  lms: {
    summary: 'Main kuis eliminasi Last Man Standing lewat DM',
    description: 'Ikuti kuis bertahan hidup berkelompok: soal tampil di grup, jawaban dikirim rahasia lewat Private Chat bot.',
    usage: 'Format: !lms start | !lms join | !lms mulai',
    examples: ['!lms start', '!lms join', '!lms mulai'],
    type: 'C',
  },
  blackjack: {
    summary: 'Main Blackjack 21 melawan Dealer AI bersama grup',
    description: 'Susun nilai kartu mendekati 21 tanpa melewati batas (bust) dengan aksi hit, stand, dan double.',
    usage: 'Format: !blackjack start | !bj join | !bj deal | !bj <hit|stand|double>',
    examples: ['!bj start', '!bj join', '!bj hit'],
    type: 'C',
  },
  uno: {
    summary: 'Main kartu Uno 108 kartu dengan kartu di DM',
    description: 'Cocokkan warna atau angka kartu di meja bersama teman grup; kartu tangan dikirim rahasia lewat Private Chat bot.',
    usage: 'Format: !uno start | !uno join | !uno mulai | !uno play <id> [warna]',
    examples: ['!uno start', '!uno play UNO-5 red', '!uno draw'],
    type: 'C',
  },
  cashguns: {
    summary: 'Main Cash & Guns: gertakan bidik rahasia dan bagi jarahan',
    description: 'Permainan bluffing kelompok: bidik target dengan peluru click atau bang lewat DM, lalu pilih bertahan atau tiarap.',
    usage: 'Format: !cashguns start | !cng join | !cng mulai | !cng <stand|duck>',
    examples: ['!cng start', '!cng join', '!cng stand'],
    type: 'C',
  },
  ludo: {
    summary: 'Main Ludo 4 warna klasik bersama pemain di grup',
    description: 'Lempar dadu untuk mengeluarkan pion pada angka 6, kejar pion lawan, dan antarkan semua pion ke garis akhir.',
    usage: 'Format: !ludo start | !ludo join | !ludo mulai | !ludo roll | !ludo pion <1-4>',
    examples: ['!ludo start', '!ludo roll', '!ludo pion 1'],
    type: 'C',
  },
  werewolf: {
    summary: 'Main Werewolf v2 (25 peran, 3 faksi) dengan voting rahasia DM & Upacara Penghargaan',
    description: 'Permainan deduksi sosial Werewolf v2 untuk 5–16 pemain dengan 25 peran (Warga Desa, Penerawang, Penjaga, Sherif, Wali Kota, Pelacak, Pemburu, Murid Penerawang, Sipir, Hakim, Ksatria, Penjebak, Umpan, Nelayan, Serigala Biasa, Serigala Alfa, Terinfeksi, Serigala Gila, Badut, Algojo, Pembunuh Berantai, Penyintas, Pelayan, Penjudi, Serigala Tunggal) dan 3 faksi (Warga Desa, Serigala, Netral). Alur meliputi prolog, kartu peran & aksi malam via DM, investigasi siang di grup, voting anonim terkunci via DM, moderasi arena (penonton dibisukan, larangan media/stiker/forward 2× peringatan = eliminasi), serta upacara penghargaan di akhir pertandingan.',
    usage: 'Format: !ww start (buka/mulai) | !ww join | !ww reveal | siap vote | !ww status | !ww stop',
    examples: ['!ww start', '!ww join', '!ww reveal', '!ww stop'],
    note: 'Bot wajib menjadi admin grup (5–16 pemain). Aksi malam dan surat suara voting dikirim secara rahasia lewat DM ke bot.',
    type: 'C',
  },
  arcade: {
    summary: 'Lihat papan peringkat skor permainan Arcade Allybot',
    description: 'Tampilkan 10 pemain teratas berdasarkan total skor dan kemenangan dari berbagai permainan Arcade.',
    usage: 'Cukup ketik !arcadelb (atau !arcade). Panduan semua game: !arcade panduan.',
    examples: ['!arcadelb', '!arcade', '!arcade panduan'],
    type: 'N',
  },
  dnd: {
    summary: 'Main petualangan D&D Lonceng Kabut bersama Chlona',
    description: 'Campaign D&D 1–3 pemain dua babak tanpa wajib AI atau DM aktif sesudah mulai. Pemilik membuat draf di PC, pemain mengisi karakter di PC, dan semua keputusan dijalankan lewat menu atau kode keputusan.',
    usage: 'Grup: !dnd list | !dnd start [kode] | !dnd join | !dnd mulai | !dnd status | !dnd aksi <kode> <pilihan> | !dnd jawab <kode> <pilihan> | !dnd bantu <kode> [nomor] | !dnd lewat <kode> | !dnd kembali | !dnd keluar | !dnd arsip. PC: !dnd create | !dnd karakter <kode> | !dnd pilih <kode> | !dnd edit <kode> <field> <nilai> | !dnd siap <kode> | !dnd help.',
    examples: ['!dnd create', '!dnd join', '!dnd status', '!dnd aksi G1 1', '!dnd siap K7'],
    note: 'Ketik tepat "jeda meja" untuk jeda kenyamanan atau "lewati bagian ini" untuk ringkasan singkat. Setelah keluar permanen, akses PC hanya untuk mengelola jeda milikmu lewat !dnd siap <kode>.',
    type: 'C',
  },
  dm: {
    summary: 'Arahan DM pemilik campaign D&D lewat chat pribadi (PC)',
    description: 'Kendali khusus pemilik campaign terpilih melalui PC (tidak pernah dijalankan atau dikutip di grup). Padanan: !dnd dm <subperintah>.',
    usage: 'Format PC: !dm <adegan|bisik|suasana|fokus|dialog|hadir|kejadian|kunci|buka|sulit|takeover|auto|jeda|lanjut|babak tutup|babak buka|selesai|batal>',
    examples: ['!dm suasana tegang', '!dm sulit sulit', '!dm jeda', '!dm lanjut', '!dm selesai'],
    note: 'Hanya berlaku di PC untuk pemilik campaign yang dipilih. Tidak bisa mencabut jeda kenyamanan pemain lain maupun milik sendiri.',
    type: 'C',
  },
}

/** Ganti awalan `!` bawaan pada teks bantuan dengan awalan aktif grup.
 * Hanya token perintah di awal teks / sesudah spasi, backtick, kurung,
 * atau pemisah `|` yang diganti — tanda seru di tengah kalimat aman. */
export function applyGroupPrefix(text: string, prefix: string): string {
  if (!prefix || prefix === '!') return text
  return text.replace(/(^|[\s`(\[|])!([a-z][a-z0-9]*)/g, `$1${prefix}$2`)
}

export function formatCommandHelp(
  name: string,
  aliases: readonly string[] = [],
  prefix = '!',
): string | undefined {
  const cleanName = name.replace(/^[!/#.]/, '').trim().toLowerCase()
  const entry = COMMAND_HELP_MAP[cleanName]
  if (!entry) return undefined

  const lines: string[] = [
    `*Bantuan Perintah: ${prefix}${cleanName}*`,
  ]

  if (aliases && aliases.length > 0) {
    const aliasStr = aliases.map((a) => `${prefix}${a}`).join(', ')
    lines.push(`Alias: ${aliasStr}`)
  }

  lines.push('')
  lines.push(applyGroupPrefix(entry.description, prefix))
  lines.push('')
  lines.push('*Cara Pakai:*')
  lines.push(applyGroupPrefix(entry.usage, prefix))

  if (entry.examples && entry.examples.length > 0) {
    lines.push('')
    lines.push('*Contoh:*')
    for (const ex of entry.examples) {
      lines.push(applyGroupPrefix(ex, prefix))
    }
  }

  if (entry.note) {
    lines.push('')
    lines.push(`_Catatan: ${applyGroupPrefix(entry.note, prefix)}_`)
  }

  return lines.join('\n')
}
