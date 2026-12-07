// Regression tests for the Ludo renderer (arcade-renderer.ts: renderLudoSkiaPng).
//
// Background (audit 2026-12-07): pawns were drawn but camouflaged — one pawn per
// player at fixed coords that sit exactly on the same-colour home-stretch cells —
// and the renderer never read state.tokens, so pawns never moved and the base
// circles stayed empty. These tests render a mid-game state and sample pixels:
//   * fill point = cell centre + (0,-9): inside the pawn disc, above the label
//   * halo point = cell centre + (16,0): inside the white halo ring (r 14..17),
//                  outside the pawn disc — only meaningful on coloured cells
// On the old code the track-cell tests fail (no pawn at the real cell) and the
// halo tests fail (no halo anywhere); the smoke tests pass on old code too.
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { Canvas, loadImage } from 'skia-canvas';
import {
  LudoEngine,
  LUDO_FINISH_STEP,
  LUDO_SAFE_GLOBAL_SQUARES,
  LUDO_TRACK_CELL_COORDS,
} from '../src/services/arcade/index.js';
import { renderLudoSkiaPng } from '../src/services/arcade/arcade-renderer.js';
import type { LudoState } from '../src/services/arcade/index.js';

const GROUP_JID = '120363000888@g.us';
const HOST = { jid: '6281110001@s.whatsapp.net', name: 'HostAndi', joinedAt: 1_700_000_000_000 };
const P2 = { jid: '6281110002@s.whatsapp.net', name: 'Budi', joinedAt: 1_700_000_001_000 };
const P3 = { jid: '6281110003@s.whatsapp.net', name: 'Citra', joinedAt: 1_700_000_002_000 };
const P4 = { jid: '6281110004@s.whatsapp.net', name: 'Dedi', joinedAt: 1_700_000_003_000 };

// Board geometry, must match renderLudoSkiaPng (ox=30, oy=30, cellSize=40).
const OX = 30;
const OY = 30;
const CELL = 40;

const RGB = {
  RED: [220, 38, 38],
  GREEN: [22, 163, 74],
  YELLOW: [234, 179, 8],
  BLUE: [37, 99, 235],
} as const;
type Rgb = readonly [number, number, number];
type PngPixels = { data: Uint8ClampedArray; width: number };

function cellCenter(col: number, row: number): [number, number] {
  return [OX + (col + 0.5) * CELL, OY + (row + 0.5) * CELL];
}

async function readPng(png: Buffer): Promise<PngPixels> {
  const img = await loadImage(png);
  const canvas = new Canvas(img.width, img.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, img.width, img.height);
  return { data, width: img.width };
}

function pixelAt(png: PngPixels, x: number, y: number): Rgb {
  const i = (y * png.width + x) * 4;
  return [png.data[i], png.data[i + 1], png.data[i + 2]];
}

function colorDistance(a: Rgb, b: Rgb): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

/** Pixel inside the pawn disc: centre + (-10,0) — left of the 14px label glyph. */
function fillPoint(col: number, row: number): [number, number] {
  const [cx, cy] = cellCenter(col, row);
  return [cx - 10, cy];
}

/** Pixel inside the white halo ring: centre + (16,0) — outside the r=14 disc. */
function haloPoint(col: number, row: number): [number, number] {
  const [cx, cy] = cellCenter(col, row);
  return [cx + 16, cy];
}

function assertPawnFill(png: PngPixels, col: number, row: number, color: Rgb, label: string): void {
  const [x, y] = fillPoint(col, row);
  assert.deepEqual(pixelAt(png, x, y), [...color], `${label}: expected pawn colour at (${x},${y})`);
}

function assertHaloVisible(png: PngPixels, col: number, row: number, cellBg: Rgb, label: string): void {
  const [x, y] = haloPoint(col, row);
  const px = pixelAt(png, x, y);
  assert.ok(
    colorDistance(px, cellBg) > 100,
    `${label}: halo at (${x},${y}) should stand out from the cell colour ` +
      `(got rgb(${px.join(',')}) vs cell rgb(${cellBg.join(',')}))`,
  );
}

/**
 * Mid-game state, 4 players x 4 tokens. Expected cells are hand-computed from the
 * standard 15x15 Ludo board (independent of the renderer's own track table):
 *   RED    t0 step 10 -> global 10 -> (6,0)   | t1 step 51 -> (1,7) home
 *          t2 step -1 -> base slot 2          | t3 step 56 -> finish (6,7)
 *   GREEN  t0 step 5  -> global 18 -> (9,6)   | t1 step 52 -> (7,2) home
 *          t2 step -1 -> base slot 2          | t3 step 20 -> global 33 -> (8,11)
 *   YELLOW t0 step 30 -> global 4  -> (5,6)   | t1 step 53 -> (11,7) home
 *          t2 step -1 -> base slot 2          | t3 step 56 -> finish (8,7)
 *   BLUE   t0 step 40 -> global 27 -> (12,8)  | t1 step 54 -> (7,10) home
 *          t2 step -1 -> base slot 2          | t3 step 15 -> global 2 -> (3,6)
 */
function buildMidGameState(): LudoState {
  const engine = new LudoEngine();
  let state = engine.createInitialState({ gameId: 'ludo-render-test', groupJid: GROUP_JID, host: HOST });
  for (const p of [P2, P3, P4]) {
    const res = engine.processAction(state, { type: 'JOIN', playerJid: p.jid, payload: { playerName: p.name } });
    assert.equal(res.success, true, `join ${p.name} should succeed`);
    state = res.state;
  }
  const started = engine.processAction(state, { type: 'START', playerJid: HOST.jid });
  assert.equal(started.success, true, 'start should succeed');
  state = started.state;

  const setStep = (jid: string, tokenIndex: number, step: number): void => {
    state.tokens[jid][tokenIndex].step = step;
  };
  setStep(HOST.jid, 0, 10);
  setStep(HOST.jid, 1, 51);
  setStep(HOST.jid, 2, -1);
  setStep(HOST.jid, 3, LUDO_FINISH_STEP);
  setStep(P2.jid, 0, 5);
  setStep(P2.jid, 1, 52);
  setStep(P2.jid, 2, -1);
  setStep(P2.jid, 3, 20);
  setStep(P3.jid, 0, 30);
  setStep(P3.jid, 1, 53);
  setStep(P3.jid, 2, -1);
  setStep(P3.jid, 3, LUDO_FINISH_STEP);
  setStep(P4.jid, 0, 40);
  setStep(P4.jid, 1, 54);
  setStep(P4.jid, 2, -1);
  setStep(P4.jid, 3, 15);
  return state;
}

test('Ludo renderer: pawns sit on their real track cells (from state.tokens)', async () => {
  const png = await readPng(await renderLudoSkiaPng(buildMidGameState()));
  assertPawnFill(png, 6, 0, RGB.RED, 'RED token step 10');
  assertPawnFill(png, 9, 6, RGB.GREEN, 'GREEN token step 5');
  assertPawnFill(png, 5, 6, RGB.YELLOW, 'YELLOW token step 30');
  assertPawnFill(png, 12, 8, RGB.BLUE, 'BLUE token step 40');
  assertPawnFill(png, 3, 6, RGB.BLUE, 'BLUE token step 15');
  assertPawnFill(png, 8, 11, RGB.GREEN, 'GREEN token step 20');
});

test('Ludo renderer: white halo makes pawns visible on same-colour home-stretch cells', async () => {
  const png = await readPng(await renderLudoSkiaPng(buildMidGameState()));
  assertHaloVisible(png, 1, 7, RGB.RED, 'RED home stretch');
  assertHaloVisible(png, 7, 2, RGB.GREEN, 'GREEN home stretch');
  assertHaloVisible(png, 11, 7, RGB.YELLOW, 'YELLOW home stretch');
  assertHaloVisible(png, 7, 10, RGB.BLUE, 'BLUE home stretch');
  // The fill alone is camouflaged on these cells by design — the halo is the fix.
  assertPawnFill(png, 1, 7, RGB.RED, 'RED home stretch fill');
  assertPawnFill(png, 7, 2, RGB.GREEN, 'GREEN home stretch fill');
  assertPawnFill(png, 11, 7, RGB.YELLOW, 'YELLOW home stretch fill');
  assertPawnFill(png, 7, 10, RGB.BLUE, 'BLUE home stretch fill');
});

test('Ludo renderer: pawns sit inside their base circles with a visible halo', async () => {
  const png = await readPng(await renderLudoSkiaPng(buildMidGameState()));
  // Every player's t2 (tokenIndex 2) sits in slot 2 of its base:
  // RED (1.5,3.5), GREEN (10.5,3.5), YELLOW (10.5,12.5), BLUE (1.5,12.5).
  assertPawnFill(png, 1.5, 3.5, RGB.RED, 'RED base slot 2');
  assertHaloVisible(png, 1.5, 3.5, RGB.RED, 'RED base slot 2');
  assertPawnFill(png, 10.5, 3.5, RGB.GREEN, 'GREEN base slot 2');
  assertHaloVisible(png, 10.5, 3.5, RGB.GREEN, 'GREEN base slot 2');
  assertPawnFill(png, 10.5, 12.5, RGB.YELLOW, 'YELLOW base slot 2');
  assertHaloVisible(png, 10.5, 12.5, RGB.YELLOW, 'YELLOW base slot 2');
  assertPawnFill(png, 1.5, 12.5, RGB.BLUE, 'BLUE base slot 2');
  assertHaloVisible(png, 1.5, 12.5, RGB.BLUE, 'BLUE base slot 2');
});

test('Ludo renderer: at game start all 16 base slots are filled', async () => {
  const engine = new LudoEngine();
  let state = engine.createInitialState({ gameId: 'ludo-base-test', groupJid: GROUP_JID, host: HOST });
  for (const p of [P2, P3, P4]) {
    state = engine.processAction(state, { type: 'JOIN', playerJid: p.jid, payload: { playerName: p.name } }).state;
  }
  // No START: every token is still at step -1, one per base slot.
  const png = await readPng(await renderLudoSkiaPng(state));
  const slots: Array<{ col: number; row: number; color: Rgb }> = [
    { col: 1.5, row: 1.5, color: RGB.RED },
    { col: 3.5, row: 1.5, color: RGB.RED },
    { col: 1.5, row: 3.5, color: RGB.RED },
    { col: 3.5, row: 3.5, color: RGB.RED },
    { col: 10.5, row: 1.5, color: RGB.GREEN },
    { col: 12.5, row: 1.5, color: RGB.GREEN },
    { col: 10.5, row: 3.5, color: RGB.GREEN },
    { col: 12.5, row: 3.5, color: RGB.GREEN },
    { col: 10.5, row: 10.5, color: RGB.YELLOW },
    { col: 12.5, row: 10.5, color: RGB.YELLOW },
    { col: 10.5, row: 12.5, color: RGB.YELLOW },
    { col: 12.5, row: 12.5, color: RGB.YELLOW },
    { col: 1.5, row: 10.5, color: RGB.BLUE },
    { col: 3.5, row: 10.5, color: RGB.BLUE },
    { col: 1.5, row: 12.5, color: RGB.BLUE },
    { col: 3.5, row: 12.5, color: RGB.BLUE },
  ];
  for (const s of slots) {
    assertPawnFill(png, s.col, s.row, s.color, `base slot (${s.col},${s.row})`);
    assertHaloVisible(png, s.col, s.row, s.color, `base slot (${s.col},${s.row})`);
  }
});

test('Ludo renderer: finished pawns sit in the centre triangles with a visible halo', async () => {
  const png = await readPng(await renderLudoSkiaPng(buildMidGameState()));
  assertPawnFill(png, 6, 7, RGB.RED, 'RED finish');
  assertHaloVisible(png, 6, 7, RGB.RED, 'RED finish');
  assertPawnFill(png, 8, 7, RGB.YELLOW, 'YELLOW finish');
  assertHaloVisible(png, 8, 7, RGB.YELLOW, 'YELLOW finish');
});

test('Ludo renderer: two pawns stacked on one safe square are both drawn', async () => {
  const engine = new LudoEngine();
  let state = engine.createInitialState({ gameId: 'ludo-stack-test', groupJid: GROUP_JID, host: HOST });
  state = engine.processAction(state, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name } }).state;
  state = engine.processAction(state, { type: 'START', playerJid: HOST.jid }).state;
  // Both RED tokens on safe square global 8 -> (6,2); the old code drew at most
  // one pawn per player, always at a fixed coord.
  state.tokens[HOST.jid][0].step = 8;
  state.tokens[HOST.jid][1].step = 8;
  const png = await readPng(await renderLudoSkiaPng(state));
  const [cx, cy] = cellCenter(6, 2);
  assert.deepEqual(pixelAt(png, cx - 20, cy), [...RGB.RED], 'stacked pawn 1');
  assert.deepEqual(pixelAt(png, cx, cy), [...RGB.RED], 'stacked pawn 2');
});

test('Ludo renderer smoke: lobby with 2 players renders a non-empty PNG', async () => {
  const engine = new LudoEngine();
  let state = engine.createInitialState({ gameId: 'ludo-lobby-test', groupJid: GROUP_JID, host: HOST });
  state = engine.processAction(state, { type: 'JOIN', playerJid: P2.jid, payload: { playerName: P2.name } }).state;
  const buf = await renderLudoSkiaPng(state);
  assert.ok(Buffer.isBuffer(buf) && buf.length > 1000, 'lobby PNG should be a non-empty buffer');
  assert.deepEqual([...buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'PNG signature');
});

test('LUDO_TRACK_CELL_COORDS: 52 entries, start/home anchors, adjacency, full coverage', () => {
  const TRACK = LUDO_TRACK_CELL_COORDS;
  assert.equal(TRACK.length, 52);
  assert.equal(new Set(TRACK.map(([c, r]) => `${c},${r}`)).size, 52);
  // Start squares (engine offsets 0/13/26/39 + painted extra cells).
  assert.deepEqual(TRACK[0], [1, 6]);
  assert.deepEqual(TRACK[13], [8, 1]);
  assert.deepEqual(TRACK[26], [13, 8]);
  assert.deepEqual(TRACK[39], [6, 13]);
  // Last track cell before each home stretch.
  assert.deepEqual(TRACK[50], [0, 7]);
  assert.deepEqual(TRACK[11], [7, 0]);
  assert.deepEqual(TRACK[24], [14, 7]);
  assert.deepEqual(TRACK[37], [7, 14]);
  // Safe squares all land on track cells.
  for (const s of LUDO_SAFE_GLOBAL_SQUARES) assert.ok(TRACK[s]);
  // Consecutive squares are adjacent (Chebyshev distance 1); exactly four
  // diagonal turns at the arm junctions.
  let diagonals = 0;
  for (let i = 0; i < 52; i++) {
    const [c1, r1] = TRACK[i];
    const [c2, r2] = TRACK[(i + 1) % 52];
    const dc = Math.abs(c1 - c2);
    const dr = Math.abs(r1 - r2);
    assert.ok(dc <= 1 && dr <= 1 && (dc !== 0 || dr !== 0), `squares ${i}->${(i + 1) % 52} must be adjacent`);
    if (dc === 1 && dr === 1) diagonals++;
  }
  assert.equal(diagonals, 4);
});

test('Ludo renderer smoke: finished game renders a non-empty PNG', async () => {
  const state = buildMidGameState();
  for (const t of state.tokens[HOST.jid]) t.step = LUDO_FINISH_STEP;
  state.status = 'finished';
  state.winnerJid = HOST.jid;
  const buf = await renderLudoSkiaPng(state);
  assert.ok(Buffer.isBuffer(buf) && buf.length > 1000, 'finished PNG should be a non-empty buffer');
  assert.deepEqual([...buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'PNG signature');
});
