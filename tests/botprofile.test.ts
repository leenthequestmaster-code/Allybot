import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'vitest';
import type { CommandContext } from '../src/framework/contracts.js';
import {
  profileText,
  resolveBotProfilePosterPath,
} from '../src/framework/plugins/technical.js';
import {
  BOTPROFILE_IMAGE_COUNT,
  CHLONA_PROFILE_DESCRIPTIONS,
  ShuffleBag,
  listBotProfileImages,
  nextBotProfileDescription,
  nextBotProfileImage,
} from '../src/services/chlona-botprofile-service.js';

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

function fakeContext(): CommandContext {
  return {
    prefix: '!',
    config: { botOwnerJid: '628000000000@s.whatsapp.net' },
  } as unknown as CommandContext;
}

test('profile text introduces Chlona in her voice', () => {
  const text = profileText(fakeContext(), 'Deskripsi uji.');
  assert.ok(text.includes('Deskripsi uji.'));
  assert.ok(text.includes('Nama  : Chlona (Allybot)'));
  assert.ok(text.includes('Versi : v1.0'));
  assert.ok(!text.includes('Creator'), 'no Creator line in profile UI');
  assert.ok(!text.includes('• Pilar'), 'no Pilar line in profile UI');
  assert.ok(!text.includes('Prefix'), 'no kitchen bumbu in profile UI');
  assert.ok(!text.includes('Node.js'), 'no runtime bumbu in profile UI');
  assert.ok(!text.includes('Runtime'));
});

test('profile text stays public-safe', () => {
  const text = profileText(fakeContext());
  assert.ok(!text.includes('628'), 'must not leak the owner phone number');
  assert.ok(!text.includes('@s.whatsapp.net'), 'must not leak JIDs');
  assert.ok(!text.includes('/opt/'), 'must not leak server paths');
  assert.ok(!text.toLowerCase().includes('system prompt'));
});

test('botprofile poster asset resolves to a real JPEG', () => {
  const posterPath = resolveBotProfilePosterPath();
  assert.ok(posterPath, 'poster asset should resolve');
  assert.ok(posterPath.endsWith('chlona/botprofile-poster.jpg'));
  assert.ok(fs.existsSync(posterPath), 'poster file should exist');
  const header = fs.readFileSync(posterPath).subarray(0, 3);
  assert.ok(header.equals(JPEG_MAGIC), 'poster should be a JPEG');
});

test('botprofile rotating images: 32 square JPEGs, shuffle-bag no repeat', () => {
  const images = listBotProfileImages();
  assert.equal(images.length, BOTPROFILE_IMAGE_COUNT);
  for (const imagePath of images) {
    const header = fs.readFileSync(imagePath).subarray(0, 3);
    assert.ok(header.equals(JPEG_MAGIC), imagePath);
  }
  const bag = new ShuffleBag(images, () => 0.42);
  const drawn = Array.from({ length: images.length }, () => bag.next());
  assert.equal(new Set(drawn).size, images.length);
  const buf = nextBotProfileImage();
  assert.ok(buf && buf.subarray(0, 3).equals(JPEG_MAGIC));
});

test('botprofile descriptions: many variations, public-safe, rotating', () => {
  assert.ok(CHLONA_PROFILE_DESCRIPTIONS.length >= 40);
  const usageTips = CHLONA_PROFILE_DESCRIPTIONS.filter((d) => d.includes('`!') || d.includes('panggil saja namaku'));
  assert.ok(usageTips.length >= 20, 'sebagian deskripsi harus tips penggunaan bot');
  assert.ok(usageTips.length <= CHLONA_PROFILE_DESCRIPTIONS.length / 2, 'tips penggunaan tidak mendominasi biodata/fakta');
  assert.equal(new Set(CHLONA_PROFILE_DESCRIPTIONS).size, CHLONA_PROFILE_DESCRIPTIONS.length);
  for (const d of CHLONA_PROFILE_DESCRIPTIONS) {
    assert.ok(!/prefix|node\.js|router|system prompt|@s\.whatsapp/i.test(d), d);
  }
  const seen = new Set(Array.from({ length: 10 }, () => nextBotProfileDescription()));
  assert.equal(seen.size, 10);
});
