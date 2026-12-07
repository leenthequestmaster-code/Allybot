/**
 * Mock-based tests for the speech director (speech-director.ts).
 *
 * No live token, no live network, no real AI call: the `generate`
 * callback is a mock in every test. Covers (spesifikasi PR director):
 * - Director menghasilkan naskah bertag dengan arti dipertahankan, 2–4 tag,
 *   total ≤500 karakter termasuk tag.
 * - Fallback ke teks polos saat director gagal / timeout.
 * - Scoped tag tak tertutup dibuang (kata dipertahankan).
 * - Konteks grup TIDAK mendapat tag intensitas yandere; konteks DM boleh.
 * - Kill-switch env SPEECH_DIRECTOR_ENABLED + opsi `enabled`.
 * - Penjaga arti: output yang tidak berhubungan ditolak ke teks polos.
 */
import assert from 'node:assert/strict'
import { afterEach, describe, test, vi } from 'vitest'
import {
  SPEECH_DIRECTOR_MAX_CHARS,
  buildDirectorSystemPrompt,
  countSpeechTags,
  directSpeechScript,
  fixScopedTags,
  isSpeechDirectorEnabled,
  sanitizeDirectedScript,
  stripSpeechTags,
  truncateDirectedScript,
  type SpeechDirectorGenerate,
} from '../src/services/speech-director.js'

afterEach(() => {
  vi.unstubAllEnvs()
})

const PLAIN = 'Halo, apa kabar? Senang banget bisa ngobrol sama kamu hari ini.'

function mockGenerate(returnValue: string): { generate: SpeechDirectorGenerate; calls: { message: string; systemPrompt?: string }[] } {
  const calls: { message: string; systemPrompt?: string }[] = []
  const generate: SpeechDirectorGenerate = async (message, callOptions) => {
    calls.push({ message, systemPrompt: callOptions?.systemPrompt })
    return returnValue
  }
  return { generate, calls }
}

describe('directSpeechScript', () => {
  test('1. director menghasilkan naskah bertag, arti dipertahankan, 2–4 tag, ≤500 karakter', async () => {
    const directed =
      '[giggling] Halo, apa kabar? Senang banget bisa ngobrol sama kamu hari ini. [soft] Sini, duduk dulu ya.'
    const { generate, calls } = mockGenerate(directed)
    const out = await directSpeechScript(PLAIN, { isDM: false, generate })
    assert.equal(calls.length, 1)
    assert.ok(calls[0].systemPrompt?.includes('Chlona'), 'system prompt director menyebut Chlona')
    assert.ok(calls[0].systemPrompt?.includes('500'), 'system prompt menyebut batas 500 karakter')
    assert.ok(calls[0].message.includes(PLAIN), 'teks asli dikirim ke director')
    const counts = countSpeechTags(out)
    assert.ok(counts.total >= 2 && counts.total <= 4, `jumlah tag harus 2–4, dapat ${counts.total}`)
    assert.ok(out.length <= SPEECH_DIRECTOR_MAX_CHARS, `naskah harus ≤500 karakter, dapat ${out.length}`)
    const stripped = stripSpeechTags(out)
    assert.ok(stripped.includes('Halo'), 'kata asli dipertahankan')
    assert.ok(stripped.includes('Senang banget'), 'kata asli dipertahankan')
  })

  test('2. fallback ke teks polos saat director gagal (throw)', async () => {
    const generate: SpeechDirectorGenerate = async () => {
      throw new Error('provider down')
    }
    const out = await directSpeechScript(PLAIN, { isDM: false, generate })
    assert.equal(out, PLAIN)
  })

  test('3. fallback ke teks polos saat director timeout', async () => {
    const generate: SpeechDirectorGenerate = () => new Promise<string>(() => {})
    const out = await directSpeechScript(PLAIN, { isDM: false, generate, timeoutMs: 10 })
    assert.equal(out, PLAIN)
  })

  test('4. scoped tag tak tertutup dibuang, kata dipertahankan', async () => {
    const { generate } = mockGenerate('<soft>Halo, apa kabar hari ini? Senang bisa ngobrol sama kamu.')
    const out = await directSpeechScript(PLAIN, { isDM: false, generate })
    assert.equal(out.includes('<soft>'), false, 'opener tak tertutup harus dibuang')
    assert.equal(out.includes('</soft>'), false)
    assert.ok(stripSpeechTags(out).includes('Halo'), 'kata dipertahankan')
  })

  test('5. konteks grup TIDAK mendapat tag intensitas yandere; konteks DM boleh', async () => {
    // Naskah mock mempertahankan kata-kata teks asli (penjaga arti) agar
    // yang diuji murni filter intensitas, bukan penolakan arti.
    const directed =
      '[warm, softly possessive] Halo, apa kabar? Senang banget bisa ngobrol sama kamu hari ini. [soft] Tetap di sini ya.'
    const group = await directSpeechScript(PLAIN, {
      isDM: false,
      generate: mockGenerate(directed).generate,
    })
    assert.equal(group.includes('possessive'), false, 'grup tidak boleh ada tag possessive')
    const dm = await directSpeechScript(PLAIN, {
      isDM: true,
      generate: mockGenerate(directed).generate,
    })
    assert.equal(dm.includes('possessive'), true, 'DM boleh ada tag possessive')
    // Prompt-nya juga berbeda: grup melarang, DM mengizinkan.
    assert.ok(buildDirectorSystemPrompt(false).includes('never possessive'))
    assert.ok(buildDirectorSystemPrompt(true).includes('private DM'))
  })

  test('6. jumlah tag dibatasi maksimal 4', async () => {
    const directed =
      '[happy] Halo! [excited] Apa kabar? [giggling] Senang banget [soft] bisa ngobrol [playful] sama kamu [pause] hari ini.'
    const out = await directSpeechScript(PLAIN, { isDM: false, generate: mockGenerate(directed).generate })
    assert.ok(countSpeechTags(out).total <= 4, `tag harus ≤4, dapat ${countSpeechTags(out).total}`)
    assert.ok(stripSpeechTags(out).includes('Halo'), 'kata dipertahankan setelah pemotongan tag')
  })

  test('7. output di atas 500 karakter dipotong di batas kalimat', async () => {
    const first = 'Halo, ini kalimat pertama yang selesai. '
    const filler = 'dan ini kelanjutan tanpa titik '.repeat(30)
    const directed = `[happy] ${first}${filler}`
    assert.ok(directed.length > 500)
    const out = await directSpeechScript(first + filler, { isDM: false, generate: mockGenerate(directed).generate })
    assert.ok(out.length <= SPEECH_DIRECTOR_MAX_CHARS)
    assert.ok(out.endsWith('.'), 'potongan harus berakhir di batas kalimat')
  })

  test('8. director mati (enabled false) mengembalikan teks polos tanpa memanggil AI', async () => {
    const generate = vi.fn(async () => '[happy] halo')
    const out = await directSpeechScript(PLAIN, { isDM: false, generate, enabled: false })
    assert.equal(generate.mock.calls.length, 0)
    assert.equal(out, PLAIN)
  })

  test('9. kill-switch env SPEECH_DIRECTOR_ENABLED=false mematikan director', async () => {
    vi.stubEnv('SPEECH_DIRECTOR_ENABLED', 'false')
    assert.equal(isSpeechDirectorEnabled(), false)
    const generate = vi.fn(async () => '[happy] halo')
    const out = await directSpeechScript(PLAIN, { isDM: false, generate })
    assert.equal(generate.mock.calls.length, 0)
    assert.equal(out, PLAIN)
    vi.stubEnv('SPEECH_DIRECTOR_ENABLED', 'true')
    assert.equal(isSpeechDirectorEnabled(), true)
  })

  test('10. output yang tidak berhubungan (penjaga arti) ditolak ke teks polos', async () => {
    const { generate } = mockGenerate('[happy] Cuaca hari ini sangat cerah dan burung bernyanyi di taman.')
    const out = await directSpeechScript(PLAIN, { isDM: false, generate })
    assert.equal(out, PLAIN)
  })

  test('11. output kosong dari director fallback ke teks polos', async () => {
    const { generate } = mockGenerate('   ')
    const out = await directSpeechScript(PLAIN, { isDM: false, generate })
    assert.equal(out, PLAIN)
  })
})

describe('pure helpers', () => {
  test('12. stripSpeechTags menghapus bracket dan scoped tag', () => {
    assert.equal(
      stripSpeechTags('[giggling] Halo <soft>dunia</soft> [pause] apa kabar?'),
      'Halo dunia apa kabar?',
    )
  })

  test('13. truncateDirectedScript tidak memotong di dalam tag', () => {
    const text = 'Halo, ini kalimat pertama. [soft] ' + 'lanjutannya '.repeat(60)
    assert.ok(text.length > 500)
    const out = truncateDirectedScript(text)
    assert.equal(out, 'Halo, ini kalimat pertama.')
    assert.equal(out.includes('['), false)
  })

  test('14. fixScopedTags membuang opener/closer yang tidak berpasangan', () => {
    assert.equal(
      fixScopedTags('<soft>halo <slow>dunia</soft> apa</slow> kabar'),
      'halo <slow>dunia apa</slow> kabar',
    )
    assert.equal(fixScopedTags('<soft>halo dunia'), 'halo dunia')
    assert.equal(fixScopedTags('halo dunia</soft>'), 'halo dunia')
  })

  test('15. sanitizeDirectedScript menolak naskah yang mengubah arti', () => {
    const out = sanitizeDirectedScript(
      '[happy] Langit biru dan laut tenang sekali hari ini.',
      PLAIN,
      false,
    )
    assert.equal(out, PLAIN)
  })

  test('16. sanitizeDirectedScript melepas pagar kode dan kutipan pembungkus', () => {
    const out = sanitizeDirectedScript(
      '```\n[giggling] Halo, apa kabar? Senang banget bisa ngobrol sama kamu hari ini.\n```',
      PLAIN,
      false,
    )
    assert.ok(out.includes('[giggling]'))
    assert.equal(out.includes('```'), false)
  })
})
