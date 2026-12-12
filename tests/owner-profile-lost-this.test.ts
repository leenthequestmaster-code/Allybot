/**
 * Regression test: !owner (owner profile) lost-`this` bug.
 *
 * The handler used to detach `getProfilePictureUrl` / `sendImage` from the
 * WhatsApp adapter instance (`const fn = whatsapp.method; fn(...)`). Both
 * are class methods on WhatsAppConnection that read `this.socket` /
 * `this.requireSocket()`, so the detached call threw a TypeError, the
 * handler's catch swallowed it, and the photo path NEVER ran — users
 * always got the text fallback.
 *
 * The fake adapter below is a real class instance whose methods depend on
 * `this`, mirroring the production adapter, so a detached call fails here
 * exactly like it did in production.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import type {
  CommandContext,
  CommandDefinition,
  PluginContext,
} from '../src/framework/contracts.js';
import { technicalPlugin } from '../src/framework/plugins/technical.js';

const OWNER_JID = '628000000001@s.whatsapp.net';
const CHAT_JID = '120363000001@g.us';
const PHOTO_URL = 'https://example.invalid/owner.jpg';

class FakeWhatsAppAdapter {
  readonly sentImages: Array<{ remoteJid: string; imageUrl: string; caption?: string }> = [];
  readonly profileLookups: Array<{ jid: string; type?: string; timeoutMs?: number }> = [];
  private readonly socket = { connected: true };
  photoUrl: string | undefined = PHOTO_URL;

  async getProfilePictureUrl(
    jid: string,
    type?: 'preview' | 'image',
    timeoutMs?: number,
  ): Promise<string | undefined> {
    // Mirrors WhatsAppConnection.getProfilePictureUrl reading this.socket.
    if (!this.socket.connected) return undefined;
    this.profileLookups.push({ jid, type, timeoutMs });
    return this.photoUrl;
  }

  async sendImage(remoteJid: string, imageUrl: string, caption?: string): Promise<void> {
    // Mirrors WhatsAppConnection.sendImage calling this.requireSocket().
    if (!this.socket.connected) throw new Error('socket unavailable');
    this.sentImages.push({ remoteJid, imageUrl, caption });
  }
}

function ownerHandler(): CommandDefinition['handler'] {
  const commands = new Map<string, CommandDefinition>();
  technicalPlugin.load?.({
    commands: {
      register: (def: CommandDefinition) => {
        commands.set(def.name, def);
      },
    },
  } as unknown as PluginContext);
  const def = commands.get('owner');
  assert.ok(def, 'owner command must be registered');
  return def.handler;
}

function fakeContext(whatsapp: FakeWhatsAppAdapter, replies: string[]): CommandContext {
  return {
    config: { botOwnerJid: OWNER_JID },
    whatsapp,
    message: { remoteJid: CHAT_JID },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    reply: async (text: string) => {
      replies.push(text);
    },
  } as unknown as CommandContext;
}

test('!owner sends the owner photo through the adapter instance (no lost this)', async () => {
  const whatsapp = new FakeWhatsAppAdapter();
  const replies: string[] = [];

  await ownerHandler()(fakeContext(whatsapp, replies));

  assert.deepEqual(whatsapp.profileLookups, [
    { jid: OWNER_JID, type: 'image', timeoutMs: 5_000 },
  ]);
  assert.equal(whatsapp.sentImages.length, 1, 'photo must be sent, not the text fallback');
  assert.equal(whatsapp.sentImages[0]?.remoteJid, CHAT_JID);
  assert.equal(whatsapp.sentImages[0]?.imageUrl, PHOTO_URL);
  assert.ok(whatsapp.sentImages[0]?.caption?.includes('Foto profil: terlampir'));
  assert.deepEqual(replies, [], 'text fallback must not run when the photo is sent');
});

test('!owner still falls back to text when no photo is available', async () => {
  const whatsapp = new FakeWhatsAppAdapter();
  whatsapp.photoUrl = undefined;
  const replies: string[] = [];

  await ownerHandler()(fakeContext(whatsapp, replies));

  assert.equal(whatsapp.sentImages.length, 0);
  assert.equal(replies.length, 1);
  assert.ok(replies[0]?.includes('text fallback'));
});
