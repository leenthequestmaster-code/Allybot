import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'vitest';
import type { CommandContext } from '../src/framework/contracts.js';
import {
  profileText,
  resolveBotProfilePosterPath,
} from '../src/framework/plugins/technical.js';

const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

function fakeContext(): CommandContext {
  return {
    prefix: '!',
    config: { botOwnerJid: '628000000000@s.whatsapp.net' },
  } as unknown as CommandContext;
}

test('profile text introduces Chlona in her voice', () => {
  const text = profileText(fakeContext());
  assert.ok(text.includes('Chlona'));
  assert.ok(text.toLowerCase().includes('teman cerita allyssea'));
  assert.ok(text.includes('Hadir, mendengar, menemani'));
  assert.ok(text.toLowerCase().includes('percaya'));
  assert.ok(text.toLowerCase().includes('personal'));
  assert.ok(text.includes('tidak menghakimi'));
  assert.ok(text.includes('Creator : Cyrus'));
  assert.ok(text.includes('Prefix  : !'));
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
