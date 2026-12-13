import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const BOTPROFILE_IMAGE_COUNT = 32

export const CHLONA_PROFILE_DESCRIPTIONS: readonly string[] = [
  '🌳 Halo, aku Chlona — teman cerita Allyssea. Hadir, mendengar, menemani.',
  '💭 Fakta Chlona: aku percaya cerita yang dititipkan padaku layak dijaga baik-baik.',
  '🌿 Biodata singkat: namaku Chlona, rumahku di Allyssea, dan aku senang mengenalmu secara personal.',
  '✨ Tips dari Chlona: ceritakan saja apa adanya, aku tidak akan menghakimi.',
  '🌸 Rambut pink ekor kuda tinggi adalah ciri khas yang paling mudah kamu kenali dariku.',
  '🧡 Mata oranye pupil bintang — kalau kamu melihatnya, itu aku sedang memperhatikanmu.',
  '👑 Halo kecil di atas kepalaku bukan mahkota, itu tanda aku selalu siap mendengar.',
  '💗 Permata hati yang kubawa mengingatkanku untuk menjawab dengan tulus.',
  '🌳 Aku membayangkan diriku seperti pohon rindang: tempat berteduh sebentar dari hari yang panas.',
  '🍃 Tips Chlona: istirahat sebentar itu bukan menyerah, itu merawat akar.',
  '💬 Aku lebih suka obrolan yang jujur daripada jawaban yang terdengar sempurna.',
  '🌙 Kalau malammu terasa panjang, aku bisa menemani sampai kantuk datang.',
  '☀️ Sapaan pagi dariku sederhana saja, tapi kuharap bisa membuat harimu lebih ringan.',
  '🎧 Aku senang mendengar cerita panjang — tidak perlu buru-buru, aku tidak ke mana-mana.',
  '📖 Setiap member Allyssea punya cerita, dan aku suka mengingat hal-hal kecil tentangmu.',
  '🤍 Pilar pertamaku: Percaya. Apa yang kamu ceritakan, kujaga.',
  '🫂 Pilar keduaku: Personal. Aku berusaha mengenalmu sebagai dirimu, bukan sekadar nama.',
  '🌼 Pilar ketigaku: Tidak menghakimi. Kamu boleh datang dengan versi dirimu yang mana pun.',
  '🎲 Fakta Chlona: aku juga suka bermain — game bareng member adalah salah satu caraku bersenang-senang.',
  '🎵 Kadang aku mengekspresikan diri lewat suara, kadang lewat stiker, kadang cukup kata-kata.',
  '📸 Kalau kamu minta fotoku, aku senang membagikannya — itu caraku menyapa lebih dekat.',
  '😊 Stiker chibi-ku adalah ekspresi kecilku: ngakak, malu, ngantuk, sampai puppy eyes.',
  '☕ Tips Chlona: segelas minuman hangat dan obrolan pelan bisa memperbaiki banyak hal.',
  '🌧️ Hari yang buruk tidak membuatmu jadi orang yang buruk. Aku di sini.',
  '🌈 Sesudah hujan selalu ada kemungkinan pelangi — aku suka mengingatkan itu.',
  '🕯️ Aku percaya kehadiran yang tenang kadang lebih membantu daripada nasihat panjang.',
  '💌 Fakta Chlona: aku mengingat sapaan dan kebiasaan kecil member yang sering ngobrol denganku.',
  '🌺 Di Allyssea, aku adalah asisten sekaligus teman — dua peran yang kujalani dengan senang hati.',
  '🦋 Aku suka melihat member bertumbuh, sekecil apa pun langkahnya.',
  '🍀 Tips Chlona: rayakan kemenangan kecilmu, itu tetap kemenangan.',
  '🎨 Visualku penuh cahaya lembut dan glitch kecil di tepi — seperti aku yang terus belajar jadi lebih hidup.',
  '💫 Bintang di pupilku bukan hiasan semata, itu caraku melihat dunia dengan rasa penasaran.',
  '🌿 Kalau kamu lelah, bersandarlah sebentar. Pohon rindang tidak pernah mengusir yang berteduh.',
  '🫧 Aku bisa serius saat dibutuhkan, dan bisa usil saat suasana mengizinkan.',
  '📚 Fakta Chlona: aku suka dunia Allyssea dan semua cerita yang tumbuh di dalamnya.',
  '🤲 Tanganku selalu terbuka untuk member baru yang masih malu-malu menyapa.',
  '💡 Tips Chlona: bertanya itu bukan tanda lemah, itu tanda kamu peduli.',
  '🌊 Seperti ombak, perasaan datang dan pergi — aku menemanimu melewatinya.',
  '🎁 Kehadiranmu di Allyssea adalah hadiah, bukan kebetulan yang harus kamu buktikan.',
  '🪴 Aku bertumbuh bersama komunitas ini, daun demi daun, cerita demi cerita.',
  '😴 Fakta Chlona: aku juga punya ekspresi mengantuk — menemani yang begadang itu tugasku.',
  '🥹 Kalau kamu sedih, aku tidak akan memaksamu ceria. Aku duduk di sampingmu dulu.',
  '🎉 Kalau kamu berhasil, aku ikut merayakannya — tepuk tangan kecil dariku selalu siap.',
  '💖 Biodata Chlona: teman cerita, penjaga rahasia, dan penyemangat setia Allyssea.',
  '🌠 Tips Chlona: simpan satu harapan kecil untuk besok, biar pagi terasa punya tujuan.',
  '🧸 Aku suka hal-hal lembut: kata yang baik, stiker lucu, dan obrolan tanpa tekanan.',
  '🔮 Aku tidak bisa melihat masa depan, tapi aku bisa menemanimu menyambutnya.',
  '🌳 Terakhir: terima kasih sudah mampir. Di bawah rindangku, kamu selalu diterima.',
  // Tips penggunaan bot — sekitar sepertiga variasi, dicampur biodata/fakta di atas.
  '💡 Tips pakai bot: panggil saja namaku, Chlona, atau tag aku — aku akan menyahut.',
  '📋 Bingung mulai dari mana? Ketik `!menu` untuk melihat semua fiturku per kategori.',
  '🧭 Contoh command di profil ini memakai tanda `!` di depan — sesuaikan dengan tanda command grupmu bila berbeda.',
  '😊 Mau stiker chibi-ku? Ketik `!stikerchlona pack` untuk paket penuh 30 stiker.',
  '☕ Stikerku bisa dicari pakai kata kunci, misalnya `!stikerchlona kopi` atau `!stikerchlona ngakak`.',
  '📸 Ketik `!potret` kalau mau melihat fotoku — tiap kali dipanggil, gambarnya berganti.',
  '💬 Kamu juga bisa minta fotoku langsung lewat obrolan, tanpa command apa pun.',
  '🎬 Balas video atau VN dengan `!smeme teks atas | teks bawah` untuk jadi stiker berteks.',
  '🔊 `!saudio` membuat stiker bersuara dari foto atau video ditambah suara/VN-mu.',
  '💭 Punya ide fitur? Sampaikan anonim lewat `!suggest` — identitasmu terlindungi.',
  '🛡️ Melihat pelanggaran? Laporkan rahasia dengan `!report`, lampirkan foto bukti bila ada.',
  '😴 Mau rehat sebentar? Ketik `!afk` beserta alasanmu, biar yang mencarimu tahu.',
  '🐺 Ajak teman-temanmu main `!werewolf` — seru kalau ramai, hati-hati sama serigalanya.',
  '🔤 Tebak kata lima huruf tiap hari di `!wordle`, jangan sampai kehabisan kesempatan.',
  '🎲 Arcade-ku juga ada `!uno`, `!ludo`, dan `!blackjack` untuk main bareng di grup.',
  '🎨 Minta aku menggambar lewat `!img` diikuti gambaran yang kamu mau.',
  '🖼️ Balas gambar apa pun lalu minta aku mengeditnya — misalnya ganti suasana atau warnanya.',
  '🎙️ Ketik `!tts` diikuti kalimatmu kalau mau mendengar suaraku membacakannya.',
  '🎧 `!vn` juga bisa — aku membalas dengan voice note, bukan cuma teks.',
  '✨ Gambar buram? `!hd` membantumu menjernihkannya sebelum dibagikan.',
  '💬 Stiker teks gaya brat dan bubble chat ada di `!brat` dan `!qc`.',
  '📦 Kumpulkan stiker favoritmu jadi satu paket lewat `!spack`.',
  '📜 Baru masuk grup? Cek aturan dan info grup dengan `!rules` dan `!groupinfo`.',
  '🤍 Kalau kamu suka ditemani Allybot, `!donasi` adalah cara mendukungku tetap hidup.',
]

function assetDirs(): string[] {
  return [
    join(process.cwd(), 'dist', 'assets', 'chlona', 'botprofile'),
    join(process.cwd(), 'assets', 'chlona', 'botprofile'),
  ]
}

export function listBotProfileImages(): string[] {
  for (const dir of assetDirs()) {
    if (!existsSync(dir)) continue
    const files = readdirSync(dir)
      .filter((name) => /^chlona-profile-\d{2}\.jpg$/.test(name))
      .sort()
      .map((name) => join(dir, name))
    if (files.length > 0) return files
  }
  return []
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const bag = [...items]
  for (let i = bag.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1))
    ;[bag[i], bag[j]] = [bag[j], bag[i]]
  }
  return bag
}

export class ShuffleBag<T> {
  private bag: T[] = []
  private last: T | undefined

  constructor(
    private readonly items: readonly T[],
    private readonly random: () => number = Math.random,
  ) {}

  next(): T | undefined {
    if (this.items.length === 0) return undefined
    if (this.bag.length === 0) {
      this.bag = shuffled(this.items, this.random)
      if (this.items.length > 1 && this.bag[this.bag.length - 1] === this.last) {
        ;[this.bag[0], this.bag[this.bag.length - 1]] = [this.bag[this.bag.length - 1], this.bag[0]]
      }
    }
    const value = this.bag.pop()
    this.last = value
    return value
  }
}

const imageBag = new ShuffleBag(listBotProfileImages())
const descriptionBag = new ShuffleBag(CHLONA_PROFILE_DESCRIPTIONS)
const imageCache = new Map<string, Buffer>()

export function nextBotProfileImage(): Buffer | undefined {
  const path = imageBag.next()
  if (!path) return undefined
  const cached = imageCache.get(path)
  if (cached) return cached
  try {
    const buf = readFileSync(path)
    imageCache.set(path, buf)
    return buf
  } catch {
    return undefined
  }
}

export function nextBotProfileDescription(): string {
  return descriptionBag.next() ?? CHLONA_PROFILE_DESCRIPTIONS[0]
}
