# Katalog Command Allybot — Hasil Generate dari Registry

> Dokumen ini **dihasilkan otomatis** dari `commands.list()` (runtime) oleh
> `scripts/generate-command-catalog.mjs`. Jangan edit manual — jalankan
> `node scripts/generate-command-catalog.mjs` untuk regenerasi, lalu commit
> hasilnya. Setiap entri di sini punya implementasi yang terdaftar di
> `src/framework/plugins/*` pada skenario di bawah. Test pengunci:
> `tests/catalog-regeneration.test.js` (katalog == `!menu` visible set == registry).

## Skenario

Skenario: **full** — permukaan terluas yang bisa dihidupkan produksi (semua flag kondisional ON). Jumlah command live bergantung pada flag/env produksi, jadi skenario selalu dicantumkan di sini.

| Flag / Profil | Nilai saat generate |
|---|---|
| `BOT_PROFILE` | `general` |
| `AI_ENABLED` | `true` |
| `CODEBASE_EXPORT_ENABLED` | `true` |
| `DIAGNOSTICS_ENABLED` | `true` |
| `SUGGEST_ENABLED` | `true` |
| `MENFESS_ENABLED` | `true` |
| `REMOVEBG_API_KEY` terset | `tidak (maka !removebg hidden)` |

Total: **243 command** (175 terlihat di `!menu`, 68 hidden).

## Cara baca

- Prefix default `!`, dapat berubah per grup via `!setprefix`.
- Penanda `[hidden]` = command tersembunyi dari menu utama tapi tetap bisa dipakai.
- Kolom **Akses** diturunkan dari `permission` registry: Member = tanpa permission, Admin grup = `group.admin`, Owner = `bot.owner`, Developer = `developer.mode.*`.
- Kolom **Kondisi** = kondisi `src/index.ts` yang menghidupkan plugin pemilik command. `Selalu` = diregistrasi tanpa kondisi.
- Kolom **Contoh** diambil dari `COMMAND_HELP_MAP` bila ada; 154 dari 243 command belum punya entri bantuan di sana dan ditandai '—' — contoh TIDAK dikarang.

## Catatan penting

- **Tidak ada command ekonomi / karakter / governance / knowledge / owner.** Katalog lama mengklaim 45 command semacam itu (seluruh seksi economy, governance, owner, your-character dan sebagian tools/group); semuanya tidak terdaftar di registry dan sudah dihapus — daftarnya di bawah sebagai jejak audit.

### Command yang dihapus dari katalog lama (45 phantom)

Nama-nama ini diklaim katalog lama (terakhir diubah 2026-10-10) tetapi tidak terdaftar sebagai nama primer di registry — 2 hanya ada sebagai alias command lain (`invite` → alias `!link`, `text2img` → alias `!img`), 43 tidak ada sama sekali.

- **economy** (4): `!vela`, `!bank`, `!tax`, `!taxbayar`
- **governance** (6): `!continuity`, `!handoff`, `!invite`, `!join`, `!joinrequests`, `!retcon`
- **group** (3): `!ooc`, `!setgroup`, `!whitelistooc`
- **owner** (3): `!bankpolicy`, `!bankreward`, `!banksweep`
- **tools** (17): `!bookmark`, `!bookmarks`, `!calc`, `!convert`, `!features`, `!find`, `!forget`, `!knowledge`, `!knowledgeexport`, `!lirik`, `!privacy`, `!quote`, `!setknowledge`, `!source`, `!status`, `!text2img`, `!uptime`
- **your-character** (12): `!cancel`, `!character`, `!consent`, `!daftar`, `!deletecharacter`, `!guider`, `!pause`, `!retry`, `!savecharacter`, `!scene`, `!setscene`, `!timerp`

## community (5)

| Command | Akses | Kondisi | Fungsi | Contoh |
|---|---|---|---|---|
| `!createrole` (addrole, buatrole) | Member | Selalu | Buat peran kustom (Moderator/Owner): !createrole <nama> [emoji=..] [mentionable=on\|off] [realm=ooc\|ic] [rank=0-59] | — |
| `!deleterole` (delrole, hapusrole) | Member | Selalu | Hapus peran kustom (Moderator/Owner) | — |
| `!role` (peran, roles) | Member | Selalu | Melihat dan mengelola peran OOC, IC, serta hak akses komunitas | — |
| `!tag` (tagrole) | Member | Selalu | Mention anggota berperan tertentu di grup ini: !tag <peran> [pesan] | — |
| `!tagoptout` | Member | Selalu | Tolak/terima mention dari tag peran: !tagoptout <on\|off\|status> | — |

## developer (31)

| Command | Akses | Kondisi | Fungsi | Contoh |
|---|---|---|---|---|
| `!addgroup` (caddgroup) [hidden] | Owner | Selalu | Daftarkan grup ke jaringan resmi Allyssea (Owner only) | — |
| `!addjid` [hidden] | Owner | Selalu | Shortcut daftarkan grup komunitas resmi Allyssea (Owner only) | — |
| `!addjidbulk` [hidden] | Owner | Selalu | Shortcut daftarkan banyak grup sekaligus ke whitelist (Owner only) | — |
| `!addooc` [hidden] | Owner | Selalu | Shortcut atur Official OOC Hub atau link invite publik (Owner only) | — |
| `!alljid` [hidden] | Developer | Selalu | List all WhatsApp group JIDs currently participating | — |
| `!auth` [hidden] | Owner | Selalu | Kelola whitelist grup komunitas resmi Allyssea & Gatekeeper Mode (Owner only) | — |
| `!broadcast` (bc) [hidden] | Owner | Selalu | Broadcast pesan ke seluruh grup resmi Allyssea dengan proteksi rate-limit (Owner only) | — |
| `!cban` [hidden] | Owner | Selalu | Blacklist dan kick user dari seluruh grup resmi Allyssea (Owner only) | — |
| `!cblacklist` (blacklistlist) [hidden] | Owner | Selalu | Lihat daftar user yang ter-blacklist di komunitas Allyssea (Owner only) | — |
| `!ckick` [hidden] | Owner | Selalu | Tendang user dari seluruh grup resmi Allyssea serentak (Owner only) | — |
| `!clearmedia` (cleartemp, purgemedia) [hidden] | Owner | Selalu | Bersihkan cache temporary file media dan download (Owner only) | — |
| `!clist` (cgroups, grouplist) [hidden] | Owner | Selalu | Lihat daftar seluruh grup resmi Allyssea (Owner only) | — |
| `!codebase` [hidden] | Developer | CODEBASE_EXPORT_ENABLED=true | Send the latest sanitized Codebase Intelligence Export | — |
| `!cunban` [hidden] | Owner | Selalu | Cabut blacklist user dari jaringan resmi Allyssea (Owner only) | — |
| `!delgroup` (cdelgroup) [hidden] | Owner | Selalu | Hapus grup dari jaringan resmi Allyssea (Owner only) | — |
| `!deljid` [hidden] | Owner | Selalu | Shortcut hapus grup dari whitelist resmi Allyssea (Owner only) | — |
| `!dev` (debug) [hidden] | Developer | Selalu | Owner-controlled Developer Mode diagnostics | — |
| `!dlstats` [hidden] | Owner | BOT_PROFILE=general | Downloader metrics & circuit states | — |
| `!gate` [hidden] | Owner | Selalu | Shortcut ganti mode proteksi Walled-Garden (Owner only) | — |
| `!groupdetail` [hidden] | Owner | Selalu | Inspeksi metadata grup, admin, member count & link invite (Owner only) | — |
| `!groupid` (jid) [hidden] | Developer | Selalu | Show the current WhatsApp group JID for allowlist setup | — |
| `!grouppeek` [hidden] | Owner | Selalu | Lihat beberapa pesan terakhir dari grup target dari database pesan (Owner only) | — |
| `!inspect` [hidden] | Owner | Selalu | Remote live wiretap inspeksi grup tertentu ke DM Owner untuk audit & debug (Owner only) | — |
| `!remoteleave` (botexit, groupleave) [hidden] | Owner | Selalu | Keluarkan bot dari grup target secara remote via DM tanpa perlu hadir di grup (Owner only) | — |
| `!restart` (reboot) [hidden] | Owner | Selalu | Restart proses bot secara graceful via systemd (Owner only) | — |
| `!say` [hidden] | Owner | Selalu | Kirim pesan jarak jauh ke grup atau nomor target melalui bot (Owner only) | — |
| `!shadowban` (sban) [hidden] | Owner | Selalu | Ghost drop / silent ignore akun spammer & perusuh tanpa notifikasi (Owner only) | — |
| `!silence` [hidden] | Owner | Selalu | Mute/unmute respons bot di grup resmi tertentu tanpa perlu kick bot (Owner only) | — |
| `!sniffonce` [hidden] | Owner | Selalu | Tangkap tepat 1 pesan berikutnya dari grup target lalu otomatis nonaktif (Owner only) | — |
| `!syncmembers` [hidden] | Owner | Selalu | Sinkronisasi daftar member resmi dari WhatsApp socket ke memory & DB (Owner only) | — |
| `!vps` (hostinfo, sysinfo) [hidden] | Owner | Selalu | Snapshot performa dan resource server VPS (Owner only) | — |

## fun (26)

| Command | Akses | Kondisi | Fungsi | Contoh |
|---|---|---|---|---|
| `!catur` (chess) | Member | BOT_PROFILE=general | Main catur FIDE P2P & PvE Stockfish dengan Chess Clock, Multi-ELO Base 400 & Game Review MP4 | Format: !catur <username> atau !catur @lawan [blitz\|rapid\|bullet\|casual] atau !catur bot [1-4] |
| `!review` (analisiscatur, chessreview) | Member | BOT_PROFILE=general | Analisis pertandingan catur selesai menjadi video MP4 lengkap evaluasi Stockfish 16 & 80 ECO Book | Ketik !review di grup tempat pertandingan selesai atau kirim ID match. |
| `!leaderboardchess` (caturlb, chesslb, lbchess, rankcatur, topchess) | Member | BOT_PROFILE=general | Tampilkan klasemen Top 10 pemain catur per kategori (Blitz / Rapid / Bullet) | Format: !chesslb [blitz\|rapid\|bullet] (alias: !caturlb, !leaderboardchess) |
| `!elochess` (chesselo, chessprofile, statscatur) | Member | BOT_PROFILE=general | Cek kartu visual Multi-ELO (Bullet, Blitz, Rapid, Puzzle), #Ranking, dan trofi Bot Slayer | Format: !elochess [@pemain] |
| `!connect4` (c4, fourinrow) | Member | BOT_PROFILE=general | Mainkan Connect 4 (7x6) PvP atau lawan AI Bot | Format: !connect4 @lawan \| !connect4 bot [1-3] \| !connect4 <1-7> |
| `!random` | Member | Selalu | Pilih angka acak dalam rentang tertentu | Format: !random <min> <max> |
| `!choose` | Member | Selalu | Memilih satu opsi secara acak | Format: !choose <opsi 1> \| <opsi 2> [\| opsi lainnya] |
| `!tictactoe` (ttt, xo) | Member | BOT_PROFILE=general | Mainkan Tic-Tac-Toe (3x3) PvP atau lawan AI Bot | Format: !tictactoe @lawan \| !tictactoe bot [1-3] \| !ttt <1-9\|a1-c3> |
| `!dam` (checkers, draughts) | Member | BOT_PROFILE=general | Mainkan Dam / Checkers 8x8 (Wajib Makan & Multi-Jump) | Format: !dam @lawan \| !dam bot [1-3] \| !dam <asal tujuan> |
| `!flip` | Member | Selalu | Lempar koin | Cukup ketik !flip. |
| `!roll` (dice) | Member | Selalu | Lempar dadu, misalnya 2d6 | Format: !roll <jumlah>d<sisi> |
| `!truth` (jujur) [hidden] | Member | Selalu | Dapatkan pertanyaan truth ringan | Cukup ketik !truth. |
| `!dare` (tantangan) [hidden] | Member | Selalu | Dapatkan tantangan ringan yang aman | Cukup ketik !dare. |
| `!rps` (suit) | Member | Selalu | Main batu gunting kertas PvP (Private Chat) | Format: !rps challenge @pemain (di grup) lalu !rps <batu\|gunting\|kertas> (di PM) |
| `!8ball` | Member | Selalu | Jawab pertanyaan dengan permainan delapan bola | Format: !8ball <pertanyaan> |
| `!potret` | Member | Selalu | Lihat satu potret Chlona | Cukup ketik !potret. |
| `!stikerchlona` (stikerchibi) | Member | Selalu | Kirim stiker chibi Chlona (30 ekspresi) | Format: !stikerchlona [nomor/nama/list/pack] |
| `!wordle` (katla) | Member | BOT_PROFILE=general | Tebak kata 5 huruf KBBI dalam 6 kesempatan (hijau/kuning/abu) | Format: !wordle start \| !wordle <kata 5 huruf> |
| `!lms` (kuislms, lastman) | Member | BOT_PROFILE=general | Kuis eliminasi massal: jawab rahasia via DM, yang salah gugur | Format: !lms start \| !lms join \| !lms mulai |
| `!blackjack` (21, bj) | Member | BOT_PROFILE=general | Mainkan Blackjack 21 kasino vs Dealer AI (hit, stand, double) | Format: !blackjack start \| !bj join \| !bj deal \| !bj <hit\|stand\|double> |
| `!uno` (kartuuno) | Member | BOT_PROFILE=general | Mainkan Uno 108 kartu resmi (Draw 2, Skip, Reverse, Wild) | Format: !uno start \| !uno join \| !uno mulai \| !uno play <id> [warna] |
| `!cashguns` (cng) | Member | BOT_PROFILE=general | Cash & Guns: bidik rahasia via DM, gertak bertahan/menyerah, bagi jarahan | Format: !cashguns start \| !cng join \| !cng mulai \| !cng <stand\|duck> |
| `!ludo` (ludoking) | Member | BOT_PROFILE=general | Ludo 4 warna (keluar kandang dengan angka 6, makan pion lawan, menuju garis akhir) | Format: !ludo start \| !ludo join \| !ludo mulai \| !ludo roll \| !ludo pion <1-4> |
| `!werewolf` (ww) | Member | BOT_PROFILE=general | Werewolf v2: 25 peran, 3 faksi, investigasi siang, voting rahasia DM & Upacara Penghargaan | Format: !ww start (buka/mulai) \| !ww join \| !ww reveal \| siap vote \| !ww status \| !ww stop |
| `!arcade` (arcadelb, arcadestats) | Member | BOT_PROFILE=general | Lihat leaderboard skor dan statistik 7 Minigames Arcade | Cukup ketik !arcadelb (atau !arcade). Panduan semua game: !arcade panduan. |
| `!puzzle` | Member | BOT_PROFILE=general | Teka-teki catur harian dari Chess.com | Format: !puzzle |
| `!kuis` | Member | BOT_PROFILE=general | Main kuis pilihan ganda dari Open Trivia DB | Format: !kuis atau !kuis <A/B/C/D> |

## group (14)

| Command | Akses | Kondisi | Fungsi | Contoh |
|---|---|---|---|---|
| `!afk` (away) | Member | Selalu | Set status AFK or view your private AFK status | Format: !afk <alasan rehat opsional> |
| `!groupinfo` (ginfo) | Member | Selalu | Show group metadata and bot status | Cukup ketik !groupinfo di dalam obrolan grup. |
| `!membercount` | Member | Selalu | Show total members and administrators | Cukup ketik !membercount di dalam grup. |
| `!admins` (adminlist) | Member | Selalu | List group administrators with clickable mentions | Cukup ketik !admins. |
| `!members` (memberlist) | Member | Selalu | List group members with pagination | — |
| `!memberinfo` | Member | Selalu | Show role information for a mentioned member | — |
| `!rules` | Member | Selalu | Show the current group rules | Cukup ketik !rules di dalam grup. |
| `!permissions` | Member | Selalu | Show the basic permissions associated with your group role | — |
| `!suggest` (saran) | Member | SUGGEST_ENABLED=true | Kirim kritik atau saran secara anonim ke pengurus bot. | — |
| `!report` (lapor) | Member | SUGGEST_ENABLED=true | Laporkan pelanggaran ke pengurus secara aman dengan bukti. | — |
| `!prefix` [hidden] | Member | Selalu | Lihat awalan perintah yang aktif di grup ini | — |
| `!info` | Member | Selalu | Lihat info profil pengguna (nama, nomor, role) | — |
| `!tagme` | Member | Selalu | Sebut diri sendiri di chat grup | — |
| `!groupsetup` (setupgroup) | Admin grup | Selalu | Mulai atau lanjutkan penyiapan grup | — |

## media (5)

| Command | Akses | Kondisi | Fungsi | Contoh |
|---|---|---|---|---|
| `!dl` (fb, ig, mf, pd, reddit, sfile, th, threads, tw, videy) | Member | BOT_PROFILE=general | Download media dari Instagram, TikTok, Douyin, Bilibili, RedNote, Bandcamp, Facebook, Twitter, Threads, Reddit, Pinterest, MediaFire, atau Sfile. | Format: !dl <tautan postingan media sosial> |
| `!sc` | Member | BOT_PROFILE=general | SoundCloud: download track atau cari musik | Format: !sc <judul lagu atau tautan musik> |
| `!yts` | Member | BOT_PROFILE=general | Cari video YouTube (tanpa download) | Format: !yts <judul video yang dicari> |
| `!bypass` (openlink, unshort) | Member | BOT_PROFILE=general | Buka tujuan akhir tautan pendek atau terkunci (bit.ly, dub.sh, sfl.gl, sub2unlock, rekonise) | Format: !bypass <tautan pemendek> |
| `!terabox` (tb) | Member | BOT_PROFILE=general | Ekstrak file atau stream video dari TeraBox | Format: !terabox <tautan berkas TeraBox> |

## moderation (58)

| Command | Akses | Kondisi | Fungsi | Contoh |
|---|---|---|---|---|
| `!kick` (tendang) | Admin grup | Selalu | Keluarkan member dari grup | Format: !kick @nama atau balas pesan anggota yang ingin dikeluarkan dengan mengetik !kick. |
| `!safety` | Member | Selalu | Lihat mode keamanan grup | — |
| `!ban` | Admin grup | Selalu | Keluarkan dan masukkan pengguna ke daftar hitam permanen grup | — |
| `!setsafety` | Admin grup | Selalu | Aktifkan atau matikan mode uji keamanan grup tanpa tindakan | — |
| `!unban` | Admin grup | Selalu | Hapus nomor dari daftar hitam grup | — |
| `!warn` | Admin grup | Selalu | Beri peringatan tercatat kepada member grup | Format: !warn @nama <alasan> atau balas pesan pelanggar dengan !warn <alasan>. |
| `!mute` | Admin grup | Selalu | Bisukan member dalam durasi tertentu (pesan dihapus otomatis) | — |
| `!warnings` (warns) | Admin grup | Selalu | Lihat daftar peringatan grup terbaru | Format: !warnings (untuk diri sendiri) atau balas pesan anggota dengan !warnings. |
| `!clearwarn` | Admin grup | Selalu | Cabut peringatan berdasarkan kode atau bersihkan peringatan aktif member | — |
| `!unmute` | Admin grup | Selalu | Hapus status dibisukan sebelum waktunya habis | — |
| `!unwarn` | Admin grup | Selalu | Kurangi hitungan peringatan member | Format: !unwarn @nama atau balas pesan anggota dengan mengetik !unwarn. |
| `!promote` | Admin grup | Selalu | Jadikan member sebagai admin grup | — |
| `!cases` [hidden] | Admin grup | Selalu | Lihat daftar kasus keamanan grup terbaru | — |
| `!demote` | Admin grup | Selalu | Cabut status admin dari member | — |
| `!link` (invite) | Admin grup | Selalu | Show the group invite link for administrators | Cukup ketik !link di dalam grup. |
| `!case` [hidden] | Admin grup | Selalu | Lihat satu kasus keamanan grup | — |
| `!tagall` [hidden] | Admin grup | Selalu | Sebut semua member grup dalam satu pesan | — |
| `!claimcase` (takecase) [hidden] | Admin grup | Selalu | Ambil alih kasus keamanan grup yang terbuka | — |
| `!hidetag` | Admin grup | Selalu | Kirim notifikasi mention ke semua member tanpa menampilkan daftar teks | Format: !hidetag <pesan pengumuman> |
| `!del` (delete) | Admin grup | Selalu | Hapus pesan yang di-reply | Balas pesan bot yang ingin dibersihkan dengan mengetik !del. |
| `!resolvecase` [hidden] | Admin grup | Selalu | diselesaikan a group safety case | — |
| `!clear` | Admin grup | Selalu | Hapus N pesan terakhir dari riwayat lokal bot | — |
| `!dismisscase` [hidden] | Admin grup | Selalu | ditutup a group safety case | — |
| `!setrules` | Admin grup | Selalu | Set the rules for the current group | — |
| `!appeal` | Member | Selalu | Ajukan banding untuk kasusmu yang sudah diselesaikan atau ditutup | — |
| `!clearrules` | Admin grup | Selalu | Clear the rules for the current group | — |
| `!lock` | Admin grup | Selalu | Kunci grup (hanya admin yang dapat mengirim pesan) | Cukup ketik !lock oleh admin grup. |
| `!setwelcome` | Admin grup | Selalu | Set a custom welcome message for the current group | — |
| `!spstatus` [hidden] | Admin grup | Selalu | Cek status SP (Pasal 34) & jadwal masuk kembali member | — |
| `!unlock` | Admin grup | Selalu | Buka kunci grup (semua anggota dapat mengirim pesan) | Cukup ketik !unlock oleh admin grup. |
| `!antilink` | Admin grup | Selalu | Filter link otomatis: on (admin bebas), strict (admin ikut kena), off, status | Format: !antilink <on\|strict\|off\|status>. |
| `!cancelsp` (batalsp) [hidden] | Admin grup | Selalu | Batalkan jadwal masuk kembali SP atau atur ulang level SP member | — |
| `!clearwelcome` | Admin grup | Selalu | Clear the custom welcome message for the current group | — |
| `!antispam` | Admin grup | Selalu | Aktifkan atau nonaktifkan filter anti-spam otomatis | Format: !antispam <on\|off\|status>. |
| `!setleave` | Admin grup | Selalu | Set a custom leave message for the current group | — |
| `!antitoxic` | Admin grup | Selalu | Aktifkan atau nonaktifkan filter kata kasar otomatis | Format: !antitoxic <on\|off\|status>. |
| `!clearleave` | Admin grup | Selalu | Clear the custom leave message for the current group | — |
| `!banstc` (antisticker, bansticker) | Admin grup | Selalu | Atur kebijakan stiker di grup (on: non-admin dilarang, strict: semua dilarang, off: bebas) | — |
| `!setlimit` | Admin grup | Selalu | Ubah ambang batas warning sebelum auto-kick | — |
| `!antiraid` | Admin grup | Selalu | Aktifkan sistem pertahanan anti-serbuan link dan karantina media 24 jam | — |
| `!welcome` | Admin grup | Selalu | Aktif/nonaktifkan pesan sambutan member masuk | — |
| `!left` (leavetoggle) | Admin grup | Selalu | Aktif/nonaktifkan pesan perpisahan member keluar | — |
| `!setprefix` | Admin grup | Selalu | Atur awalan perintah untuk grup ini | — |
| `!leave` | Member | Selalu | Petunjuk command leave grup | — |
| `!modaction` (moderate) [hidden] | Admin grup | Selalu | Run a guarded participant moderation action | — |
| `!botleave` | Owner | Selalu | Perintahkan bot untuk keluar dari grup (Owner only) | — |
| `!groupmode` | Admin grup | Selalu | Update guarded group settings | — |
| `!modstatus` [hidden] | Admin grup | Selalu | Show guarded moderation action status | — |
| `!setmodmode` [hidden] | Admin grup | Selalu | Atur mode moderasi grup (off, dry-run, live) | — |
| `!auditverify` | Admin grup | Selalu | Verifikasi keutuhan cryptographic hash chain log audit moderasi | — |
| `!automod` (filter, filters) | Admin grup | Selalu | Lihat ringkasan filter otomatis grup (antilink/antispam/antitoxic/banstc/antiraid) | — |
| `!reaksi` | Admin grup | Selalu | Aktifkan/nonaktifkan reaksi emoji spontan Chlona di grup ini | — |
| `!setkotaksaran` (setsaran, setsuggestionbox) | Owner | SUGGEST_ENABLED=true | Atur grup ini sebagai kotak penampung saran (Owner). | — |
| `!setreportbox` (setkotaklapor) | Owner | SUGGEST_ENABLED=true | Atur grup ini sebagai kotak penampung laporan pelanggaran (Owner). | — |
| `!replysaran` (balassaran) | Member | SUGGEST_ENABLED=true | Balas saran masuk berdasarkan nomor tiket pengirim. | — |
| `!replyreport` (balaslapor) | Member | SUGGEST_ENABLED=true | Balas laporan masuk berdasarkan nomor tiket pelapor. | — |
| `!blocksaran` (bloksaran) | Member | SUGGEST_ENABLED=true | Blokir tiket pengirim yang menyalahgunakan kotak saran. | — |
| `!blockreport` (bloklapor) | Member | SUGGEST_ENABLED=true | Blokir tiket pengirim yang menyalahgunakan kotak laporan. | — |

## system (2)

| Command | Akses | Kondisi | Fungsi | Contoh |
|---|---|---|---|---|
| `!menu` (bantuan, help, m) [hidden] | Member | Selalu | Tampilkan menu kategori, pencarian, atau bantuan perintah | — |
| `!clearcache` (cacheclear) [hidden] | Owner | Selalu | Clear ephemeral runtime caches without touching auth or databases | — |

## tools (93)
## tools (92)

| Command | Akses | Kondisi | Fungsi | Contoh |
|---|---|---|---|---|
| `!ai` (ally, chlona, tanya) | Member | AI_ENABLED=true | Tanya atau ngobrol bareng Chlona secara serbaguna | Format: !ai <pertanyaan atau instruksi> |
| `!google` (search) | Member | BOT_PROFILE=general | Cari informasi terkini di web dengan rangkuman AI | Format: !google <pertanyaan atau kata kunci> |
| `!ping` | Member | Selalu | Cek kecepatan respons dan lama Allybot aktif | Cukup ketik !ping di ruang obrolan. |
| `!image` (gambar) | Member | BOT_PROFILE=general | Cari gambar dengan filter aman | Format: !image <nama gambar yang dicari> |
| `!rekap` (rangkum, summary, tldr) | Member | AI_ENABLED=true | Rangkum obrolan grup dengan AI (bisa tanggal tertentu: !rekap 50 30-11) | — |
| `!translate` (terjemah, trans) [hidden] | Member | AI_ENABLED=true | Terjemahkan teks yang kamu kirim secara langsung | — |
| `!vn` (voicenote) | Member | AI_ENABLED=true | Tanya Chlona, jawabannya dikirim sebagai pesan suara | Format: !vn <pertanyaan atau instruksi> |
| `!summarize` (ringkas) [hidden] | Member | AI_ENABLED=true | Ringkas teks yang kamu kirim secara langsung | — |
| `!aidetection` (aidetect, deteksiai) [hidden] | Member | AI_ENABLED=true | Deteksi teks AI via reply message atau teks input | — |
| `!botprofile` (bprofile) | Member | Selalu | Show the Chlona profile with GFX poster | Cukup ketik !botprofile. |
| `!wiki` (wikipedia) | Member | BOT_PROFILE=general | Ringkasan artikel dari Wikipedia | Format: !wiki <topik atau istilah> |
| `!cuaca` (weather) | Member | BOT_PROFILE=general | Informasi prakiraan cuaca suatu kota | Format: !cuaca <nama kota> |
| `!donasi` (donate, donatur) | Member | Selalu | Dukung operasional Allybot & unlock fitur eksklusif seumur hidup | — |
| `!health` [hidden] | Member | DIAGNOSTICS_ENABLED=true | Cek Allybot aktif, koneksi, dan kecepatan respons | — |
| `!owner` [hidden] | Member | Selalu | Show the safe public Owner profile and control-plane status | — |
| `!tts` (suara) | Member | AI_ENABLED=true | Ubah teks menjadi pesan suara alami Chlona | Format: !tts <kalimat yang ingin disuarakan> |
| `!diag` | Member | DIAGNOSTICS_ENABLED=true | Cek kondisi Allybot dan kecepatan responsnya | Cukup ketik !diag. |
| `!img` (animeart, bgchange, blendimage, buatgambar, charedit, cosplay, draw, editgambar, gantibg, i2i, jernihkan, logo, remix, restore, t2i, text2img, vectorlogo) | Member | AI_ENABLED=true | Membuat atau mengedit gambar dari teks maupun hingga 4 foto referensi | Format: !img <kalimat penggambaran objek> |
| `!listdonatur` | Member | Selalu | Lihat Hall of Fame para donatur Allyssea | — |
| `!pin` (pinterest) | Member | BOT_PROFILE=general | Cari gambar acak di Pinterest (hingga 10 gambar) | Format: !pin <kata kunci> [1-10] (gunakan tanda kutip jika kata kunci berakhir angka) |
| `!img2text` (deskripsigambar) [hidden] | Member | AI_ENABLED=true | Deskripsikan isi gambar menggunakan AI | — |
| `!pixiv` | Member | BOT_PROFILE=general | Cari ilustrasi acak di Pixiv (hingga 10 gambar) | Format: !pixiv <kata kunci> [1-10] (gunakan tanda kutip jika kata kunci berakhir angka) |
| `!usage` [hidden] | Member | DIAGNOSTICS_ENABLED=true | Show daily AI token usage (owner only) | — |
| `!ocr` [hidden] | Member | AI_ENABLED=true | Ekstrak teks dari gambar secara presisi menggunakan AI Vision | — |
| `!commands` (cmds) [hidden] | Member | Selalu | Lihat daftar command yang aktif | — |
| `!spotify` (play) | Member | BOT_PROFILE=general | Download lagu MP3 + lirik. Contoh: !play duka last child | Format: !spotify <judul lagu atau tautan lagu> |
| `!saudio` (soundsticker, stikersuara) | Member | BOT_PROFILE=general | Buat stiker bersuara dari video atau foto/stiker + audio/VN, opsional teks overlay atas\|bawah | Balas video dengan !saudio <teks atas> \| <teks bawah>, atau foto/stiker lalu VN. |
| `!searchcmd` [hidden] | Member | Selalu | Cari command berdasarkan kata kunci | — |
| `!sticker` (s, stiker) | Member | BOT_PROFILE=general | Ubah gambar/video/GIF menjadi stiker, opsional teks overlay atas\|bawah | Balas media dengan !s, atau !sticker <teks atas> \| <teks bawah> untuk stiker berteks. |
| `!about` [hidden] | Member | Selalu | Lihat penjelasan singkat tentang Allybot | — |
| `!toimg` (togambar) | Member | BOT_PROFILE=general | Ubah stiker diam menjadi gambar (stiker animasi diarahkan ke togif/tovideo) | Balas stiker diam dengan mengetik !toimg. |
| `!togif` (gif) | Member | BOT_PROFILE=general | Ubah video pendek menjadi GIF | Balas stiker bergerak dengan mengetik !togif. |
| `!version` [hidden] | Member | Selalu | Lihat versi Allybot | — |
| `!toaudio` (audio, tomp3) | Member | BOT_PROFILE=general | Ambil audio dari video atau audio | Balas rekaman video di obrolan dengan mengetik !toaudio. |
| `!smeme` | Member | BOT_PROFILE=general | Buat stiker meme berteks dari gambar, video/GIF, atau audio/VN | Balas gambar/video/GIF/audio lalu ketik: !smeme <teks atas> \| <teks bawah> [ukuran%] |
| `!support` [hidden] | Member | Selalu | Lihat langkah bantuan saat command bermasalah | — |
| `!vid` (i2v, omnivid, video, vidomni) | Member | BOT_PROFILE=general | Membuat video dari teks atau gambar | — |
| `!autocrop` | Member | BOT_PROFILE=general | Atur auto-crop stiker ke 1:1 untuk kamu (on/off) | — |
| `!brat` | Member | BOT_PROFILE=general | Buat gambar cover album brat teks hitam background putih dengan efek buram khas | Format: !brat <kalimat> atau balas pesan tulisan teman dengan !brat. |
| `!brats` (bratsticker) | Member | BOT_PROFILE=general | Buat stiker brat teks hitam background putih dengan efek buram khas | — |
| `!bratvid` (bratanim, bratvideo, bvid) | Member | BOT_PROFILE=general | Buat stiker animasi atau video teks brat kata demi kata | Format: !bratvid <kalimat>, atau balas pesan teks dengan !bratvid |
| `!stickerwm` (steal, swm, take) | Member | BOT_PROFILE=general | Ubah gambar/video/GIF/stiker menjadi stiker dengan pack dan author custom (take/steal) | Balas media dengan: !swm <nama paket> \| <nama pembuat> |
| `!vcompress` (vshrink) | Member | BOT_PROFILE=general | Mengecilkan ukuran file video | — |
| `!tovideo` (tomp4) | Member | BOT_PROFILE=general | Ubah stiker animasi menjadi video pendek MP4 | — |
| `!vtrim` (vcut) | Member | BOT_PROFILE=general | Memotong rentang durasi video | — |
| `!compress` (kecilkan, kompres) | Member | BOT_PROFILE=general | Perkecil ukuran gambar atau video (opsional: !compress 1-90%) | — |
| `!vspeed` (vtempo) | Member | BOT_PROFILE=general | Mengubah kecepatan pemutaran video | — |
| `!emojimix` (mixemoji) | Member | BOT_PROFILE=general | Gabungkan dua emoji menjadi satu stiker | — |
| `!kurs` (currency, fx, rate) | Member | Selalu | Konversi mata uang via Frankfurter (contoh: !kurs 100 usd idr) | Format: !kurs [jumlah] <asal> [tujuan] |
| `!vmute` (vsilence) | Member | BOT_PROFILE=general | Menghilangkan audio dari video | — |
| `!note` (bm, bookmark, catatan, notes) | Member | Selalu | Simpan & buka catatan pribadi (reply pesan: !note <judul>) | — |
| `!removebg` (nobg) [hidden] | Member | BOT_PROFILE=general | Hapus latar belakang gambar | Kirim foto dengan keterangan !removebg atau balas foto dengan !removebg. |
| `!vvn` (videotovn) | Member | BOT_PROFILE=general | Mengekstrak audio video menjadi pesan suara | — |
| `!qc` (qchat, quotly) | Member | BOT_PROFILE=general | Ubah teks atau pesan yang dibalas menjadi stiker bubble chat | Balas pesan teks dengan !qc, atau ketik !qc <teks> |
| `!ss` (screenshot) | Member | BOT_PROFILE=general | Ambil tangkapan layar sebuah website | Format: !ss <alamat tautan web> |
| `!time` [hidden] | Member | Selalu | Lihat waktu pada zona tertentu | — |
| `!tz` (jam, timezone, zona) | Member | Selalu | Konversi jam antar zona waktu (contoh: !tz 20:00 WIB) | — |
| `!vidstatus` (videostatus) | Member | BOT_PROFILE=general | Cek status antrean dan sisa jatah harian video | — |
| `!clean` (bersihlink, cleanurl, untrack) | Member | Selalu | Bersihkan parameter pelacak (utm, fbclid, igsh, si) dari URL | — |
| `!date` [hidden] | Member | Selalu | Lihat tanggal hari ini | — |
| `!iqc` (fakechat, iosqc) | Member | BOT_PROFILE=general | Buat fake chat aesthetic bergaya WhatsApp iOS context menu | Balas pesan teks dengan !iqc, atau ketik !iqc <teks> |
| `!spack` (pack, stickerpack) | Member | BOT_PROFILE=general | Kumpulkan gambar/stiker/video (maks 10 MB) menjadi paket stiker | — |
| `!vidmodels` (videomodels) | Member | BOT_PROFILE=general | Daftar perintah pengolahan video | — |
| `!iqcs` (fakechatsticker, iosqcs, iqcsticker) | Member | BOT_PROFILE=general | Buat stiker fake chat aesthetic bergaya WhatsApp iOS context menu | — |
| `!qr` | Member | BOT_PROFILE=general | Buat atau baca kode QR lewat goQR | Format: !qr <teks> atau !qr read [URL gambar] |
| `!scanqr` (cekqr, qrread, readqr) | Member | BOT_PROFILE=general | Pindai dan baca teks dari gambar kode QR (kirim atau balas foto QR) | — |
| `!remind` (ingatkan, ingetin, pengingat) | Member | Selalu | Atur pengingat dengan bahasa santai. Contoh: !remind besok jam 7 pagi sahur | — |
| `!tourl` | Member | BOT_PROFILE=general | Unggah media ke penyimpanan publik dan dapatkan link | — |
| `!ttstalk` (tiktokstalk) | Member | BOT_PROFILE=general | Lihat profil dan statistik akun TikTok secara visual | — |
| `!x` (faketweet, tweet, xpost) | Member | BOT_PROFILE=general | Buat kartu postingan Twitter/X mockup yang elegan | — |
| `!igstalk` (instagramstalk) | Member | BOT_PROFILE=general | Lihat profil dan statistik akun Instagram secara visual | — |
| `!remindlist` (cekremind, daftarpengingat) | Member | Selalu | Lihat daftar pengingat aktif milikmu | — |
| `!ytmp3` (yt2mp3, yta, ytaudio) | Member | BOT_PROFILE=general | Unduh audio dari YouTube | Format: !ytmp3 <tautan video YouTube> |
| `!reminddel` (cancelremind, hapuspengingat) | Member | Selalu | Batalkan pengingat berdasarkan ID. Contoh: !reminddel rem_12345678 | — |
| `!ytmp4` (ytv, ytvideo) | Member | BOT_PROFILE=general | Unduh video dari YouTube | Format: !ytmp4 <tautan video YouTube> |
| `!piagam` (cert, sertifikat) | Member | Selalu | Terbitkan Piagam Penghargaan PDF resmi Allyssea. Contoh: !piagam Cyrus \| Juara 1 Turnamen Catur | — |
| `!schedule` (jadwalpesan, terjadwal) | Member | Selalu | Jadwalkan pesan/pengumuman otomatis (10 menit s/d 14 hari ke depan) | — |
| `!yt2` (youtube2, yt) [hidden] | Member | BOT_PROFILE=general | Unduh video atau audio dari YouTube via yt-dlp | — |
| `!exif` (camera, kamera) | Member | BOT_PROFILE=general | Cek metadata EXIF kamera dari foto yang dikirim atau dibalas | — |
| `!schedulelist` (daftarjadwal) | Member | Selalu | Lihat daftar pesan terjadwal milikmu | — |
| `!tik` (tiktok, tt) | Member | BOT_PROFILE=general | Unduh video TikTok tanpa watermark | Format: !tik <tautan video TikTok> |
| `!scheduledel` (bataljadwal) | Member | Selalu | Batalkan pesan terjadwal | — |
| `!tik2mp3` (tikmp3, tiktokaudio, ttmp3) | Member | BOT_PROFILE=general | Unduh audio/musik dari TikTok | Format: !tik2mp3 <tautan video TikTok> |
| `!label` (memberlabel) | Admin | Selalu | Atur label member bot di grup ini (maks 30 karakter) | — |
| `!hd` (remini, upscale) | Member | BOT_PROFILE=general | Tingkatkan kualitas gambar menjadi HD / jernih | Kirim foto dengan keterangan !hd atau balas foto yang ingin dijernihkan dengan !hd. |
| `!anime` | Member | BOT_PROFILE=general | Cari anime berdasarkan judul | Format: !anime <judul> |
| `!deal` | Member | BOT_PROFILE=general | Cari diskon game di CheapShark | Format: !deal [judul game] |
| `!joke` | Member | BOT_PROFILE=general | Baca lelucon acak dari JokeAPI | Format: !joke |
| `!libur` | Member | BOT_PROFILE=general | Lihat hari libur nasional Indonesia | Format: !libur [tahun] |
| `!reaction` | Member | BOT_PROFILE=general | Kirim GIF reaksi dari NekosBest | Format: !reaction <kategori> |
| `!trace` | Member | BOT_PROFILE=general | Kenali anime dari tangkapan layar | Balas gambar dengan !trace |
| `!amprem` (am) [hidden] | Member | BOT_PROFILE=general | Alight Motion premium activator. | — |
| `!buku` | Member | BOT_PROFILE=general | Cari buku di Open Library | Format: !buku <judul atau penulis> |
| `!gempa` | Member | BOT_PROFILE=general | Gempa terkini di sekitar Indonesia | Format: !gempa |
| `!lagu` | Member | BOT_PROFILE=general | Cari lagu di iTunes | Format: !lagu <judul atau artis> |
| `!musicstats` [hidden] | Member | BOT_PROFILE=general | Statistik music plugin (owner only) | — |
| `!nasihat` | Member | BOT_PROFILE=general | Nasihat acak | Format: !nasihat |
| `!negara` | Member | BOT_PROFILE=general | Cari negara di REST Countries | Format: !negara <nama Inggris atau kode negara> |
| `!arti` | Member | BOT_PROFILE=general | Cari definisi kata bahasa Inggris | Format: !arti <kata bahasa Inggris> |
| `!avatar` | Member | BOT_PROFILE=general | Buat avatar DiceBear dari nama | Format: !avatar <nama> \| <gaya opsional> |
| `!musicstats` [hidden] | Member | BOT_PROFILE=general | Statistik music plugin (owner only) | — |
| `!pokemon` | Member | BOT_PROFILE=general | Cari tipe, kemampuan, dan statistik Pokémon | Format: !pokemon <nama atau nomor> |
| `!series` | Member | BOT_PROFILE=general | Cari info serial TV dari TVmaze | Format: !series <judul> |
| `!setdonasi` (adddonatur) [hidden] | Owner | Selalu | Atur status Donator Seumur Hidup untuk pengguna | — |

## utility (10)

| Command | Akses | Kondisi | Fungsi | Contoh |
|---|---|---|---|---|
| `!menfess` (confess, fess, menfes) | Member | MENFESS_ENABLED=true, BOT_PROFILE=general | Kirim pesan rahasia anonim ke nomor WhatsApp manapun. | — |
| `!stopmenfess` (endmenfess, stopmf) | Member | MENFESS_ENABLED=true, BOT_PROFILE=general | Akhiri sesi percakapan Menfess aktif saat ini. | — |
| `!blockmenfess` (blockmf) | Member | MENFESS_ENABLED=true, BOT_PROFILE=general | Blokir pengirim Menfess aktif agar tidak dapat mengirim pesan lagi. | — |
| `!offmenfess` (menfesoff, menfessoff, offmenfes) | Member | MENFESS_ENABLED=true, BOT_PROFILE=general | Nonaktifkan penerimaan pesan rahasia (Menfess) dari siapapun (Do Not Disturb). | — |
| `!onmenfess` (menfeson, menfesson, onmenfes) | Member | MENFESS_ENABLED=true, BOT_PROFILE=general | Aktifkan kembali penerimaan pesan rahasia (Menfess). | — |
| `!ayat` | Member | BOT_PROFILE=general | Baca ayat pilihan atau acak dengan terjemahan Kemenag RI | Format: !ayat [surah:ayat] |
| `!doa` | Member | BOT_PROFILE=general | Baca doa harian berdasarkan kategori | Format: !doa <nama doa> |
| `!quran` | Member | BOT_PROFILE=general | Baca ayat Quran beserta terjemahannya | Format: !quran <nama atau nomor surah> |
| `!setmenfess` (menfessquota, setkuotamenfess, setmenfes) [hidden] | Owner | MENFESS_ENABLED=true, BOT_PROFILE=general | Atur kuota harian Menfess untuk pengguna tertentu (Owner only). | — |
| `!sholat` | Member | BOT_PROFILE=general | Cek jadwal sholat hari ini atau kelola reminder grup | Format: !sholat <nama kota> |

Total: 243 command terdaftar (skenario full, profil general). Regenerasi: `node scripts/generate-command-catalog.mjs`.
