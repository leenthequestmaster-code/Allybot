/**
 * Template output resmi Vallen (13 Des 2026) — ornamen dipertahankan
 * persis; placeholder diisi data dinamis handler. Output template ini
 * dikirim lewat `context.reply` langsung (tanpa struktur formatter)
 * supaya mode formatter `on` tidak merender ulang/mengubah ornamennya:
 * tanpa struktur, decideOutputText selalu mengirim teks legacy persis
 * di semua mode (off/shadow/on).
 */

const FOOTER = '*© Allyssea Roleplay Community*'

export function renderAfkEnabledTemplate(userLabel: string, reason: string): string {
  return [
    '⏜︵͡    `[ 𝗔𝗙𝗞 𝗔𝗸𝘁𝗶𝗳! ]` ͡︵⏜',
    '───────────────────────',
    `- *\`!!\` ${userLabel} sekarang AFK.* 😴`,
    '*——————————*',
    `𝆺𝅥𝆹𝅥 *Alasan:* ${reason}`,
    '',
    '> `::`  ֺ  ᢗׂׂ͜🌷 ׂKirim pesan apa saja kalau sudah aktif kembali, ya! ✨',
    '───────────────────────',
    FOOTER,
  ].join('\n')
}

export interface GroupInfoTemplateData {
  readonly subject: string
  readonly totalUser: number
  readonly adminCount: number
  readonly botRole: string
  readonly description?: string
}

export function renderGroupInfoTemplate(data: GroupInfoTemplateData): string {
  return [
    '⃞⃟⃝⃝    *--* `𝗚𝗿𝗼𝘂𝗽 𝗜𝗻𝗳𝗼𝗿𝗺𝗮𝘁𝗶𝗼𝗻`',
    `┏─ ▢ ${data.subject}`,
    '*-----------------------------*',
    `┗▷ *Total User:* ${data.totalUser}`,
    `▷ *Admin:* ${data.adminCount}`,
    `▷ *Status Bot:* ${data.botRole}`,
    '▷ *Mode Grup:* NORMAL',
    '',
    '﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌',
    data.description?.trim() ? data.description.trim() : 'Tidak ada deskripsi grup',
    '﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌',
    FOOTER,
  ].join('\n')
}

export function renderMemberCountTemplate(
  subject: string,
  totalUser: number,
  adminCount: number,
): string {
  return [
    '🌟 *-| `𝗠𝗲𝗺𝗯𝗲𝗿 𝗖𝗼𝘂𝗻𝘁` |-*',
    '𓎟𓎟 ᷼⏜‌︵ 𓐅┈┈─꯭─꯭᷒ᰰ─꯭──',
    `𓏵 *Nama* :: ${subject}`,
    `𓏵 *Total User* :: ${totalUser}`,
    `𓏵 *Admin* :: ${adminCount}`,
    '',
    FOOTER,
  ].join('\n')
}

export interface ParticipantListTemplateData {
  readonly kind: 'admins' | 'members'
  readonly subject: string
  readonly page: number
  readonly totalPages: number
  readonly total: number
  /** Baris peserta halaman ini, sudah berlabel mention + peran. */
  readonly entries: readonly { readonly userLabel: string; readonly roleLabel: string }[]
  /** Nomor urut peserta pertama halaman ini (1-based). */
  readonly startIndex: number
  readonly prefix: string
}

export function renderParticipantListTemplate(data: ParticipantListTemplateData): string {
  const header =
    data.kind === 'admins'
      ? '┈𝄄─ *:🌻:* `𝗚𝗿𝗼𝘂𝗽 𝗔𝗱𝗺𝗶𝗻𝘀`'
      : '┈𝄄─ *:🍀:* `𝗚𝗿𝗼𝘂𝗽 𝗠𝗲𝗺𝗯𝗲𝗿𝘀`'
  const lines = [
    header,
    '━─┈──┈─━| 𑁍 |━─┈──┈─━',
    `➥ \`!!\` *Wilayah* :: ${data.subject}`,
    '————————————————',
    `✦⟡──|| \`𝐇𝐚𝐥𝐚𝐦𝐚𝐧\` : ${data.page}/${data.totalPages} (Total: ${data.total})`,
  ]
  if (data.entries.length === 0) {
    lines.push('Belum ada data.')
  } else {
    for (const [index, entry] of data.entries.entries()) {
      lines.push(`${data.startIndex + index}. *${entry.userLabel} — ${entry.roleLabel}*`)
    }
  }
  if (data.totalPages > 1) {
    const nextPage = data.page < data.totalPages ? data.page + 1 : 1
    lines.push(`Ketik ${data.prefix}${data.kind} ${nextPage} untuk halaman berikutnya.`)
  }
  lines.push('---', FOOTER)
  return lines.join('\n')
}

export function renderGroupRulesTemplate(
  subject: string,
  rules: string | undefined,
  prefix: string,
): string {
  const body = rules
    ? [rules]
    : [
        '*--* Aturan grup belum dikonfigurasi.',
        '',
        `_Ketik ${prefix}setrules <aturan> untuk mengaturnya._`,
      ]
  return [
    '᮫ ⟣ֹ ─ִ ִ ⚜️ `𝗚𝗿𝗼𝘂𝗽 𝗥𝘂𝗹𝗲𝘀`',
    '▬▭▬▭▬▭▬▭▬▭',
    `❈| *Name:* ${subject}`,
    '𝅄⎯꯭⎯ ⎯꯭⎯ ⎯꯭⎯ ⎯꯭⎯ ⎯꯭⎯ 𝅄',
    ...body,
    '',
    '▭▬▬▭▭▬▬▭▭▬▬▭',
    FOOTER,
  ].join('\n')
}

export function renderMemberInfoTemplate(userLabel: string, roleLabel: string): string {
  return [
    '🪬░ `𝗠𝗲𝗺𝗯𝗲𝗿 𝗜𝗻𝗳𝗼`',
    '𓎟͞𓎟͞𓎟𓎟͞𓎟͞𓎟͞𓎟͞𓎟͞𓎟',
    `ꗥ *User* :: ${userLabel}`,
    `ꗥ *Role* :: ${roleLabel}`,
    '⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤',
    FOOTER,
  ].join('\n')
}

export function renderUserPermissionTemplate(
  roleLabel: string,
  permissions: readonly string[],
): string {
  return [
    '✦ `𝗨𝘀𝗲𝗿 𝗣𝗲𝗿𝗺𝗶𝘀𝘀𝗶𝗼𝗻` ✦',
    '-✧-✧-✧-✧-✧-✧-✧-✧-✧-✧-',
    `✾ *Role* :: ${roleLabel}`,
    '——————————',
    ...permissions.map((permission) => `- *— + ${permission}*`),
    '*━━━━━━━━━━━━━━━━*',
    FOOTER,
  ].join('\n')
}

/**
 * Template User Role. `detailLines` (opsional) memuat rincian peran
 * OOC/IC/kustom/donatur yang sudah ada — disisipkan sebelum footer
 * supaya informasi lama tidak hilang.
 */
export function renderUserRoleTemplate(
  userLabel: string,
  roleLabel: string,
  detailLines: readonly string[] = [],
): string {
  return [
    '*🏵️ ... || `𝗨𝘀𝗲𝗿 𝗥𝗼𝗹𝗲`*',
    '─── ---✧✦✧--- ───',
    `✦ *User:* ${userLabel}`,
    `✦ *Role:* ${roleLabel}`,
    ...(detailLines.length > 0 ? ['', ...detailLines] : []),
    '',
    FOOTER,
  ].join('\n')
}

export function renderSuggestSuccessTemplate(token: string): string {
  return [
    '◖✅◗ *Saranmu Berhasil Dikirim!*',
    '⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤',
    `𑁍 *Nomor Tiket*: \`#${token}\``,
    '👩🏻‍⚖️░ Saranmu telah diteruskan ke pengurus secara anonim. Terima kasih atas masukannya!',
    '> 𑁍𑁍𑁍 :: *(Kirim foto/video tambahan dalam 3 menit jika ingin melampirkan bukti)*',
    '⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤',
    FOOTER,
  ].join('\n')
}

/**
 * Template katalog batch 2 Vallen (13 Des 2026): formulir !suggest,
 * !suggest grup kotak saran tidak terjangkau, !report sukses, dan
 * formulir !report. Klaim ketentuan terverifikasi di kode:
 * SUGGESTION_MIN/MAX_TEXT_LENGTH 5/1.000, lampiran maks 25 MB,
 * link/mention dilucuti sanitizeSuggestionText, jendela bukti
 * tambahan 3 menit (EVIDENCE_WINDOW_DEFAULT_MS), token HMAC anonim.
 * Pelurusan kecil: [Prefix] kapital menjadi prefix dinamis, titik
 * di dalam contoh kode report dihapus, 25mb ditulis 25 MB.
 */
export function renderSuggestFormTemplate(prefix: string): string {
  return [
    '`» 𝐅𝐎𝐑𝐌𝐔𝐋𝐈𝐑 𝐊𝐎𝐓𝐀𝐊 𝐒𝐀𝐑𝐀𝐍 «`',
    '𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟',
    '𐔌՞💭 :: Sampaikan ide, kritik, atau saran perbaikan secara anonim.',
    '',
    ' ⏜✦͜⏜✦͜⏜✦͜⏜',
    '✦︙ `Cara Pakai` ︙✦',
    '𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟',
    `↳ \`\`\`${prefix}suggest <isi saranmu>\`\`\``,
    `↳ *Contoh:* \`\`\`${prefix}suggest Tambahkan fitur mini-game baru di bot.\`\`\``,
    '',
    '— 🃁 — 🃁 — 🃁 — 🃁 — 🃁 — ',
    '✦︙ `Ketentuan` ︙✦',
    '𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟 ',
    '- Minimal 5 karakter, maksimal 1.000 karakter.',
    '- Link dan Tag Mention otomatis dilucuti.',
    '- Dukung Lampiran Gambar / Video (maks 25 MB).',
    '- Identitas pengirim 100% anonim dan terlindungi.',
    '',
    FOOTER,
  ].join('\n')
}

export function renderSuggestBoxUnreachableTemplate(token: string): string {
  return [
    '`!!`   ֺ  ᢗׂׂ͜⚠️ ׂ  *Kotak Saran Tidak Terjangkau.*',
    'Saranmu sudah dicatat ke antrean, tapi bot gagal menjangkau grup kotak saran saat ini.',
    `- *Nomor Tiket:* \`#${token}\``,
  ].join('\n')
}

export function renderReportSuccessTemplate(token: string): string {
  return [
    '`!!`   ֺ  ᢗׂׂ͜✅ ׂ  *Laporan berhasil dibuat dan diteruskan ke pengurus secara rahasia.*',
    'Kirim foto/video tambahan dalam 3 menit jika ingin melampirkan bukti pendukung.',
    `- *Nomor Tiket:* \`#${token}\``,
  ].join('\n')
}

export function renderReportFormTemplate(prefix: string): string {
  return [
    '`» 𝐅𝐎𝐑𝐌𝐔𝐋𝐈𝐑 𝐋𝐀𝐏𝐎𝐑𝐀𝐍 «`',
    '𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟',
    '𐔌՞👮🏻‍♀️ :: Laporkan pelanggaran, pelecehan, atau penipuan secara aman.',
    '',
    ' ⏜✦͜⏜✦͜⏜✦͜⏜',
    '✦︙ `Cara Pakai` ︙✦',
    '𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟',
    `↳ \`\`\`${prefix}report @member <alasan/kronologi>\`\`\``,
    `↳ *Atau kirim/reply foto bukti dengan caption:* \`\`\`${prefix}report <kronologi>\`\`\``,
    '',
    '— 🃁 — 🃁 — 🃁 — 🃁 — 🃁 — ',
    '✦︙ `Ketentuan` ︙✦',
    '𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟𓎟 ',
    '- Minimal 5 karakter, maksimal 1.000 karakter.',
    '- Dukung Lampiran Gambar / Video (maks 25 MB).',
    '- Identitas pelapor dilindungi dengan nomor tiket rahasia.',
    '',
    FOOTER,
  ].join('\n')
}
