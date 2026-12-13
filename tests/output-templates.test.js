import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  renderAfkEnabledTemplate,
  renderGroupInfoTemplate,
  renderGroupRulesTemplate,
  renderMemberCountTemplate,
  renderMemberInfoTemplate,
  renderParticipantListTemplate,
  renderReportFormTemplate,
  renderReportSuccessTemplate,
  renderSuggestBoxUnreachableTemplate,
  renderSuggestFormTemplate,
  renderSuggestSuccessTemplate,
  renderUserPermissionTemplate,
  renderUserRoleTemplate,
} from '../dist/services/output-templates.js'
import { decideOutputText } from '../dist/services/output-formatter.js'

const FOOTER = '*© Allyssea Roleplay Community*'

test('template !afk persis', () => {
  assert.equal(
    renderAfkEnabledTemplate('@628123', 'Tidak ada alasan.'),
    [
      '⏜︵͡    `[ 𝗔𝗙𝗞 𝗔𝗸𝘁𝗶𝗳! ]` ͡︵⏜',
      '───────────────────────',
      '- *`!!` @628123 sekarang AFK.* 😴',
      '*——————————*',
      '𝆺𝅥𝆹𝅥 *Alasan:* Tidak ada alasan.',
      '',
      '> `::`  ֺ  ᢗׂׂ͜🌷 ׂKirim pesan apa saja kalau sudah aktif kembali, ya! ✨',
      '───────────────────────',
      FOOTER,
    ].join('\n'),
  )
})

test('template !groupinfo persis, deskripsi tanpa kurung janggal', () => {
  const text = renderGroupInfoTemplate({
    subject: 'Forsaken Land',
    totalUser: 120,
    adminCount: 5,
    botRole: 'Admin',
    description: 'Grup OOC',
  })
  assert.equal(
    text,
    [
      '⃞⃟⃝⃝    *--* `𝗚𝗿𝗼𝘂𝗽 𝗜𝗻𝗳𝗼𝗿𝗺𝗮𝘁𝗶𝗼𝗻`',
      '┏─ ▢ Forsaken Land',
      '*-----------------------------*',
      '┗▷ *Total User:* 120',
      '▷ *Admin:* 5',
      '▷ *Status Bot:* Admin',
      '▷ *Mode Grup:* NORMAL',
      '',
      '﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌',
      'Grup OOC',
      '﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌﹌',
      FOOTER,
    ].join('\n'),
  )
  assert.match(
    renderGroupInfoTemplate({ subject: 'X', totalUser: 1, adminCount: 0, botRole: 'Tidak terdeteksi' }),
    /\nTidak ada deskripsi grup\n/,
  )
})

test('template !membercount persis', () => {
  assert.equal(
    renderMemberCountTemplate('Forsaken Land', 120, 5),
    [
      '🌟 *-| `𝗠𝗲𝗺𝗯𝗲𝗿 𝗖𝗼𝘂𝗻𝘁` |-*',
      '𓎟𓎟 ᷼⏜‌︵ 𓐅┈┈─꯭─꯭᷒ᰰ─꯭──',
      '𓏵 *Nama* :: Forsaken Land',
      '𓏵 *Total User* :: 120',
      '𓏵 *Admin* :: 5',
      '',
      FOOTER,
    ].join('\n'),
  )
})

test('template !admins persis + pagination prefix dinamis', () => {
  assert.equal(
    renderParticipantListTemplate({
      kind: 'admins',
      subject: 'Forsaken Land',
      page: 1,
      totalPages: 2,
      total: 30,
      entries: [{ userLabel: '@628123', roleLabel: 'Creator' }],
      startIndex: 1,
      prefix: '#',
    }),
    [
      '┈𝄄─ *:🌻:* `𝗚𝗿𝗼𝘂𝗽 𝗔𝗱𝗺𝗶𝗻𝘀`',
      '━─┈──┈─━| 𑁍 |━─┈──┈─━',
      '➥ `!!` *Wilayah* :: Forsaken Land',
      '————————————————',
      '✦⟡──|| `𝐇𝐚𝐥𝐚𝐦𝐚𝐧` : 1/2 (Total: 30)',
      '1. *@628123 — Creator*',
      'Ketik #admins 2 untuk halaman berikutnya.',
      '---',
      FOOTER,
    ].join('\n'),
  )
})

test('template !members pagination diluruskan ke members, bukan admins', () => {
  const text = renderParticipantListTemplate({
    kind: 'members',
    subject: 'Forsaken Land',
    page: 1,
    totalPages: 3,
    total: 60,
    entries: [{ userLabel: '@628123', roleLabel: 'Member' }],
    startIndex: 1,
    prefix: '!',
  })
  assert.match(text, /🍀.*𝗚𝗿𝗼𝘂𝗽 𝗠𝗲𝗺𝗯𝗲𝗿𝘀/)
  assert.match(text, /Ketik !members 2 untuk halaman berikutnya\./)
  assert.doesNotMatch(text, /!admins/)
})

test('template !rules ada dan belum ada', () => {
  assert.equal(
    renderGroupRulesTemplate('Forsaken Land', 'Saling menghormati.', '!'),
    [
      '᮫ ⟣ֹ ─ִ ִ ⚜️ `𝗚𝗿𝗼𝘂𝗽 𝗥𝘂𝗹𝗲𝘀`',
      '▬▭▬▭▬▭▬▭▬▭',
      '❈| *Name:* Forsaken Land',
      '𝅄⎯꯭⎯ ⎯꯭⎯ ⎯꯭⎯ ⎯꯭⎯ ⎯꯭⎯ 𝅄',
      'Saling menghormati.',
      '',
      '▭▬▬▭▭▬▬▭▭▬▬▭',
      FOOTER,
    ].join('\n'),
  )
  const empty = renderGroupRulesTemplate('Forsaken Land', undefined, '#')
  assert.match(empty, /\*--\* Aturan grup belum dikonfigurasi\.\n\n_Ketik #setrules <aturan> untuk mengaturnya\._/)
})

test('template !memberinfo, permission, user role, suggest persis', () => {
  assert.equal(
    renderMemberInfoTemplate('@628123', 'Admin'),
    [
      '🪬░ `𝗠𝗲𝗺𝗯𝗲𝗿 𝗜𝗻𝗳𝗼`',
      '𓎟͞𓎟͞𓎟𓎟͞𓎟͞𓎟͞𓎟͞𓎟͞𓎟',
      'ꗥ *User* :: @628123',
      'ꗥ *Role* :: Admin',
      '⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤',
      FOOTER,
    ].join('\n'),
  )
  assert.equal(
    renderUserPermissionTemplate('Member', ['Melihat metadata grup']),
    [
      '✦ `𝗨𝘀𝗲𝗿 𝗣𝗲𝗿𝗺𝗶𝘀𝘀𝗶𝗼𝗻` ✦',
      '-✧-✧-✧-✧-✧-✧-✧-✧-✧-✧-',
      '✾ *Role* :: Member',
      '——————————',
      '- *— + Melihat metadata grup*',
      '*━━━━━━━━━━━━━━━━*',
      FOOTER,
    ].join('\n'),
  )
  assert.equal(
    renderUserRoleTemplate('@628123', 'Allystarian'),
    [
      '*🏵️ ... || `𝗨𝘀𝗲𝗿 𝗥𝗼𝗹𝗲`*',
      '─── ---✧✦✧--- ───',
      '✦ *User:* @628123',
      '✦ *Role:* Allystarian',
      '',
      FOOTER,
    ].join('\n'),
  )
  assert.equal(
    renderSuggestSuccessTemplate('ABC123'),
    [
      '◖✅◗ *Saranmu Berhasil Dikirim!*',
      '⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤',
      '𑁍 *Nomor Tiket*: `#ABC123`',
      '👩🏻‍⚖️░ Saranmu telah diteruskan ke pengurus secara anonim. Terima kasih atas masukannya!',
      '> 𑁍𑁍𑁍 :: *(Kirim foto/video tambahan dalam 3 menit jika ingin melampirkan bukti)*',
      '⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤⏤',
      FOOTER,
    ].join('\n'),
  )
})

test('formatter mode on tidak mengubah ornamen template (tanpa struktur)', () => {
  const text = renderAfkEnabledTemplate('@628123', 'istirahat')
  for (const mode of ['off', 'shadow', 'on']) {
    const decision = decideOutputText({ legacyText: text, category: 'group', command: 'afk', mode })
    assert.equal(decision.text, text)
    assert.equal(decision.applied, false)
  }
})

test('template formulir !suggest persis, prefix dinamis', () => {
  const text = renderSuggestFormTemplate('#')
  assert.match(text, /^`» 𝐅𝐎𝐑𝐌𝐔𝐋𝐈𝐑 𝐊𝐎𝐓𝐀𝐊 𝐒𝐀𝐑𝐀𝐍 «`/)
  assert.match(text, /```#suggest <isi saranmu>```/)
  assert.match(text, /\*Contoh:\* ```#suggest Tambahkan fitur mini-game baru di bot\.```/)
  assert.match(text, /- Minimal 5 karakter, maksimal 1\.000 karakter\./)
  assert.match(text, /- Link dan Tag Mention otomatis dilucuti\./)
  assert.match(text, /- Dukung Lampiran Gambar \/ Video \(maks 25 MB\)\./)
  assert.match(text, /- Identitas pengirim 100% anonim dan terlindungi\./)
  assert.ok(text.endsWith(FOOTER))
})

test('template !suggest kotak tidak terjangkau persis', () => {
  assert.equal(
    renderSuggestBoxUnreachableTemplate('ABC123'),
    [
      '`!!`   ֺ  ᢗׂׂ͜⚠️ ׂ  *Kotak Saran Tidak Terjangkau.*',
      'Saranmu sudah dicatat ke antrean, tapi bot gagal menjangkau grup kotak saran saat ini.',
      '- *Nomor Tiket:* `#ABC123`',
    ].join('\n'),
  )
})

test('template !report sukses persis', () => {
  assert.equal(
    renderReportSuccessTemplate('XYZ789'),
    [
      '`!!`   ֺ  ᢗׂׂ͜✅ ׂ  *Laporan berhasil dibuat dan diteruskan ke pengurus secara rahasia.*',
      'Kirim foto/video tambahan dalam 3 menit jika ingin melampirkan bukti pendukung.',
      '- *Nomor Tiket:* `#XYZ789`',
    ].join('\n'),
  )
})

test('template formulir !report persis, prefix dinamis diluruskan', () => {
  const text = renderReportFormTemplate('#')
  assert.match(text, /^`» 𝐅𝐎𝐑𝐌𝐔𝐋𝐈𝐑 𝐋𝐀𝐏𝐎𝐑𝐀𝐍 «`/)
  assert.match(text, /```#report @member <alasan\/kronologi>```/)
  assert.match(text, /caption:\* ```#report <kronologi>```/)
  assert.doesNotMatch(text, /\[Prefix\]/)
  assert.match(text, /- Identitas pelapor dilindungi dengan nomor tiket rahasia\./)
  assert.ok(text.endsWith(FOOTER))
})

test('formatter mode on tidak mengubah 4 template katalog batch 2', () => {
  const texts = [
    renderSuggestFormTemplate('!'),
    renderSuggestBoxUnreachableTemplate('ABC123'),
    renderReportSuccessTemplate('ABC123'),
    renderReportFormTemplate('!'),
  ]
  for (const text of texts) {
    const decision = decideOutputText({ legacyText: text, category: 'group', command: 'suggest', mode: 'on' })
    assert.equal(decision.text, text)
    assert.equal(decision.applied, false)
  }
})
