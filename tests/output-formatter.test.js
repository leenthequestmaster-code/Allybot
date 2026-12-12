import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import pino from 'pino'
import {
  OUTPUT_FOOTER,
  compareOutputShadow,
  decideOutputText,
  formatAiPassthrough,
  isMigratedOutputCategory,
  normalizeWhatsAppText,
  renderStructuredOutput,
  replyStructured,
  resolveOutputFormatterMode,
  sanitizeModelText,
  sendStructuredText,
} from '../dist/services/output-formatter.js'
import { CommandRegistry } from '../dist/framework/command-registry.js'
import { EventBus } from '../dist/framework/event-bus.js'
import { ServiceRegistry } from '../dist/framework/service-registry.js'
import { WhatsAppConnection } from '../dist/whatsapp.js'
import { createFakeWhatsapp } from './helpers/fake-whatsapp.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ApplicationFramework } from '../dist/framework/application.js'
import { groupPlugin } from '../dist/framework/plugins/group.js'
import { GroupConfigurationService } from '../dist/services/group-configuration-service.js'

function captureLogger() {
  const entries = []
  return {
    entries,
    info(fields, message) { entries.push({ level: 'info', fields, message }) },
    warn(fields, message) { entries.push({ level: 'warn', fields, message }) },
    child() { return this },
  }
}

const groupInfo = {
  kind: 'info',
  title: 'Group Information',
  fields: [
    { label: 'Nama', value: 'Grup Uji' },
    { label: 'Total User', value: 3 },
    { label: 'Admin', value: 2 },
  ],
  body: ['_Deskripsi grup uji_'],
}

test('template info: label : nilai satu pola + footer resmi', () => {
  assert.equal(
    renderStructuredOutput(groupInfo),
    [
      '*Group Information*',
      '• *Nama* : Grup Uji',
      '• *Total User* : 3',
      '• *Admin* : 2',
      '_Deskripsi grup uji_',
      OUTPUT_FOOTER,
    ].join('\n'),
  )
  // Info resmi tanpa emoji judul (spek §4) walau emoji diserahkan.
  assert.match(
    renderStructuredOutput({ ...groupInfo, emoji: '👥' }),
    /^\*Group Information\*/,
  )
  // Info non-resmi boleh tanpa footer.
  assert.doesNotMatch(
    renderStructuredOutput({ ...groupInfo, footer: false }),
    /©/,
  )
})

test('template sukses singkat: satu emoji, tanpa footer', () => {
  const rendered = renderStructuredOutput({
    kind: 'success',
    title: 'AFK Aktif',
    emoji: '😴😴',
    lines: ['• @628120000003 sekarang AFK.'],
    fields: [{ label: 'Alasan', value: 'Istirahat' }],
    note: 'Kirim pesan apa saja kalau sudah kembali aktif ya.',
  })
  assert.equal(
    rendered,
    [
      '😴 *AFK Aktif*',
      '• @628120000003 sekarang AFK.',
      '↳ *Alasan* : Istirahat',
      '↳ Kirim pesan apa saja kalau sudah kembali aktif ya.',
    ].join('\n'),
  )
  assert.doesNotMatch(rendered, /©/)
})

test('template error: satu rezim ⚠️ + langkah berikutnya, tanpa footer', () => {
  const rendered = renderStructuredOutput({
    kind: 'error',
    message: '⛔ Teks saran terlalu panjang (maksimal 1.000 karakter).',
    nextStep: 'Persingkat saranmu lalu kirim lagi.',
  })
  assert.equal(
    rendered,
    '⚠️ Teks saran terlalu panjang (maksimal 1.000 karakter).\n↳ Persingkat saranmu lalu kirim lagi.',
  )
  assert.doesNotMatch(rendered, /©/)
})

test('template usage: prefix kustom dari konfigurasi, bukan hardcode', () => {
  const rendered = renderStructuredOutput({
    kind: 'usage',
    command: 'memberinfo',
    description: 'Lihat role member yang di-mention.',
    prefix: '##',
    args: '@user',
    exampleArgs: '@628120000002',
  })
  assert.equal(
    rendered,
    [
      '*memberinfo*',
      'Lihat role member yang di-mention.',
      '• *Pakai* : ##memberinfo @user',
      '• *Contoh* : ##memberinfo @628120000002',
    ].join('\n'),
  )
  assert.doesNotMatch(rendered, /©|!memberinfo/)
  assert.throws(
    () => renderStructuredOutput({
      kind: 'usage', command: 'x', description: 'y', prefix: '',
    }),
    /prefix dari konfigurasi grup/,
  )
})

test('template daftar/paginasi: footer resmi + petunjuk halaman berprefix kustom', () => {
  const rendered = renderStructuredOutput({
    kind: 'list',
    title: 'Group Members',
    fields: [
      { label: 'Wilayah', value: 'Grup Uji' },
      { label: 'Halaman', value: '1/2 (Total: 26)' },
    ],
    items: ['@628120000001 — Admin', '@628120000002 — Member'],
    nextCommand: 'members',
    nextPage: 2,
    prefix: '##',
  })
  assert.equal(
    rendered,
    [
      '*Group Members*',
      '• *Wilayah* : Grup Uji',
      '• *Halaman* : 1/2 (Total: 26)',
      '1. @628120000001 — Admin',
      '2. @628120000002 — Member',
      'Ketik ##members 2 untuk halaman berikutnya.',
      OUTPUT_FOOTER,
    ].join('\n'),
  )
  assert.match(
    renderStructuredOutput({ kind: 'list', title: 'Group Admins', items: [] }),
    /Belum ada data\./,
  )
})

test('template game: header satu pola + instruksi aksi persis, tanpa footer', () => {
  const rendered = renderStructuredOutput({
    kind: 'game',
    game: 'Blackjack',
    phase: 'Giliran @628120000003',
    fields: [{ label: 'Hasil', value: 'MENANG +200' }],
    instruction: 'Ketik `stand` untuk berhenti atau `hit` untuk ambil kartu.',
  })
  assert.equal(
    rendered,
    [
      '*Blackjack* — Giliran @628120000003',
      '• *Hasil* : MENANG +200',
      '↳ Ketik `stand` untuk berhenti atau `hit` untuk ambil kartu.',
    ].join('\n'),
  )
  assert.doesNotMatch(rendered, /©/)
})

test('aturan WA: ** dikonversi, heading/tabel/link markdown dibuang', () => {
  const raw = [
    '# Judul',
    '**tebal** dan __tebal2__ dan ~~coret~~',
    '[klik](https://example.com/a) dan https://example.com/b',
    '| Nama | Nilai |',
    '| --- | --- |',
    '| A | 1 |',
    '* item satu',
    '- item dua',
    '• *Total User*   : 3',
    '```',
    '**tetap di blok kode**',
    '```',
  ].join('\n')
  const rendered = normalizeWhatsAppText(raw)
  assert.match(rendered, /^\*Judul\*/m)
  assert.match(rendered, /\*tebal\* dan \*tebal2\* dan ~coret~/)
  assert.doesNotMatch(rendered.replace(/```[\s\S]*?```/, ''), /\*\*/)
  assert.match(rendered, /klik \(https:\/\/example\.com\/a\)/)
  assert.doesNotMatch(rendered, /\[klik\]|^\|/m)
  assert.match(rendered, /^Nama — Nilai$/m)
  assert.match(rendered, /^A — 1$/m)
  assert.match(rendered, /^• item satu$/m)
  assert.match(rendered, /^• item dua$/m)
  assert.match(rendered, /^• \*Total User\* : 3$/m)
  assert.match(rendered, /\*\*tetap di blok kode\*\*/)
  // Teks yang sudah patuh tidak berubah (shadow tidak berisik).
  const compliant = '*Judul*\n• *Nama* : Grup Uji\nHalo @628120000003!'
  assert.equal(normalizeWhatsAppText(compliant), compliant)
})

test('sanitizer hasil model: pola internal ter-redact, mention sah aman', () => {
  const raw = 'hubungi 120363000000000000@g.us, cek /opt/Allybot/.env, model gpt-6-luna, halo @628120000003'
  const sanitized = sanitizeModelText(raw)
  assert.doesNotMatch(sanitized.text, /@g\.us|\/opt\/|gpt-6-luna/)
  assert.match(sanitized.text, /@628120000003/)
  assert.ok(sanitized.redactedCount >= 3)

  const passthrough = formatAiPassthrough('**Halo** dari 120363000000000000@g.us')
  assert.equal(passthrough.text, '*Halo* dari [redacted]')

  const ai = renderStructuredOutput({
    kind: 'ai',
    title: 'Analisis Gambar',
    emoji: '🔍🔍',
    text: '**Isi gambar** dari /home/contoh/rahasia.txt',
  })
  assert.match(ai, /^🔍 \*Analisis Gambar\*\n\n\*Isi gambar\* dari \[redacted\]$/)
  assert.doesNotMatch(ai, /©/)
})

test('render terstruktur tidak pernah memuat JID telanjang', () => {
  const rendered = renderStructuredOutput({
    kind: 'info',
    title: 'Informasi Pengguna',
    fields: [
      { label: 'Nomor', value: '+628120000003' },
      { label: 'Grup', value: '120363000000000000@g.us' },
    ],
  })
  assert.doesNotMatch(rendered, /@g\.us/)
  assert.match(rendered, /\+628120000003/)
})

test('kill switch: default shadow, nilai tak dikenal jatuh ke shadow', () => {
  assert.equal(resolveOutputFormatterMode({}), 'shadow')
  assert.equal(resolveOutputFormatterMode({ OUTPUT_FORMATTER: '' }), 'shadow')
  assert.equal(resolveOutputFormatterMode({ OUTPUT_FORMATTER: 'off' }), 'off')
  assert.equal(resolveOutputFormatterMode({ OUTPUT_FORMATTER: ' ON ' }), 'on')
  assert.equal(resolveOutputFormatterMode({ OUTPUT_FORMATTER: 'shadow' }), 'shadow')
  assert.equal(resolveOutputFormatterMode({ OUTPUT_FORMATTER: 'nyala' }), 'shadow')
  assert.equal(isMigratedOutputCategory('group'), true)
  assert.equal(isMigratedOutputCategory('tools'), false)
  assert.equal(isMigratedOutputCategory(undefined), false)
})

test('shadow-compare: legacy terkirim persis, log tanpa isi/JID', () => {
  const logger = captureLogger()
  const legacy = '*Group Information*\n• *Total User*  : 3\nrahasia-isi-pesan 120363000000000000@g.us'
  const decision = decideOutputText({
    legacyText: legacy,
    structured: groupInfo,
    category: 'group',
    command: 'groupinfo',
    mode: 'shadow',
    logger,
  })
  assert.equal(decision.text, legacy)
  assert.equal(decision.applied, false)
  assert.equal(decision.changed, true)
  assert.equal(logger.entries.length, 1)
  const entry = logger.entries[0]
  assert.equal(entry.fields.event, 'output_formatter_shadow_diff')
  assert.equal(entry.fields.category, 'group')
  assert.equal(entry.fields.command, 'groupinfo')
  assert.equal(entry.fields.legacyLength, legacy.length)
  assert.ok(entry.fields.legacyHash)
  assert.ok(entry.fields.renderedHash)
  const serialized = JSON.stringify(logger.entries)
  assert.doesNotMatch(serialized, /rahasia-isi-pesan|@g\.us|Group Information/)

  // Tanpa selisih tidak ada log.
  const quiet = captureLogger()
  const same = decideOutputText({
    legacyText: 'Halo!',
    category: 'tools',
    mode: 'shadow',
    logger: quiet,
  })
  assert.equal(same.changed, false)
  assert.equal(quiet.entries.length, 0)

  const diff = compareOutputShadow('a', 'b', { category: 'group' })
  assert.equal(diff.changed, true)
  assert.notEqual(diff.legacyHash, diff.renderedHash)
})

test('mode on hanya menerapkan kategori termigrasi berstruktur', () => {
  const legacy = '*Group Information*\n• *Total User*  : 3'
  const logger = captureLogger()
  const applied = decideOutputText({
    legacyText: legacy,
    structured: groupInfo,
    category: 'group',
    command: 'groupinfo',
    mode: 'on',
    logger,
  })
  assert.equal(applied.applied, true)
  assert.equal(applied.text, renderStructuredOutput(groupInfo))
  assert.equal(logger.entries[0].fields.event, 'output_formatter_applied')

  // Kategori belum termigrasi: tetap legacy + shadow, walau berstruktur.
  const toolsLogger = captureLogger()
  const tools = decideOutputText({
    legacyText: legacy,
    structured: groupInfo,
    category: 'tools',
    command: 'img2text',
    mode: 'on',
    logger: toolsLogger,
  })
  assert.equal(tools.text, legacy)
  assert.equal(tools.applied, false)
  assert.equal(toolsLogger.entries[0].fields.event, 'output_formatter_shadow_diff')

  // Tanpa struktur tidak ada yang diterapkan di mode on.
  const plain = decideOutputText({
    legacyText: '**tebal**',
    category: 'group',
    mode: 'on',
  })
  assert.equal(plain.text, '**tebal**')
  assert.equal(plain.applied, false)
})

test('mode off tidak merender dan tidak me-log', () => {
  const logger = captureLogger()
  const decision = decideOutputText({
    legacyText: 'legacy',
    // Struktur tidak valid (usage tanpa prefix) tidak boleh meledak di off.
    structured: { kind: 'usage', command: 'x', description: 'y', prefix: '' },
    category: 'group',
    mode: 'off',
    logger,
  })
  assert.equal(decision.text, 'legacy')
  assert.equal(decision.renderedText, undefined)
  assert.equal(logger.entries.length, 0)
})

test('kegagalan render fail-open ke legacy tanpa membocorkan isi', () => {
  const logger = captureLogger()
  const decision = decideOutputText({
    legacyText: 'isi-legacy-rahasia',
    structured: { kind: 'usage', command: 'x', description: 'y', prefix: '' },
    category: 'group',
    command: 'groupinfo',
    mode: 'on',
    logger,
  })
  assert.equal(decision.text, 'isi-legacy-rahasia')
  assert.equal(decision.applied, false)
  assert.equal(logger.entries[0].fields.event, 'output_formatter_render_failed')
  assert.doesNotMatch(JSON.stringify(logger.entries), /isi-legacy-rahasia/)
})

test('replyStructured fallback ke reply legacy pada konteks lama', async () => {
  const sent = []
  await replyStructured(
    { reply: async (text) => sent.push(text) },
    groupInfo,
    'legacy-persis',
  )
  assert.deepEqual(sent, ['legacy-persis'])
})

test('sendStructuredText: shadow kirim legacy, on+group kirim render, flag handled', async () => {
  const sent = []
  const port = {
    async sendText(remoteJid, text, options) { sent.push({ remoteJid, text, options }) },
  }
  const legacy = '*Group Information*\n• *Total User*  : 3'
  await sendStructuredText(port, 'chat', groupInfo, legacy, {
    category: 'group', command: 'groupinfo', mode: 'shadow',
    options: { mentions: ['628120000003@s.whatsapp.net'] },
  })
  assert.equal(sent[0].text, legacy)
  assert.equal(sent[0].options.outputFormatterHandled, true)
  assert.deepEqual(sent[0].options.mentions, ['628120000003@s.whatsapp.net'])

  await sendStructuredText(port, 'chat', groupInfo, legacy, {
    category: 'group', command: 'groupinfo', mode: 'on',
  })
  assert.equal(sent[1].text, renderStructuredOutput(groupInfo))
})

test('choke point context.reply: shadow legacy persis, on group terstruktur, on tools legacy', async () => {
  const logger = pino({ level: 'silent' })
  const config = { commandPrefix: '!', defaultCooldownMs: 0 }
  const legacy = '*Group Information*\n• *Total User*  : 3'
  const previous = process.env.OUTPUT_FORMATTER
  try {
    for (const [mode, category, expected] of [
      ['shadow', 'group', legacy],
      ['on', 'group', renderStructuredOutput(groupInfo)],
      ['on', 'tools', legacy],
      ['off', 'group', legacy],
    ]) {
      process.env.OUTPUT_FORMATTER = mode
      const whatsapp = createFakeWhatsapp()
      const registry = new CommandRegistry(
        config, logger, whatsapp, new ServiceRegistry(logger), new EventBus(logger),
      )
      registry.register({
        name: 'uji-format',
        category,
        scope: 'both',
        handler: async (context) => replyStructured(context, groupInfo, legacy),
      })
      const result = await registry.dispatch({
        id: `m-${mode}-${category}`,
        remoteJid: '628120000099@s.whatsapp.net',
        senderJid: '628120000099@s.whatsapp.net',
        text: '!uji-format',
        timestamp: Date.now(),
        fromMe: false,
      })
      assert.equal(result.status, 'ok')
      assert.equal(whatsapp.sent.length, 1)
      assert.equal(whatsapp.sent[0].text, expected)
    }
  } finally {
    if (previous === undefined) delete process.env.OUTPUT_FORMATTER
    else process.env.OUTPUT_FORMATTER = previous
  }
})

test('choke point sendText langsung: shadow tidak mengubah teks, flag handled melewati shadow', async () => {
  const logger = captureLogger()
  const connection = new WhatsAppConnection({}, {}, logger)
  const sent = []
  connection.socket = {
    signalRepository: { lidMapping: { getPNForLID: async () => null } },
    async sendMessage(remoteJid, content) {
      sent.push({ remoteJid, content })
      return { key: { id: 'k1', remoteJid, fromMe: true } }
    },
  }
  connection.status = 'connected'
  const previous = process.env.OUTPUT_FORMATTER
  try {
    process.env.OUTPUT_FORMATTER = 'shadow'
    await connection.sendText('628120000099@s.whatsapp.net', '**tebal** 120363000000000000@g.us')
    assert.equal(sent[0].content.text, '**tebal** 120363000000000000@g.us')
    assert.equal(logger.entries.length, 1)
    assert.equal(logger.entries[0].fields.source, 'sendText')
    assert.doesNotMatch(JSON.stringify(logger.entries), /tebal|@g\.us/)

    await connection.sendText('628120000099@s.whatsapp.net', '**tebal**', {
      outputFormatterHandled: true,
    })
    assert.equal(sent[1].content.text, '**tebal**')
    assert.equal(logger.entries.length, 1)
  } finally {
    if (previous === undefined) delete process.env.OUTPUT_FORMATTER
    else process.env.OUTPUT_FORMATTER = previous
  }
})

test('jalur img2text/ocr wajib lewat sanitizer model', () => {
  const source = readFileSync(
    new URL('../src/framework/plugins/ai.ts', import.meta.url),
    'utf8',
  )
  const img2text = source.slice(source.indexOf("name: 'img2text'"))
  const ocr = source.slice(source.indexOf("name: 'ocr'"))
  assert.match(img2text.slice(0, 6000), /sanitizeModelResult\(result, commandContext\.logger\)/)
  assert.match(ocr.slice(0, 6000), /sanitizeModelResult\(result, commandContext\.logger\)/)
  assert.match(source, /const sanitized = sanitizeModelText\(text\)/)
  assert.doesNotMatch(source, /Analisis Gambar \(AI Vision\):\*\\n\\n\$\{result\}/)
  assert.doesNotMatch(source, /Hasil Ekstraksi Teks \(OCR\):\*\\n\\n\$\{result\}/)
})

test('handler groupinfo termigrasi: shadow legacy persis, on terstruktur satu pola', async () => {
  const logger = pino({ level: 'silent' })
  const previous = process.env.OUTPUT_FORMATTER
  const directory = mkdtempSync(join(tmpdir(), 'allybot-formatter-group-'))
  try {
    for (const mode of ['shadow', 'on']) {
      process.env.OUTPUT_FORMATTER = mode
      const sent = []
      const listeners = new Set()
      const core = {
        isConnected: true,
        userJid: '628120000000@s.whatsapp.net',
        metadata: {
          jid: '120363000000000000@g.us',
          subject: 'Grup Uji',
          description: 'Deskripsi uji.',
          participants: [
            { jid: '628120000001@s.whatsapp.net', role: 'superadmin' },
            { jid: '628120000002@s.whatsapp.net', role: 'admin' },
            { jid: '628120000003@s.whatsapp.net', role: 'member' },
          ],
        },
        onMessage(listener) { listeners.add(listener); return () => listeners.delete(listener) },
        onGroupParticipantUpdate() { return () => {} },
        onConnectionState() { return () => {} },
        async sendText(remoteJid, text, options) { sent.push({ remoteJid, text, options }) },
        async getGroupMetadata() { return this.metadata },
        async start() {},
        async close() {},
      }
      const app = new ApplicationFramework(
        { commandPrefix: '!', defaultCooldownMs: 0 }, logger, core,
      )
      app.registerService(new GroupConfigurationService(join(directory, `${mode}.sqlite`), logger))
      app.registerPlugin(groupPlugin)
      await app.start()
      await Promise.all([...listeners].map((listener) => listener({
        id: `groupinfo-${mode}`,
        remoteJid: core.metadata.jid,
        senderJid: '628120000003@s.whatsapp.net',
        text: '!groupinfo',
        timestamp: Date.now(),
        fromMe: false,
      })))
      await app.stop()
      assert.equal(sent.length, 1)
      if (mode === 'shadow') {
        // Legacy persis, termasuk padding kolon lama.
        assert.match(sent[0].text, /• \*Total User\* {2}: 3/)
        assert.match(sent[0].text, /_\(Deskripsi uji\.\)_/)
      } else {
        assert.equal(
          sent[0].text,
          [
            '*Group Information*',
            '• *Nama* : Grup Uji',
            '• *Total User* : 3',
            '• *Admin* : 2',
            '• *Status Bot* : Tidak terdeteksi',
            '• *Mode Grup* : NORMAL',
            '_Deskripsi uji._',
            OUTPUT_FOOTER,
          ].join('\n'),
        )
      }
    }
  } finally {
    if (previous === undefined) delete process.env.OUTPUT_FORMATTER
    else process.env.OUTPUT_FORMATTER = previous
    rmSync(directory, { recursive: true, force: true })
  }
})
