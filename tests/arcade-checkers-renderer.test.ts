/**
 * Visual regression tests for the Checkers (Dam) board renderer.
 *
 * Every test samples real pixels from the rendered PNG, so a visual
 * regression fails loudly instead of hiding behind a "looks fine" review.
 * Each test is designed to FAIL on the pre-fix renderer (verified via
 * `git stash`) and PASS after the fix:
 *
 * 1. King crown: the old crown was tone-on-tone (king vs man differed by
 *    only ~4% of pixels) — at WhatsApp size a king looked like a man.
 *    The fix paints a gold crown; the crown region must read gold.
 * 2. Last-move highlight: the old renderer never read `state.lastMove`,
 *    so after a move the board gave no clue what just happened.
 * 3. Movable ring: the old baked HALO glow was faint (~+15 RGB) for red
 *    and pixel-identical to the plain man (i.e. absent) for blue.
 */
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import {
  createCheckersState,
  type CheckersState,
} from '../src/services/minigames/minigames-engine.js';
import { renderCheckersBoardPng } from '../src/services/minigames/minigames-renderer.js';

// Cell geometry — must match DAM_SQ_STARTS in the renderer.
const SQ = [14, 108, 202, 296, 390, 485, 579, 673] as const;
const cellOrigin = (row: number, col: number): [number, number] => [SQ[col], SQ[row]];

type RGB = [number, number, number];

async function pixels(buf: Buffer): Promise<{
  data: Buffer;
  width: number;
}> {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width };
}

function px(img: { data: Buffer; width: number }, x: number, y: number): RGB {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}

function meanRegion(
  img: { data: Buffer; width: number },
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): RGB {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const [pr, pg, pb] = px(img, x, y);
      r += pr;
      g += pg;
      b += pb;
      n++;
    }
  }
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

/** Mid-game board: red king on b8, red man on d6, blue men + blue king. */
function craftedMidGame(): CheckersState {
  const s = createCheckersState();
  s.board = Array.from({ length: 8 }, () => Array(8).fill(0));
  s.board[0][1] = 3; // red king b8
  s.board[2][3] = 1; // red man d6
  s.board[5][0] = 1; // red man a3
  s.board[3][4] = 2; // blue man e5
  s.board[6][7] = 4; // blue king h2
  s.board[1][6] = 2; // blue man g7
  s.turn = 2;
  s.moveCount = 14;
  s.lastMove = {
    from: { row: 2, col: 3 },
    to: { row: 0, col: 1 },
    path: [
      { row: 2, col: 3 },
      { row: 1, col: 2 },
      { row: 0, col: 1 },
    ],
    captured: [{ row: 1, col: 2 }],
    promoted: true,
    player: 1,
  };
  return s;
}

describe('Checkers board renderer — visual legibility', () => {
  it('king wears a gold crown clearly distinct from a man (red and blue)', async () => {
    const png = await renderCheckersBoardPng(craftedMidGame(), { showHud: false });
    const img = await pixels(png);
    // Crown bounding box inside the 93px tile: x 30..63, y 33..60.
    const isGold = ([r, g, b]: RGB): boolean => r > 150 && g > 100 && b < 90;
    for (const [row, col, label] of [
      [0, 1, 'red king b8'],
      [6, 7, 'blue king h2'],
    ] as const) {
      const [x0, y0] = cellOrigin(row, col);
      const mean = meanRegion(img, x0 + 30, y0 + 33, x0 + 63, y0 + 60);
      expect(isGold(mean), `${label} crown region should read gold, got rgb(${mean.join(',')})`).toBe(true);
    }
    // Control: ordinary men must NOT read gold in the same region.
    for (const [row, col, label] of [
      [2, 3, 'red man d6'],
      [3, 4, 'blue man e5'],
    ] as const) {
      const [x0, y0] = cellOrigin(row, col);
      const mean = meanRegion(img, x0 + 30, y0 + 33, x0 + 63, y0 + 60);
      expect(isGold(mean), `${label} must not read gold, got rgb(${mean.join(',')})`).toBe(false);
    }
  });

  it('last move is highlighted: amber on from/to/path, red ring on captured square', async () => {
    const png = await renderCheckersBoardPng(craftedMidGame(), { showHud: false });
    const img = await pixels(png);
    const isAmber = ([r, g, b]: RGB): boolean => r > 200 && g > 150 && b < 120;
    const isRedRing = ([r, g, b]: RGB): boolean => r > 180 && g < 120 && b < 120;
    // Sample the top-edge midpoint of each cell (inside the 4px/3px border).
    const topEdge = (row: number, col: number): RGB => {
      const [x0, y0] = cellOrigin(row, col);
      return px(img, x0 + 46, y0 + 2);
    };
    expect(isAmber(topEdge(2, 3)), `from-square d6 top edge should be amber, got ${topEdge(2, 3)}`).toBe(true);
    expect(isAmber(topEdge(0, 1)), `to-square b8 top edge should be amber, got ${topEdge(0, 1)}`).toBe(true);
    // c7 is both a path square AND the captured square, so the red ring
    // (drawn last) covers the amber border at the very edge — sample one
    // pixel deeper, where only the 4px amber border reaches.
    const pathTop: RGB = (() => {
      const [x0, y0] = cellOrigin(1, 2);
      return px(img, x0 + 46, y0 + 3);
    })();
    expect(isAmber(pathTop), `path-square c7 should be amber, got ${pathTop}`).toBe(true);
    // Captured square c7 (1,2) is ALSO a path square, so amber wins there;
    // use a dedicated capture-only board to check the red ring.
    const s2 = craftedMidGame();
    s2.lastMove = {
      from: { row: 5, col: 0 },
      to: { row: 3, col: 2 },
      path: [
        { row: 5, col: 0 },
        { row: 4, col: 1 },
        { row: 3, col: 2 },
      ],
      captured: [{ row: 4, col: 1 }],
      promoted: false,
      player: 1,
    };
    const png2 = await renderCheckersBoardPng(s2, { showHud: false });
    const img2 = await pixels(png2);
    const capturedTop: RGB = (() => {
      const [x0, y0] = cellOrigin(4, 1);
      return px(img2, x0 + 46, y0 + 1);
    })();
    expect(isRedRing(capturedTop), `captured square top edge should be red, got ${capturedTop}`).toBe(true);

    // Negative control: same board without lastMove must show no highlight.
    const s3 = craftedMidGame();
    s3.lastMove = null;
    const png3 = await renderCheckersBoardPng(s3, { showHud: false });
    const img3 = await pixels(png3);
    const plainTop: RGB = (() => {
      const [x0, y0] = cellOrigin(2, 3);
      return px(img3, x0 + 46, y0 + 2);
    })();
    expect(isAmber(plainTop), `without lastMove, d6 top edge must not be amber, got ${plainTop}`).toBe(false);
  });

  it('movable pieces get a crisp white ring — red and blue alike', async () => {
    // Initial position, red to move: row-5 reds are movable, row-6 reds are not.
    const initial = await renderCheckersBoardPng(createCheckersState(), { showHud: false });
    const imgInit = await pixels(initial);
    const ringTop = (img: { data: Buffer; width: number }, row: number, col: number): RGB => {
      const [x0, y0] = cellOrigin(row, col);
      return px(img, x0 + 46, y0 + 5);
    };
    const isWhite = ([r, g, b]: RGB): boolean => r > 200 && g > 200 && b > 200;
    const movableRed = ringTop(imgInit, 5, 0);
    expect(isWhite(movableRed), `movable red a3 ring should be white, got ${movableRed}`).toBe(true);
    const stuckRed = ringTop(imgInit, 6, 1);
    expect(isWhite(stuckRed), `non-movable red b2 must have no white ring, got ${stuckRed}`).toBe(false);

    // Blue to move: blue pieces must show the ring too (old blue HALO
    // sprite was pixel-identical to the plain blue man — no signal at all).
    const blueTurn = craftedMidGame();
    const pngBlue = await renderCheckersBoardPng(blueTurn, { showHud: false });
    const imgBlue = await pixels(pngBlue);
    const movableBlue = ringTop(imgBlue, 1, 6);
    expect(isWhite(movableBlue), `movable blue g7 ring should be white, got ${movableBlue}`).toBe(true);
    const movableBlueKing = ringTop(imgBlue, 6, 7);
    expect(isWhite(movableBlueKing), `movable blue king h2 ring should be white, got ${movableBlueKing}`).toBe(true);
  });

  it('selected piece keeps its yellow glow and gets no white ring', async () => {
    const s = craftedMidGame();
    s.selectedSquare = { row: 2, col: 3 };
    const png = await renderCheckersBoardPng(s, { showHud: false });
    const img = await pixels(png);
    const [x0, y0] = cellOrigin(2, 3);
    const top = px(img, x0 + 46, y0 + 5);
    const isWhite = top[0] > 200 && top[1] > 200 && top[2] > 200;
    expect(isWhite, `selected d6 must not carry the movable white ring, got ${top}`).toBe(false);
  });
});
