import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { readFileSync } from 'node:fs'
import { VisualCardService } from '../dist/services/visual-card-service.js'

// Geometri terukur template 1920x1080 (sama di welcome & leave):
// pusat lingkaran foto (959, 380), diameter foto 269px (radius 7,0% lebar),
// ring putih dalam di radius 7,15% lebar (~137px dari pusat).
const CENTER = { x: 959, y: 380 }

const solidAvatar = () => sharp({ create: {
  width: 400, height: 400, channels: 4, background: '#ff0000',
} }).png().toBuffer()

async function pixels(buffer) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return {
    info,
    at: (x, y) => Array.from(data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)),
  }
}

function assertRed([r, g, b], label) {
  assert.ok(r > 200 && g < 80 && b < 80, `${label} must be avatar red, got ${r},${g},${b}`)
}

for (const type of ['welcome', 'leave']) {
  test(`${type} banner is 1920x1080 JPEG with the photo circle-cropped at the measured centre`, async () => {
    const jpg = await VisualCardService.renderWelcomeCard({ type, avatarBuffer: await solidAvatar() })
    const meta = await sharp(jpg).metadata()
    assert.equal(meta.width, 1920)
    assert.equal(meta.height, 1080)
    assert.equal(meta.format, 'jpeg')

    const { at } = await pixels(jpg)
    assertRed(at(CENTER.x, CENTER.y), 'centre')
    // Dekat tepi dalam lingkaran foto (radius ~120px) masih foto.
    assertRed(at(CENTER.x + 120, CENTER.y), 'inside photo edge')
    assertRed(at(CENTER.x, CENTER.y - 120), 'inside photo top')
    // Ring putih template di radius ~137px tetap terlihat, tidak tertutup foto.
    const ring = at(CENTER.x + 137, CENTER.y)
    assert.ok(ring[0] > 180 && ring[1] > 180 && ring[2] > 180, `ring must stay bright, got ${ring}`)
    // Di luar lingkaran (radius 160px) bukan foto.
    const outside = at(CENTER.x + 160, CENTER.y)
    assert.ok(!(outside[0] > 200 && outside[1] < 80), `outside circle must not be avatar red, got ${outside}`)
  })

  test(`${type} banner without a photo shows the empty template circle, no placeholder`, async () => {
    const jpg = await VisualCardService.renderWelcomeCard({ type })
    const template = readFileSync(`assets/${type}-template.jpg`)
    assert.ok(jpg.equals(template), 'no-photo render must be the template as-is')
    const meta = await sharp(jpg).metadata()
    assert.equal(meta.width, 1920)
    assert.equal(meta.height, 1080)
  })

  test(`${type} banner with an unloadable photo falls back to the empty template`, async () => {
    const jpg = await VisualCardService.renderWelcomeCard({
      type, avatarBuffer: Buffer.from('bukan gambar sama sekali'),
    })
    const template = readFileSync(`assets/${type}-template.jpg`)
    assert.ok(jpg.equals(template), 'invalid-photo render must be the template as-is')
  })
}
