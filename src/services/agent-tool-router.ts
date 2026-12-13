/**
 * Fase 2 token diet — router tool deterministik (desain
 * `allybot-fase2-router-design-2026-12-07.md` §3–§6).
 *
 * Router jalan SEKALI per turn (step 0), atas teks pesan + quote +
 * konteks ruang. Bias: high-recall untuk 12 tool aman, high-precision
 * (compound gate) untuk 3 tool high-impact. Tidak ada panggilan LLM,
 * tidak ada perubahan perilaku eksekutor tool mana pun — router hanya
 * memilih SUBSET tool yang dikirim ke model di turn itu.
 *
 * Profil v1: `chat_core` (11 tool, selalu dikirim) + hasil trigger +
 * eskalasi mandiri lewat `enable_extra_tools`. Bila router ragu
 * (tidak ada trigger cocok) → inti saja + `enable_extra_tools`,
 * BUKAN 31 tool penuh. Bila router error / dimatikan (kill-switch
 * `AGENT_TOOL_ROUTER_ENABLED=false`) → fail-open ke 31 tool penuh.
 */
import { tool } from 'ai'
import { z } from 'zod'

/** Nama tool `enable_extra_tools` — eskalasi mandiri model (§5). */
export const ENABLE_EXTRA_TOOLS_NAME = 'enable_extra_tools'

/** 11 tool inti `chat_core` (§3.1 + 2 ekspresi diri Chlona) — selalu dikirim. */
export const CHAT_CORE_TOOLS: readonly string[] = [
  'dispatch_bot_tool',
  'query_database',
  'lookup_person',
  'read_group_history',
  'resolve_group_mentions',
  'search_knowledge_vault',
  'search_cross_group_archive',
  'run_moderation_triage',
  'who_mentioned',
  // Ekspresi diri Chlona (13 Des 2026): stiker chibi + potret diri
  // sebagai alat persona — selalu tersedia, termasuk fast lane.
  'send_chlona_sticker',
  'send_chlona_portrait',
]

/** 3 tool high-impact (§4.2) — compound gate + DIKECUALIKAN dari enum eskalasi. */
export const HIGH_IMPACT_TOOLS: readonly string[] = [
  'tag_all_group_members',
  'schedule_group_message',
  'set_afk_status',
]

/**
 * 17 tool non-inti NON-high-impact (§5) — satu-satunya nama yang boleh
 * dibuka lewat `enable_extra_tools`. 20 non-inti − 3 high-impact.
 */
export const EXTRA_TOOLS_ENUM: readonly string[] = [
  'archive_aggregate',
  'list_directory',
  'recall_user_memory',
  'save_user_fact',
  'load_writing_skill',
  'rp_check_character',
  'rp_check_sona',
  'rp_world_pulse',
  'web_search',
  'fetch_webpage',
  'wiki_lookup',
  'weather_lookup',
  'prayer_times',
  'manage_reminder',
  'chess_lookup',
  'run_sandbox_compute',
  'flow_studio',
]

/** Seluruh 31 tool agent (§2 desain + 2 ekspresi diri) — urutan daftar desain. */
export const ALL_AGENT_TOOLS: readonly string[] = [
  'read_group_history',
  'search_cross_group_archive',
  'archive_aggregate',
  'list_directory',
  'query_database',
  'lookup_person',
  'run_moderation_triage',
  'who_mentioned',
  'resolve_group_mentions',
  'tag_all_group_members',
  'recall_user_memory',
  'save_user_fact',
  'search_knowledge_vault',
  'load_writing_skill',
  'rp_check_character',
  'rp_check_sona',
  'rp_world_pulse',
  'web_search',
  'fetch_webpage',
  'wiki_lookup',
  'weather_lookup',
  'prayer_times',
  'schedule_group_message',
  'manage_reminder',
  'set_afk_status',
  'chess_lookup',
  'run_sandbox_compute',
  'dispatch_bot_tool',
  'flow_studio',
  'send_chlona_sticker',
  'send_chlona_portrait',
]

export interface AgentToolRouterContext {
  readonly isGroup: boolean
  readonly isRpGroup: boolean
  readonly hasMedia: boolean
  readonly quotedHasMedia: boolean
  /**
   * Gambar (bukan media apa pun — VN audio/video/stiker tidak ikut)
   * terlampir langsung / di-reply. Kehadirannya sendiri membuka
   * `flow_studio` (lihat aturan trigger di bawah): membuka tool bukan
   * memanggilnya, model tetap memutuskan dari teks user. Opsional
   * supaya pemanggil lama yang hanya tahu `hasMedia` tidak berubah
   * perilaku — pemanggil produksi mengisinya dari `media.kind`.
   */
  readonly hasImageMedia?: boolean
  readonly quotedHasImageMedia?: boolean
}

export interface AgentToolRouterInput {
  readonly messageText: string
  readonly quotedText?: string
}

export type AgentToolProfile = 'chat_core' | 'chat_core_plus_triggers' | 'full'

export interface AgentToolSelection {
  /** Set aktif turn ini: inti + hasil trigger + `enable_extra_tools`. */
  readonly tools: readonly string[]
  /** Nama tool yang trigger-nya cocok, urutan tabel trigger. */
  readonly triggerHits: readonly string[]
  readonly profile: AgentToolProfile
}

/** Konteks kosong yang aman — semua trigger berbasis teks tetap jalan. */
export const EMPTY_ROUTER_CONTEXT: AgentToolRouterContext = {
  isGroup: false,
  isRpGroup: false,
  hasMedia: false,
  quotedHasMedia: false,
  hasImageMedia: false,
  quotedHasImageMedia: false,
}

// ---------------------------------------------------------------------------
// Tabel trigger (§4). Regex disalin VERBATIM dari Neon §4b
// (`allybot-fase1-drafts-neon-2026-12-04.md`) untuk 12 tool aman + 3
// compound gate high-impact, dan dari desain §4.3 untuk 6 trigger baru.
// Scope: 'message' = messageText saja; 'both' = messageText + quotedText.
// ---------------------------------------------------------------------------

type TriggerScope = 'message' | 'both'

interface TriggerRule {
  readonly tool: string
  readonly scope: TriggerScope
  readonly test: (messageText: string, quotedText: string, ctx: AgentToolRouterContext) => boolean
}

function scopedText(scope: TriggerScope, messageText: string, quotedText: string): string {
  return scope === 'both' ? `${messageText}\n${quotedText}` : messageText
}

// ---------------------------------------------------------------------------
// Intent buat/edit gambar (`flow_studio`) — satu sumber kebenaran untuk
// trigger router DAN bypass vision di plugin ai (gambar terlampir/di-reply
// + permintaan edit harus masuk agent, bukan dijawab model vision teks
// yang lalu mengaku tidak bisa mewarnai — insiden 2026-12-11 "warnai
// panel ini": `warnai` dulu hanya ada di cabang bergate media dan
// `panel` bukan kata benda visual, jadi turn tanpa flag media tidak
// pernah membuka tool-nya).
// Bias high-recall (tool aman): membuka tool ≠ memanggilnya. Penjaga
// false-positive: kata benda visual saja (panel/komik/lineart/warna)
// TIDAK memicu — harus ada verba buat/edit/warna atau frasa edit.
// ---------------------------------------------------------------------------

/** Stiker brat/smeme + pencarian gambar bukan tugas flow_studio. */
function isFlowStudioExcludedText(s: string): boolean {
  return (
    /\b(stiker|sticker|brat|smeme|cari(?:kan|in)?\s+(?:gambar|foto))\b/i.test(s) &&
    !/\b(edit(?:in|kan)?|generate|ai|video|animasi|transparan|cutout|background|warnai|warnain|mewarnai|coloring|colouring|colorize|colourise|panel|lineart|sketsa|arsir|shading|perbaiki|suasana|objek)\b/i.test(s)
  )
}

/**
 * Apakah teks (pesan + quote) adalah permintaan buat/edit gambar?
 * TIDAK termasuk aturan "gambar terlampir saja membuka tool" — itu
 * keputusan router di tabel trigger; pemanggil bypass vision memakai
 * fungsi ini supaya pertanyaan isi gambar ("gambar apa ini?") tetap
 * dijawab jalur vision.
 */
export function matchesFlowStudioIntent(
  messageText: string,
  quotedText = '',
  ctx: Partial<AgentToolRouterContext> = {},
): boolean {
  const s = scopedText('both', messageText ?? '', quotedText ?? '')
  const mediaPresent = Boolean(
    ctx.hasMedia || ctx.quotedHasMedia || ctx.hasImageMedia || ctx.quotedHasImageMedia,
  )
  const positive =
    // Verba buat/edit + kata benda visual (termasuk panel/komik/manga/
    // lineart/sketsa — objek coloring yang dulu tidak dikenal).
    /\b(buat(?:kan|in)?|bikin(?:in)?|generate|edit(?:in|kan)?|ubah|rombak|render|gabung(?:kan|in)?|tambah(?:kan|in)?|hapus|hilangkan|ganti|desain|warnai|warnain|mewarnai|arsir(?:kan|in)?|perbaiki|betulkan|rapikan|jadikan|gambarkan|gambarin|lukiskan|lukisin)\s+(?:[\w-]+\s+){0,3}(gambar|foto|ilustrasi|poster|banner|logo|artwork|wallpaper|background|video|animasi|klip|panel|komik|manga|lineart|line\s*art|sketsa|stiker|sticker)\b/i.test(s) ||
    /\b(gambar\s+ai|video\s+ai|edit\s+(?:foto|gambar|video)|flow\s*studio|img2img|txt2img|text\s+to\s+(?:image|video))\b/i.test(s) ||
    // Kapabilitas gambar natural tanpa kata "gambar": stiker/cutout
    // transparan, hapus/ganti background, gambarkan/lukiskan.
    /\b((?:stiker|sticker)(?:\s+[\w-]+){0,3}?\s+transparan|background\s+transparan|tanpa\s+background|cutout|(?:hapus|ganti)\s+background|gambarkan|gambarin|lukiskan|lukisin)\b/i.test(s) ||
    // Coloring ID/EN sebagai verba mandiri — "warnai panel ini",
    // "tolong mewarnai", "coloring dong", "color this panel". Kata
    // "warna/color" sebagai kata benda saja tidak cukup ("warna
    // favoritmu apa?", "what color is this?" tidak memicu).
    /\b(warnai|warnain|mewarnai|diwarnai|pewarnaan|colorize|colorise|colourize|colourise|coloring|colouring)\b/i.test(s) ||
    /\bcolou?r\s+(?:in\s+)?(?:this|it|the|my|that)\b/i.test(s) ||
    /\b(?:beri|kasih|tambah(?:kan|in)?|isi)\s+warna\b/i.test(s) ||
    /\b(?:jadi(?:kan|in)?|buat(?:kan|in)?|bikin(?:in)?)\s+(?:[\w-]+\s+){0,2}?(?:berwarna|full\s*colou?r)\b/i.test(s) ||
    // Arsir/shading: butuh objek visual/demonstratif supaya komentar
    // ("shading di gambar itu bagus", "arsiran pensilnya halus")
    // tidak ikut memicu.
    /\barsir(?:kan|in)?\b[^\n]*\b(panel|komik|manga|lineart|line\s*art|sketsa|gambar|foto|ilustrasi|ini|itu)\b/i.test(s) ||
    /\b(?:tambah(?:kan|in)?|kasih|beri|buat(?:kan|in)?)\s+(?:[\w-]+\s+){0,2}?shading\b/i.test(s) ||
    /\bshading(?:-?in|kan)?\s+(?:panel|komik|manga|lineart|line\s*art|sketsa|gambar|foto|ini|itu)\b/i.test(s) ||
    // Frasa edit tanpa kata benda gambar: ubah/ganti warna, ganti
    // suasana (bukan suasana hati), hapus/tambah objek, EN setara.
    /\b(?:ubah|ganti(?:kan)?)\s+(?:[\w-]+\s+){0,2}?(?:warna|colou?r)\b/i.test(s) ||
    /\bganti\s+suasana(?:nya)?\b(?!\s+hati\b)/i.test(s) ||
    /\b(?:hapus|hilangkan|remove|delete|erase)\s+(?:[\w-]+\s+){0,2}?(?:objek|object|orang|person|watermark)\b/i.test(s) ||
    /\b(?:tambah(?:kan|in)?|add)\s+(?:[\w-]+\s+){0,2}?(?:objek|object)\b/i.test(s) ||
    /\b(?:fix|edit|change|remove|add|replace|enhance|restore|redraw)\s+(?:[\w-]+\s+){0,3}?(?:image|photo|picture|panel|comic|manga|lineart|sketch|background|colou?r|object)\b/i.test(s) ||
    /\bmake\s+(?:it|this)\s+(?:[\w-]+\s+){0,2}?(?:colou?rful|anime|night|day|sunset|vintage|realistic|cartoon)\b/i.test(s) ||
    // Media terlampir/di-reply + verba edit lemah apa pun.
    (mediaPresent &&
      /\b(edit(?:in|kan)?|ubah|bikin\s+jadi|buat\s+jadi|jadikan|rombak|tambah(?:kan|in)?|hapus|hilangkan|ganti|warnai|warnain|mewarnai|arsir(?:kan|in)?|shading|perbaiki|betulkan|rapikan|background|animasi(?:kan|in)|berwarna|full\s*colou?r|gerak(?:kan|in)|crop|potong|add|remove|change|fix|make\s+it)\b/i.test(s))
  if (!positive) return false
  return !isFlowStudioExcludedText(s)
}

const TRIGGER_RULES: readonly TriggerRule[] = [
  // --- 12 tool aman (§4.1, Neon §4b verbatim) ---
  {
    tool: 'rp_check_character',
    scope: 'both',
    test: (m, q, ctx) => {
      const s = scopedText('both', m, q)
      if (/(?<!\w)!kartu\b|\b(cek\s+(?:char|karakter|oc|profil\s+rp|sheet)|status\s+karakter|kartu\s+karakter|biodata\s+(?:char|karakter|oc)|stat(?:s|istik)?\s+(?:char|karakter|oc))\b/i.test(s)) return true
      return ctx.isRpGroup && /\b(karakter|char|oc|sheet|tier|stats?)\b/i.test(s)
    },
  },
  {
    tool: 'rp_check_sona',
    scope: 'both',
    test: (m, q) => /\b(sona|cek\s+sona|saldo\s+sona|koin\s+sona|poin\s+sona|dompet\s+rp|status\s+sona)\b/i.test(scopedText('both', m, q)),
  },
  {
    tool: 'rp_world_pulse',
    scope: 'message',
    test: (m) => /\b(world\s*pulse|denyut\s+dunia|kabar\s+dunia\s+rp|status\s+dunia|kalender\s+(?:rp|allyssea|kekaisaran)|tanggal\s+(?:rp|in-?game|in-?universe)|cuaca\s+(?:rp|dunia|kekaisaran)|kondisi\s+(?:dunia|kekaisaran|wilayah))\b/i.test(m),
  },
  {
    tool: 'fetch_webpage',
    scope: 'both',
    test: (m, q) => {
      const s = scopedText('both', m, q)
      return /https?:\/\/\S+/i.test(s) || /\b(buka|baca(?:in)?|cek|ringkas(?:in)?|isi)\s+(?:link|url|web|tautan|halaman|artikel)\b/i.test(s)
    },
  },
  {
    tool: 'wiki_lookup',
    scope: 'message',
    test: (m) =>
      /\b(wikipedia|wiki|ensiklopedia|cari\s+di\s+wiki)\b/i.test(m) &&
      !/\bwiki\s+(?:internal|allyssea)\b/i.test(m),
  },
  {
    tool: 'weather_lookup',
    scope: 'message',
    test: (m) =>
      /\b(cuaca|prakiraan\s+cuaca|ramalan\s+cuaca|bmkg|suhu\s+(?:di|hari\s+ini|sekarang)|(?:hujan|panas|mendung)\s+(?:gak|nggak|ngga|ga|tidak)\s+di)\b/i.test(m) &&
      !/\bcuaca\s+(?:rp|dunia|kekaisaran)\b/i.test(m),
  },
  {
    tool: 'prayer_times',
    scope: 'message',
    test: (m) => /\b(jadwal\s+(?:sholat|salat|solat|ibadah|imsak)|(?:jam|waktu|kapan)\s+(?:imsak|subuh|dzuhur|zuhur|ashar|asar|maghrib|magrib|isya|buka\s+puasa|adzan|azan)|imsakiyah)\b/i.test(m),
  },
  {
    tool: 'manage_reminder',
    scope: 'message',
    test: (m) => /\b((?:ingatkan|ingetin)\s+(?:aku|gue|gw|saya|dong|ya|nanti|besok|lusa|jam|\d)|reminder|pengingat|(?:pasang|set)\s+alarm|(?:daftar|list|hapus|batal(?:kan|in))\s+(?:pengingat|reminder))\b/i.test(m),
  },
  {
    tool: 'chess_lookup',
    scope: 'both',
    test: (m, q) => /\b(catur|chess|lichess|chess\.com|rating\s+(?:catur|elo)|elo\s+catur|pgn|fen|gambit|skakmat|pembukaan\s+catur)\b/i.test(scopedText('both', m, q)),
  },
  {
    tool: 'flow_studio',
    scope: 'both',
    test: (m, q, ctx) => {
      if (matchesFlowStudioIntent(m, q, ctx)) return true
      // Gambar terlampir/di-reply SENDIRI membuka tool walau kata
      // kunci lemah/tidak ada ("tolong dong ini", "yang ini ya"):
      // membuka ≠ memanggil — panduan flow_studio memerintahkan model
      // hanya memanggil bila diminta buat/edit, dan menjawab teks
      // untuk pertanyaan biasa. Biaya: deskripsi+panduan tool di turn
      // bergambar yang memang sudah mahal; VN audio/video/stiker
      // TIDAK ikut (flag gambar spesifik, bukan hasMedia umum).
      // Penjaga: permintaan stiker brat/pencarian gambar tetap tidak
      // membuka tool hanya karena ada gambar.
      if (!ctx.hasImageMedia && !ctx.quotedHasImageMedia) return false
      return !isFlowStudioExcludedText(scopedText('both', m, q))
    },
  },
  // search_knowledge_vault SUDAH di inti — triggernya TIDAK dipakai
  // (dipertahankan di desain hanya sebagai arsip, §4.1).
  {
    tool: 'save_user_fact',
    scope: 'message',
    test: (m) => /\b((?:ingat|inget)(?:in)?\s+(?:ya\s+)?(?:bahwa|kalau|kalo|kl)\b|catat(?:in)?\s+(?:ya\s+)?(?:bahwa|kalau|kalo|kl|fakta|info|ini)\b|simpan\s+(?:fakta|info|data|preferensi|biodata)\b|jangan\s+lupa\s+(?:aku|gue|gw|saya|kalau|kalo)\b|panggil\s+(?:aku|gue|gw|saya)\s+\S|nama\s+(?:asliku|panggilanku)\s+\S|(?:ultah|ulang\s+tahun)(?:ku)?\s+\S)/i.test(m),
  },
  // --- 3 compound gate high-impact (§4.2, Neon §4b verbatim) ---
  {
    tool: 'tag_all_group_members',
    scope: 'message',
    test: (m, _q, ctx) => {
      if (!ctx.isGroup) return false
      const positive = /(?<!\w)@(?:all|semua|everyone)\b|\b(tag\s*all|tagall|hidetag|tag\s+semua|mention\s+semua|panggil\s+semua|colek\s+semua|notif\s+semua)\b/i.test(m)
      if (!positive) return false
      const negative = /\b(jangan|ga\s+usah|gak\s+usah|nggak\s+usah|siapa\s+yang|tadi\s+ada|kenapa|apa\s+itu)\b.{0,25}(?:(?<!\w)@(?:all|semua|everyone)\b|\b(?:tag\s*all|tagall|hidetag|tag\s+semua)\b)/i.test(m)
      return !negative
    },
  },
  {
    tool: 'schedule_group_message',
    scope: 'message',
    test: (m) => {
      const explicit = /\b(jadwalkan|jadwalin|schedule)\b/i.test(m)
      const positive =
        /\b(jadwalkan|jadwalin|schedule|kirim\s+otomatis|posting\s+otomatis|umumkan\s+(?:nanti|besok|jam|otomatis)|broadcast\s+(?:nanti|besok|jam)|set\s+jadwal\s+pesan|auto\s*(?:send|post|kirim))\b/i.test(m) ||
        (/\b(kirim|post|umumin|umumkan)\b/i.test(m) &&
          /\b(nanti\s+jam|besok|lusa|\d+\s*(?:menit|jam|hari)\s+lagi|pukul\s+\d|jam\s+\d)\b/i.test(m))
      if (!positive) return false
      if (explicit) return true
      const negative = /\b(jadwal\s+(?:sholat|salat|rapat|event|kuliah|bola|film|tayang)|jam\s+berapa\s+jadwal|kapan\s+jadwal)\b/i.test(m)
      return !negative
    },
  },
  {
    tool: 'set_afk_status',
    scope: 'message',
    test: (m) => {
      const positive =
        /^!?afk\b/i.test(m) ||
        /\b((?:set|pasang|aktif(?:kan|in)|nyala(?:kan|in)|mati(?:kan|in)|cabut|hapus|off)\s+afk|unafk|batal\s+afk|(?:aku|gue|gw|saya|w|ane)\s+(?:mau|izin|ijin|lagi|mo|bakal)?\s*(?:set\s+)?afk)\b/i.test(m)
      if (!positive) return false
      return !/\b(apakah|masih|lagi\s+pada|siapa\s+yang)\s+afk\b/i.test(m)
    },
  },
  // --- 6 trigger baru (§4.3 desain) ---
  {
    tool: 'archive_aggregate',
    scope: 'both',
    test: (m, q) => /\b(sepi\s*(?:kah|gak|nggak)?|berapa\s+(?:banyak\s+)?pesan|total\s+pesan|aktivitas\s+grup|paling\s+(?:aktif|ramai|sering\s+(?:chat|ngobrol))|statistik\s+(?:grup|chat|pesan)|rekap\s+angka|hitung\s+pesan)\b/i.test(scopedText('both', m, q)),
  },
  {
    tool: 'list_directory',
    scope: 'both',
    test: (m, q) => /\b(daftar\s+(?:member|anggota)|list\s+(?:member|anggota)|direktori\s+(?:member|anggota)|siapa\s+saja\s+(?:yang\s+)?(?:member|anggota|di\s+grup\s+ini))\b/i.test(scopedText('both', m, q)),
  },
  {
    tool: 'recall_user_memory',
    scope: 'both',
    test: (m, q) => /\b(apa\s+yang\s+(?:kamu\s+)?(?:ingat|tahu|tau)\s+tentang\s+(?:aku|gue|gw|saya|diriku)|inget\s+(?:nggak|gak|ga)\s+(?:tentang\s+)?(?:aku|gue|gw|saya)|memori\s+(?:ku|tentang\s+aku)|profil\s+(?:ku|saya)|tentang\s+diriku)\b/i.test(scopedText('both', m, q)),
  },
  {
    tool: 'web_search',
    scope: 'both',
    test: (m, q) => /\b(cari\s+di\s+(?:internet|web)|berita\s+(?:terkini|hari\s+ini|terbaru)|cari\s+berita|googling)\b/i.test(scopedText('both', m, q)),
  },
  {
    tool: 'load_writing_skill',
    scope: 'both',
    test: (m, q) => /\b(tulis(?:kan)?|buatkan\s+(?:tulisan|artikel|cerpen|narasi|esai|naskah|cerita)|sunting|audit\s+(?:teks|tulisan)|perbaiki\s+(?:tulisan|teks|gaya\s+(?:tulisan|bahasa))|tulis\s+ulang)\b/i.test(scopedText('both', m, q)),
  },
  {
    tool: 'run_sandbox_compute',
    scope: 'both',
    test: (m, q) => {
      const s = scopedText('both', m, q)
      return (
        /\b(simulasi|iterasi|monte\s*carlo|komputasi)\b/i.test(s) ||
        (/\bhitung\b/i.test(s) && /\b(peluang|probabilitas|ekspektasi|distribusi|kombinasi|permutasi)\b/i.test(s))
      )
    },
  },
]

/**
 * Pilih set tool aktif untuk satu turn (§3.3, §6).
 * Tanpa trigger → inti + `enable_extra_tools` (profil `chat_core`).
 * Murni deterministik; tidak melempar untuk input teks biasa.
 */
export function selectToolsForTurn(
  input: AgentToolRouterInput,
  ctx: AgentToolRouterContext = EMPTY_ROUTER_CONTEXT,
): AgentToolSelection {
  const messageText = input.messageText ?? ''
  const quotedText = input.quotedText ?? ''
  const triggerHits: string[] = []
  for (const rule of TRIGGER_RULES) {
    if (rule.test(messageText, quotedText, ctx)) triggerHits.push(rule.tool)
  }
  const tools: string[] = [...CHAT_CORE_TOOLS]
  for (const hit of triggerHits) {
    if (!tools.includes(hit)) tools.push(hit)
  }
  tools.push(ENABLE_EXTRA_TOOLS_NAME)
  return {
    tools,
    triggerHits,
    profile: triggerHits.length > 0 ? 'chat_core_plus_triggers' : 'chat_core',
  }
}

/** Set penuh 31 tool (fail-open §6 / kill-switch mati) — tanpa `enable_extra_tools`. */
export function buildFullToolSet(): readonly string[] {
  return [...ALL_AGENT_TOOLS]
}

// ---------------------------------------------------------------------------
// Fast lane chat sederhana (audit latensi Fase 3)
// ---------------------------------------------------------------------------

/** Batas panjang pesan fast lane — di atas ini selalu lane penuh. */
export const FAST_LANE_MAX_CHARS = 280
/** Batas kata pesan fast lane — di atas ini selalu lane penuh. */
export const FAST_LANE_MAX_WORDS = 45

/**
 * Tool yang boleh diminta model dari fast lane lewat `enable_extra_tools`:
 * inti + ekstra (28), TANPA 3 high-impact. Panggilan apa pun dari fast
 * lane mengeskalasi turn ke lane penuh di langkah berikutnya.
 */
export const FAST_LANE_ESCALATION_TOOLS: readonly string[] = [
  ...CHAT_CORE_TOOLS,
  ...EXTRA_TOOLS_ENUM,
]

export interface FastLaneClassification {
  readonly fast: boolean
  /** Alasan deterministik (untuk log/telemetri/test), bukan teks user. */
  readonly reason: string
}

// Pola yang MEMBATALKAN fast lane: kebutuhan tool/arsip/kanon/fitur
// command/media/longform/data terkini/orang-grup tertentu. Biasnya
// konservatif — ragu = lane penuh; fast lane hanya untuk obrolan biasa
// dan pertanyaan umum pendek yang bisa dijawab langsung.
const FAST_LANE_EXCLUSIONS: readonly { readonly reason: string; readonly pattern: RegExp }[] = [
  { reason: 'url-or-code', pattern: /https?:\/\/|```/i },
  { reason: 'mention-or-command', pattern: /@\w|^\s*[!.#]\w|\[RUN_CMD:/i },
  {
    reason: 'archive-or-history',
    pattern:
      /\b(arsip|riwayat|sejarah\s+chat|chat\s+(?:kemarin|tadi|dulu)|pesan\s+(?:kemarin|tadi|dulu|terakhir)|semua\s+pesan|dari\s+awal|baca(?:in|kan)?\s+(?:semua\s+)?pesan|keramaian|kemarin\s+(?:kita|aku|kamu|di\s+grup)|tadi\s+(?:kamu|aku|ada\s+yang|siapa)|rapat|rekap|transkrip|log\s+chat)\b/i,
  },
  {
    reason: 'canon-or-rp',
    pattern:
      /\b(allyssea|sona|astre\w*|kanon|lore|guidebook|fraksi|archon|karakter\s+(?:rp|ku|mu|saya|aku)|profil\s+rp|sheet|tier\s+karakter|world\s*pulse)\b/i,
  },
  {
    reason: 'people-or-group-data',
    pattern:
      /\b(siapa\s+(?:yang|itu|aja|saja)|namanya\s+siapa|ini\s+siapa|nge-?tag|mention|tag\s+\S+|member\s+(?:grup|ini)|anggota\s+grup|staff|cst|guider|admin\s+grup|owner\s+grup|grup\s+ini|di\s+grup\s+(?:ini|sebelah|lain)|jabatan|direktori|daftar\s+(?:member|anggota|grup))\b/i,
  },
  {
    reason: 'feature-or-media',
    pattern:
      /\b(buatkan|bikinkan|buatin|bikinin|generate|editkan|editin|warnai|warnain|mewarnai|pewarnaan|coloring|colouring|colorize|colourise|arsir|shading|lineart|stiker|sticker|gambar|foto|video|lagu|musik|play|putar(?:kan)?|download|unduh|cuaca|sholat|salat|jadwalkan|ingatkan|ingetin|reminder|pengingat|afk|menu|command|fitur|tts|voice\s*note|vn|bacakan|ucapkan|suara(?:kan|mu)?|terjemahkan|translate|ringkas(?:kan)?|summarize|werewolf|ludo|uno|game|permainan|main\s+(?:game|werewolf|ludo|uno|catur))\b/i,
  },
  {
    reason: 'longform-or-analysis',
    pattern:
      /\b(detail|lengkap|mendalam|panjang\s+lebar|esai|artikel|cerpen|dongeng|cerita(?:kan)?\s+(?:panjang|tentang\s+.+\s+secara)|puisi|naskah|analisis|analisa|bandingkan|perbandingan|pro\s*(?:dan|\/)\s*kontra|langkah-langkah|tutorial|panduan\s+lengkap|jelaskan\s+secara|uraikan|bahas\s+(?:secara|mendalam)|tuliskan|tulis\s+(?:esai|artikel|cerita|puisi|naskah|tulisan))\b/i,
  },
  {
    reason: 'current-or-external-data',
    pattern:
      /\b(berita|terkini|terbaru|harga|kurs|skor|pertandingan|jadwal\s+(?:bola|pertandingan|film|event)|cari\s+di\s+(?:internet|web)|googling|wikipedia|wiki)\b/i,
  },
  {
    reason: 'memory-or-moderation',
    pattern:
      /\b(ingat(?:kan)?\s+(?:ya|bahwa|kalau|kalo)|namaku|nama\s+aku|tentang\s+(?:aku|diriku)|profilku|laporkan|moderasi|mute|kick|ban\s+(?:dia|member)|warn\s+(?:dia|member)|spam|toxic)\b/i,
  },
  {
    reason: 'specific-date',
    pattern:
      /\b\d{1,2}\s+(?:jan(?:uari)?|feb(?:ruari)?|mar(?:et)?|apr(?:il)?|mei|jun(?:i)?|jul(?:i)?|agu(?:stus)?|sep(?:tember)?|okt(?:ober)?|nov(?:ember)?|des(?:ember)?)\b|\b(?:tanggal|tgl)\s+\d/i,
  },
]

/**
 * Klasifikasi fast lane (Fase 3): murni deterministik, tanpa LLM.
 * Fast HANYA bila pesan pendek, tanpa media/quote, tanpa trigger tool
 * router, bukan grup RP, dan tidak menyentuh pola eksklusi di atas.
 * Semua keraguan jatuh ke lane penuh (`fast: false`).
 */
export function classifyFastLaneTurn(
  input: AgentToolRouterInput,
  ctx: AgentToolRouterContext = EMPTY_ROUTER_CONTEXT,
  triggerHits: readonly string[] = [],
): FastLaneClassification {
  const text = (input.messageText ?? '').trim()
  if (!text) return { fast: false, reason: 'empty' }
  if (ctx.hasMedia || ctx.quotedHasMedia) return { fast: false, reason: 'media' }
  if ((input.quotedText ?? '').trim()) return { fast: false, reason: 'quoted' }
  if (ctx.isRpGroup) return { fast: false, reason: 'rp-group' }
  if (triggerHits.length > 0) return { fast: false, reason: 'tool-trigger' }
  if (text.length > FAST_LANE_MAX_CHARS) return { fast: false, reason: 'too-long' }
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length > FAST_LANE_MAX_WORDS) return { fast: false, reason: 'too-many-words' }
  const questions = text.split('?').length - 1
  if (questions > 2) return { fast: false, reason: 'many-questions' }
  for (const exclusion of FAST_LANE_EXCLUSIONS) {
    if (exclusion.pattern.test(text)) return { fast: false, reason: exclusion.reason }
  }
  return { fast: true, reason: 'simple-chat' }
}

/** Apakah nama tool boleh dibuka lewat eskalasi (§5)? High-impact: tidak. */
export function isEscalatableToolName(name: string): boolean {
  return (EXTRA_TOOLS_ENUM as readonly string[]).includes(name)
}

/**
 * Baca panggilan `enable_extra_tools` dari langkah-langkah sejauh ini
 * (`prepareStep` → `steps[].toolCalls[]`) dan kembalikan nama tool
 * valid yang diminta model, urutan pemanggilan, tanpa duplikat.
 * Nama di luar enum / high-impact / bukan string → diabaikan diam-diam.
 */
export function collectEnabledExtraTools(
  steps: readonly {
    readonly toolCalls?: readonly { readonly toolName?: string; readonly input?: unknown }[]
  }[],
): readonly string[] {
  const enabled: string[] = []
  for (const step of steps) {
    for (const call of step.toolCalls ?? []) {
      if (call.toolName !== ENABLE_EXTRA_TOOLS_NAME) continue
      const input = call.input as { tools?: unknown } | null | undefined
      const names = Array.isArray(input?.tools) ? input.tools : []
      for (const name of names) {
        if (typeof name !== 'string') continue
        if (!isEscalatableToolName(name)) continue
        if (!enabled.includes(name)) enabled.push(name)
      }
    }
  }
  return enabled
}

/**
 * Nama tool yang diminta lewat `enable_extra_tools` dari fast lane:
 * inti + ekstra boleh (eskalasi ke lane penuh), high-impact tetap tidak.
 * Urutan pemanggilan, tanpa duplikat.
 */
export function collectFastLaneEscalationTools(
  steps: readonly {
    readonly toolCalls?: readonly { readonly toolName?: string; readonly input?: unknown }[]
  }[],
): readonly string[] {
  const requested: string[] = []
  for (const step of steps) {
    for (const call of step.toolCalls ?? []) {
      if (call.toolName !== ENABLE_EXTRA_TOOLS_NAME) continue
      const input = call.input as { tools?: unknown } | null | undefined
      const names = Array.isArray(input?.tools) ? input.tools : []
      for (const name of names) {
        if (typeof name !== 'string') continue
        if (!(FAST_LANE_ESCALATION_TOOLS as readonly string[]).includes(name)) continue
        if (!requested.includes(name)) requested.push(name)
      }
    }
  }
  return requested
}

/** Apakah langkah-langkah sejauh ini memuat panggilan `enable_extra_tools`? */
export function hasEnableExtraToolsCall(
  steps: readonly {
    readonly toolCalls?: readonly { readonly toolName?: string; readonly input?: unknown }[]
  }[],
): boolean {
  return steps.some((step) =>
    (step.toolCalls ?? []).some((call) => call.toolName === ENABLE_EXTRA_TOOLS_NAME),
  )
}

/**
 * Komposisi `activeTools` untuk `prepareStep` (§5.2): set dasar turn ini
 * ∪ tool yang dibuka lewat eskalasi. Mengembalikan `undefined` bila
 * tidak ada perubahan (pemanggil memakai set dasar apa adanya).
 */
export function composeActiveTools(
  baseTools: readonly string[],
  steps: readonly {
    readonly toolCalls?: readonly { readonly toolName?: string; readonly input?: unknown }[]
  }[],
): readonly string[] | undefined {
  const extra = collectEnabledExtraTools(steps)
  if (extra.length === 0) return undefined
  const next = [...baseTools]
  for (const name of extra) {
    if (!next.includes(name)) next.push(name)
  }
  return next.length === baseTools.length ? undefined : next
}

// ---------------------------------------------------------------------------
// Tool `enable_extra_tools` (§5)
// ---------------------------------------------------------------------------

const ENABLE_EXTRA_TOOLS_DESCRIPTION =
  'Bila tugas butuh tool di luar yang tersedia di turn ini, panggil tool ini dengan namanya.'

/**
 * Definisi tool eskalasi. Executor HANYA pencatat: mengembalikan
 * konfirmasi singkat; pembukaan tool yang sebenarnya dilakukan
 * `prepareStep` lewat `collectEnabledExtraTools` (§5.2). Bukan
 * panggilan layanan — pemanggil TIDAK menghitungnya ke cap tool/turn.
 *
 * `onEnabled` dipanggil (best-effort, tanpa throw) dengan nama-nama
 * valid yang diminta, supaya turn bisa mencatatnya ke telemetri
 * (`extraToolsEnabled[]`, desain §8).
 */
export function createEnableExtraToolsTool(
  onEnabled?: (names: readonly string[]) => void,
  options: {
    /** Enum nama yang boleh diminta (default: 17 tool ekstra §5). */
    readonly allowedTools?: readonly string[]
    readonly description?: string
  } = {},
) {
  const allowedTools = options.allowedTools ?? EXTRA_TOOLS_ENUM
  return tool({
    description: options.description ?? ENABLE_EXTRA_TOOLS_DESCRIPTION,
    inputSchema: z.object({
      tools: z
        .array(z.enum(allowedTools as [string, ...string[]]))
        .min(1)
        .max(allowedTools.length)
        .describe('Nama tool di luar set aktif yang dibutuhkan turn ini.'),
    }),
    execute: async ({ tools }: { tools: readonly string[] }) => {
      const enabled = (Array.isArray(tools) ? tools : []).filter((name) =>
        (allowedTools as readonly string[]).includes(name),
      )
      try {
        onEnabled?.(enabled)
      } catch {
        // Pencatat tidak boleh menggagalkan turn.
      }
      return { ok: true, enabled, note: 'Tool dibuka untuk langkah berikut di turn ini.' }
    },
  })
}
