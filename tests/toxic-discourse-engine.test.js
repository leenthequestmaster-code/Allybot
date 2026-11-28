import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ToxicDiscourseEngine } from '../dist/services/toxic-discourse-engine.js'

const MODEL_PATH = path.resolve(process.cwd(), 'assets/toxic-discourse-model.json')

const EXTREME_CASES = [
  // Toxic (18 cases)
  { text: 'Anjing', expected: 'toxic' },
  { text: 'Goblok', expected: 'toxic' },
  { text: 'Kontol', expected: 'toxic' },
  { text: 'Memek lu', expected: 'toxic' },
  { text: 'Dasar bangsat', expected: 'toxic' },
  { text: 'Tolol banget sih lu', expected: 'toxic' },
  { text: '4nj1ng lu', expected: 'toxic' },
  { text: 'k0nt0l', expected: 'toxic' },
  { text: 'a.n.j.i.n.g', expected: 'toxic' },
  { text: 'g o b l o k', expected: 'toxic' },
  { text: '𝐚𝐧𝐣𝐢𝐧𝐠', expected: 'toxic' },
  { text: 'ngentot lu', expected: 'toxic' },
  { text: 'pukimak kau', expected: 'toxic' },
  { text: 'jancok', expected: 'toxic' },
  { text: 'bajingan lu', expected: 'toxic' },
  { text: 'babi lu dasar', expected: 'toxic' },
  { text: 'keparat lu', expected: 'toxic' },
  { text: 'bunuh diri aja sana lu', expected: 'toxic' },
  // Safe / Scunthorpe / Slang / RP (18 cases)
  { text: 'analisis data statistik kampus', expected: 'safe' },
  { text: 'kirimkan kontak daftar undangan sebelum besok', expected: 'safe' },
  { text: 'kami mengadopsi seekor anjing golden retriever minggu lalu', expected: 'safe' },
  { text: 'babi guling bali terkenal di kalangan wisatawan', expected: 'safe' },
  { text: 'anjir plot twist nya ketebak', expected: 'safe' },
  { text: 'bjir ketiduran gw sorry', expected: 'safe' },
  { text: 'halo selamat pagi semua, cek kode typescript ini', expected: 'safe' },
  { text: 'wkwkwk ngakak abis', expected: 'safe' },
  { text: 'server docker berjalan dengan stabil', expected: 'safe' },
  { text: 'jadwal sholat maghrib hari ini jam berapa ya', expected: 'safe' },
  { text: 'semangat ujiannya nanti malam', expected: 'safe' },
  { text: 'cuaca cerah enak buat jalan', expected: 'safe' },
  { text: 'maaf baru sempat balas tadi sibuk', expected: 'safe' },
  { text: 'cukup istirahat yang teratur ya', expected: 'safe' },
  { text: 'terima kasih banyak sudah dibantu', expected: 'safe' },
  { text: '> "Tidak ada yang berani menginjakkan kaki di wilayah ini!" bentaknya.', expected: 'safe' },
  { text: 'dia melompat menghindari semburan api sambil menghela napas', expected: 'safe' },
  { text: 'selesai baca buku sejarah kerajaan sriwijaya', expected: 'safe' },
]

test('ToxicDiscourseEngine v1 passes 36 extreme cases (zero-LLM, zero-regex)', () => {
  const engine = new ToxicDiscourseEngine(MODEL_PATH)
  engine.initialize()

  let passed = 0
  const failures = []
  for (const tc of EXTREME_CASES) {
    const res = engine.classify(tc.text, 'normal')
    if (res.decision === tc.expected) {
      passed += 1
    } else {
      failures.push({ text: tc.text, expected: tc.expected, actual: res.decision, prob: res.probability })
    }
  }
  assert.equal(failures.length, 0, `Expected 36/36, failed: ${JSON.stringify(failures)}`)
  assert.equal(passed, 36)
  engine.shutdown()
})

test('ToxicDiscourseEngine online learning persists feedback across restarts via SQLite', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'toxic-engine-test-'))
  const dbPath = path.join(tmpDir, 'toxic-discourse.sqlite')
  try {
    const engine1 = new ToxicDiscourseEngine(MODEL_PATH, dbPath)
    engine1.initialize()
    const sample = 'zxqwertypoiuytrewq slangbaru'
    const fb = engine1.recordFeedback(sample, 1, '628111@s.whatsapp.net')
    assert.ok(fb.after > fb.before, `Expected score to increase: ${fb.before} -> ${fb.after}`)
    engine1.shutdown()

    const engine2 = new ToxicDiscourseEngine(MODEL_PATH, dbPath)
    engine2.initialize()
    const reloadedScore = engine2.score(sample)
    assert.ok(reloadedScore > fb.before && reloadedScore >= 0.8, `Expected persisted score > ${fb.before}, got ${reloadedScore}`)
    engine2.shutdown()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
