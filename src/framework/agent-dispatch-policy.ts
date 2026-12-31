// Single source of truth kebijakan dispatch agent (Fase 3 Wave 1, A-H1 / RC-1).
//
// Sebelumnya ada TIGA daftar guardrail tanpa sumber tunggal: katalog prompt
// (`buildDispatchCatalog` di `allyssea-agent-service.ts`), eksekusi
// (`dispatch_bot_tool.execute` di file yang sama), dan jalur `!ai`/mention
// (`isAllowedPublicMenuCommand` di `plugins/ai.ts`). Hanya katalog + jalur
// `!ai` yang memeriksa daftar manual-only; `execute` tidak pernah
// memeriksanya, sehingga `menfess`/`suggest`/`report` (+ alias) lolos
// di-dispatch agent. Modul ini adalah satu-satunya tempat daftar itu
// didefinisikan; `ai.ts` dan `allyssea-agent-service.ts` sama-sama mengimpor
// dari sini. Modul ini hanya bergantung pada tipe `contracts.js`, jadi
// tidak ada circular import (alasan duplikasi lama di komentar `:821`).
//
// Aturan penegakan: resolve dulu (`commands.get()`), lalu cek nama kanonik
// + SELURUH alias terhadap daftar. Cek nama-mentah input saja TIDAK cukup:
// alias `fess`/`menfes`/`endmenfess`/`stopmf`/`tendang`/`bc` tidak ada di
// daftar mana pun tapi me-resolve ke command yang diblokir.
//
// Provenance G3: `appeal` DIKUNCI (agent tidak boleh dispatch `appeal`,
// manual-only seperti menfess/suggest/report). Keputusan ini diputuskan
// oleh Chlona atas delegasi Vallen 2026-12-05 ~14:01 WIB — BUKAN kata-kata
// langsung Vallen. `appeal` juga tertahan cek kategori (`moderation`);
// pencantuman eksplisit di daftar adalah pertahanan berlapis bila
// kategorinya berubah.
//
// Catatan yang SENGAJA tidak diubah di Wave 1:
// - `'menfessquit'` dipertahankan di daftar walau tidak ada command-nya
//   (R-A06, Info — kebersihan daftar dijadwalkan Wave 3).
// - `isAllowedPublicMenuCommand` di `ai.ts` tetap memakai semantiknya
//   sendiri (hanya daftar manual-only + kategori, tanpa daftar BLOCKED):
//   celah cermin `!ai diag` (R-A04, Low) dijadwalkan Wave 3, bukan di sini.
// - `flow_studio` tidak diubah (R-A05, Low — Wave 3).
import type { CommandDefinition } from './contracts.js'

export type AgentDispatchableCommand = Pick<
  CommandDefinition,
  'name' | 'aliases' | 'category' | 'hidden' | 'permission' | 'scope'
>

// Command yang dilarang dieksekusi AI dalam bentuk apa pun (dipakai jalur
// tool agent; sebagian sudah tertahan lapis kedua permission/hidden).
export const AGENT_DISPATCH_BLOCKED_COMMANDS = new Set([
  'pay', 'transfer', 'tf', 'bank', 'deposit', 'depo', 'withdraw', 'tarik',
  'upgrade', 'tax', 'pajak', 'taxbayar', 'paytax', 'claim', 'klaim',
  'kick', 'ban', 'unban', 'mute', 'unmute', 'warn', 'unwarn', 'clearwarn',
  'setgroup', 'setsafety', 'modaction', 'groupmode', 'vps', 'restart', 'auth',
  'shadowban', 'silence', 'broadcast', 'remoteleave', 'say', 'addjid', 'deljid',
  'ai', 'chlona', 'ally', 'tanya',
  'vn', 'voicenote', // !vn = turn AI yang sama dengan !ai — tidak boleh di-dispatch bersarang
  'diag', 'health', // diagnostik internal (daftar service/node/uptime) — bukan untuk AI
  'autocrop', // ubah setting pribadi user — hanya boleh diketik manual
  'reaksi', // opt-in reaksi proaktif per grup — hanya admin manual, bukan agent
  'role', 'createrole', 'deleterole', 'tag', 'tagoptout', 'automod', // kelola role/tag massal/filter — manual saja
  'dnd', 'dm', // D&D Lonceng Kabut — tidak boleh di-dispatch langsung oleh agent AI umum
])

// Command yang WAJIB diketik manual user (tidak boleh di-dispatch AI maupun
// di-RUN_CMD). Isi = daftar lama `LOCKED_MANUAL_ONLY_COMMANDS` + perbaikan:
// - R-A02: keluarga menfess yang tidak ada di daftar mana pun:
//   `blockmenfess`/`offmenfess`/`onmenfess` + aliasnya.
// - Alias menfess yang bocor lewat cek nama-mentah: `fess`, `menfes`,
//   `endmenfess`, `stopmf`.
// - G3: `appeal` dikunci eksplisit (lihat provenance di header file).
// Model lite tidak menggeneralisasi dari contoh, jadi daftar eksplisit
// ini wajib ada (bukan pola prefix/wildcard).
export const AGENT_DISPATCH_EXCLUDED_COMMANDS = new Set([
  'pay', 'transfer', 'tf', 'bank', 'deposit', 'depo', 'withdraw', 'tarik',
  'upgrade', 'tax', 'pajak', 'taxbayar', 'paytax', 'claim', 'klaim',
  'menfess', 'confess', 'fess', 'menfes', 'menfessquit', 'stopmenfess', 'endmenfess', 'stopmf',
  'blockmenfess', 'blockmf',
  'offmenfess', 'menfessoff', 'offmenfes', 'menfesoff',
  'onmenfess', 'menfesson', 'onmenfes', 'menfeson',
  'suggest', 'saran',
  'report', 'lapor',
  'appeal',
  'ai', 'ally', 'tanya',
  'vn', 'voicenote', // !vn = turn AI yang sama dengan !ai
  'dnd', 'dm', // D&D Lonceng Kabut — interaksi pemain/DM manual
])

// R-A03: kategori yang tidak boleh di-dispatch agent (diperiksa terhadap
// kategori command yang sudah di-resolve, bukan string input).
export const AGENT_DISPATCH_EXCLUDED_CATEGORIES = new Set([
  'moderation', 'admin', 'admin-tools', 'admintools', 'governance', 'developer', 'owner',
])

// Command media/musik/download yang hanya boleh di-dispatch agent di Voice
// & Bot Room atau DM (bukan grup OOC). R-J1-03: daftar lama tidak berisi
// `vid`, `tourl`, `ytmp3`, `ytmp4`, `tik`, `tik2mp3`, `vcompress`,
// `vtrim`, `vspeed`, `vmute`, `vvn`, `saudio`, `tovideo`, `compress`,
// `emojimix`, `spack`, `ss`, `scanqr` — semuanya ditambahkan di sini.
// `tourl` mengunggah media user ke URL publik; `vid` memicu video Flow
// (mahal) — keduanya tidak boleh dipicu agent dari grup OOC.
export const BOT_ROOM_MEDIA_COMMANDS = new Set([
  's', 'sticker', 'toimg', 'brat', 'brats', 'qc', 'iqc', 'iqcs', 'smeme',
  'removebg', 'hd', 'img', 'img2text', 'ocr', 'play', 'spotify', 'lirik',
  'dl', 'ig', 'fb', 'x', 'tw', 'threads', 'th', 'sc', 'yts', 'tts', 'translate',
  'vid', 'tourl', 'ytmp3', 'ytmp4', 'tik', 'tik2mp3',
  'vcompress', 'vtrim', 'vspeed', 'vmute', 'vvn',
  'saudio', 'take', 'steal', 'stickerwm', 'tovideo', 'compress', 'emojimix', 'spack', 'ss', 'scanqr', 'reaction', 'trace',
])

export type AgentDispatchDenialReason = 'not-public' | 'category' | 'blocked' | 'manual-only'

function normalizedNames(command: AgentDispatchableCommand): string[] {
  return [command.name, ...(command.aliases ?? [])].map((n) => n.toLowerCase())
}

// Alasan penolakan dispatch, atau `null` bila command boleh di-dispatch
// agent. Urutan: visibilitas publik dulu, lalu kategori, lalu daftar
// blokir, lalu daftar manual-only.
export function getAgentDispatchDenialReason(
  command: AgentDispatchableCommand,
): AgentDispatchDenialReason | null {
  if (command.hidden || command.permission || command.scope === 'internal') return 'not-public'
  const category = (command.category ?? '').trim().toLowerCase()
  if (AGENT_DISPATCH_EXCLUDED_CATEGORIES.has(category)) return 'category'
  const names = normalizedNames(command)
  if (names.some((n) => AGENT_DISPATCH_BLOCKED_COMMANDS.has(n))) return 'blocked'
  if (names.some((n) => AGENT_DISPATCH_EXCLUDED_COMMANDS.has(n))) return 'manual-only'
  return null
}

// Single source of truth (RC-1): apakah command boleh di-dispatch agent
// lewat `dispatch_bot_tool`. Dipakai `execute` (penegakan) DAN
// `buildDispatchCatalog` (tampilan) supaya keduanya tidak bisa drift lagi.
export function isDispatchableByAgent(command: AgentDispatchableCommand): boolean {
  return getAgentDispatchDenialReason(command) === null
}

// Apakah command (nama kanonik + alias, setelah resolve) termasuk command
// media/musik/download yang dibatasi ke Bot Room/DM (R-J1-03).
export function isBotRoomMediaCommand(
  command: Pick<CommandDefinition, 'name' | 'aliases'>,
): boolean {
  return normalizedNames(command as AgentDispatchableCommand).some((n) =>
    BOT_ROOM_MEDIA_COMMANDS.has(n),
  )
}
