// ============================================================================
// WEREWOLF V2 — SKIA-CANVAS 1024x576 MATCH AWARD CARD RENDERER
// Supports custom artwork (dist/assets & assets) + blank gothic frame template
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { Canvas, FontLibrary, loadImage, type CanvasRenderingContext2D, type Image } from 'skia-canvas';
import type { WhatsAppPort } from '../../framework/contracts.js';
import { getPlayerAvatarImage } from './arcade-renderer.js';
import type {
  WerewolfAwardId,
  WerewolfAwardResult,
  WerewolfAwardTier,
} from './werewolf-awards.js';

export const WEREWOLF_AWARD_CARD_WIDTH = 1024;
export const WEREWOLF_AWARD_CARD_HEIGHT = 576;

const ARTWORK_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'] as const;

let fontsRegistered = false;

function ensureSkiaFontsRegistered(): void {
  if (fontsRegistered) return;
  fontsRegistered = true;

  const fontCandidates = [
    path.join(process.cwd(), 'assets', 'fonts', 'Inter.ttf'),
    path.join(process.cwd(), 'assets', 'fonts', 'Inter-Bold.ttf'),
    path.join(process.cwd(), 'dist', 'assets', 'fonts', 'Inter.ttf'),
    path.join(process.cwd(), 'dist', 'assets', 'fonts', 'Inter-Bold.ttf'),
  ].filter((p) => fs.existsSync(p));

  if (fontCandidates.length > 0) {
    try {
      FontLibrary.use('Inter', fontCandidates);
    } catch {
      // Fall back gracefully to system sans-serif / DejaVu fonts
    }
  }
}

interface TierVisualTheme {
  readonly badgeLabel: string;
  readonly emblem: string;
  readonly primary: string;
  readonly secondary: string;
  readonly glow: string;
  readonly badgeBg: string;
  readonly badgeText: string;
  readonly accentBorder: string;
  readonly ambientBg: string;
}

const TIER_THEMES: Record<WerewolfAwardTier, TierVisualTheme> = {
  mythic: {
    badgeLabel: '★ MYTHIC AWARD',
    emblem: '★',
    primary: '#f59e0b',
    secondary: '#ef4444',
    glow: 'rgba(245, 158, 11, 0.55)',
    badgeBg: 'rgba(180, 35, 24, 0.32)',
    badgeText: '#fde68a',
    accentBorder: 'rgba(245, 158, 11, 0.72)',
    ambientBg: 'rgba(185, 28, 28, 0.22)',
  },
  gold: {
    badgeLabel: '✦ GOLD AWARD',
    emblem: '✦',
    primary: '#eab308',
    secondary: '#fef08a',
    glow: 'rgba(234, 179, 8, 0.48)',
    badgeBg: 'rgba(161, 98, 7, 0.28)',
    badgeText: '#fef08a',
    accentBorder: 'rgba(234, 179, 8, 0.65)',
    ambientBg: 'rgba(202, 138, 4, 0.16)',
  },
  silver: {
    badgeLabel: '◆ SILVER AWARD',
    emblem: '◆',
    primary: '#cbd5e1',
    secondary: '#93c5fd',
    glow: 'rgba(148, 163, 184, 0.45)',
    badgeBg: 'rgba(71, 85, 105, 0.34)',
    badgeText: '#f1f5f9',
    accentBorder: 'rgba(203, 213, 225, 0.58)',
    ambientBg: 'rgba(100, 116, 139, 0.18)',
  },
  bronze: {
    badgeLabel: '● BRONZE AWARD',
    emblem: '●',
    primary: '#d97706',
    secondary: '#fdba74',
    glow: 'rgba(217, 119, 6, 0.42)',
    badgeBg: 'rgba(124, 45, 18, 0.34)',
    badgeText: '#fed7aa',
    accentBorder: 'rgba(217, 119, 6, 0.58)',
    ambientBg: 'rgba(154, 52, 18, 0.16)',
  },
};

export interface RenderWerewolfAwardOptions {
  readonly whatsapp?: WhatsAppPort;
  readonly avatarBuffer?: Buffer | null;
  readonly artworkBaseDirs?: readonly string[];
  readonly matchSubtitle?: string;
}

export function resolveAwardArtworkPath(
  awardId: WerewolfAwardId | string,
  customBaseDirs?: readonly string[],
): string | null {
  const dirs =
    customBaseDirs && customBaseDirs.length > 0
      ? customBaseDirs
      : [
          path.join(process.cwd(), 'dist', 'assets', 'werewolf', 'awards'),
          path.join(process.cwd(), 'assets', 'werewolf', 'awards'),
        ];

  const safeId = path.basename(String(awardId));
  for (const dir of dirs) {
    for (const ext of ARTWORK_EXTENSIONS) {
      const candidate = path.join(dir, `${safeId}${ext}`);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

async function loadAwardArtwork(
  awardId: WerewolfAwardId,
  customBaseDirs?: readonly string[],
): Promise<Image | null> {
  const artworkPath = resolveAwardArtworkPath(awardId, customBaseDirs);
  if (!artworkPath) return null;
  try {
    return await loadImage(artworkPath);
  } catch {
    return null;
  }
}

async function loadRecipientAvatar(
  award: WerewolfAwardResult,
  options?: RenderWerewolfAwardOptions,
): Promise<Image | null> {
  if (options?.avatarBuffer && options.avatarBuffer.length > 0) {
    try {
      return await loadImage(options.avatarBuffer);
    } catch {
      // Fall through to whatsapp or initials fallback
    }
  }
  if (options?.whatsapp) {
    return await getPlayerAvatarImage(options.whatsapp, award.recipientJid);
  }
  return null;
}

function getInitials(name: string): string {
  const cleaned = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  if (!cleaned) return '?';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0]!.slice(0, 2).toUpperCase();
  }
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}

function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = `${text.slice(0, mid).trimEnd()}${ellipsis}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return `${text.slice(0, Math.max(1, lo)).trimEnd()}${ellipsis}`;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    const testLine = current ? `${current} ${word}` : word;
    if (ctx.measureText(testLine).width <= maxWidth || !current) {
      current = testLine;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) {
        const rest = [current, ...words.slice(i + 1)].join(' ');
        lines.push(truncateText(ctx, rest, maxWidth));
        return lines;
      }
    }
  }

  if (current) {
    lines.push(truncateText(ctx, current, maxWidth));
  }
  return lines.slice(0, maxLines);
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: Image,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
): void {
  const srcW = img.width || 1;
  const srcH = img.height || 1;
  const srcRatio = srcW / srcH;
  const dstRatio = dw / dh;

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;

  if (srcRatio > dstRatio) {
    sw = srcH * dstRatio;
    sx = (srcW - sw) / 2;
  } else {
    sh = srcW / dstRatio;
    sy = (srcH - sh) / 2;
  }

  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

function drawCornerFiligree(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  len: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;

  const corners: Array<[number, number, number, number]> = [
    [x, y, 1, 1],
    [x + w, y, -1, 1],
    [x, y + h, 1, -1],
    [x + w, y + h, -1, -1],
  ];

  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + dx * len, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dy * len);
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx + dx * 6, cy + dy * 2);
    ctx.lineTo(cx + dx * 10, cy + dy * 6);
    ctx.lineTo(cx + dx * 6, cy + dy * 10);
    ctx.lineTo(cx + dx * 2, cy + dy * 6);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

function drawBlankArtworkTemplate(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  award: WerewolfAwardResult,
  theme: TierVisualTheme,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 14);
  ctx.clip();

  // Deep moonlit gothic backdrop
  const bg = ctx.createRadialGradient(
    x + w * 0.5,
    y + h * 0.42,
    20,
    x + w * 0.5,
    y + h * 0.5,
    h * 0.72,
  );
  bg.addColorStop(0, '#1d1a2e');
  bg.addColorStop(0.58, '#10101b');
  bg.addColorStop(1, '#08080e');
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);

  // Subtle tier ambient halo behind center medallion
  const halo = ctx.createRadialGradient(
    x + w * 0.5,
    y + h * 0.45,
    12,
    x + w * 0.5,
    y + h * 0.45,
    165,
  );
  halo.addColorStop(0, theme.ambientBg);
  halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(x, y, w, h);

  // Delicate diagonal gothic lattice pattern
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.lineWidth = 1;
  const step = 28;
  for (let offset = -h; offset < w + h; offset += step) {
    ctx.beginPath();
    ctx.moveTo(x + offset, y);
    ctx.lineTo(x + offset + h, y + h);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x + offset + h, y);
    ctx.lineTo(x + offset, y + h);
    ctx.stroke();
  }

  // Ornamental Gothic Arch + Double Inner Frame
  const inset = 16;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.roundRect(x + inset, y + inset, w - inset * 2, h - inset * 2, 10);
  ctx.stroke();

  drawCornerFiligree(
    ctx,
    x + inset + 6,
    y + inset + 6,
    w - (inset + 6) * 2,
    h - (inset + 6) * 2,
    24,
    theme.accentBorder,
  );

  // Central Emblem Medallion Space (clean placeholder for future artwork)
  const cx = x + w / 2;
  const cy = y + h * 0.45;
  const outerR = 92;
  const innerR = 72;

  ctx.save();
  ctx.strokeStyle = theme.accentBorder;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
  ctx.stroke();

  ctx.setLineDash([5, 6]);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // 4 cardinal diamond accents around medallion
  ctx.fillStyle = theme.primary;
  for (const [dx, dy] of [
    [0, -outerR],
    [outerR, 0],
    [0, outerR],
    [-outerR, 0],
  ]) {
    ctx.beginPath();
    ctx.moveTo(cx + dx, cy + dy - 5);
    ctx.lineTo(cx + dx + 5, cy + dy);
    ctx.lineTo(cx + dx, cy + dy + 5);
    ctx.lineTo(cx + dx - 5, cy + dy);
    ctx.closePath();
    ctx.fill();
  }

  // Subtle emblem glyph inside medallion
  ctx.shadowColor = theme.glow;
  ctx.shadowBlur = 18;
  ctx.fillStyle = theme.primary;
  ctx.font = 'bold 54px "DejaVu Serif", "DejaVu Sans", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(theme.emblem, cx, cy + 2);
  ctx.restore();

  // Subtle bottom frame plate
  ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
  ctx.font = 'bold 12px "Inter", "DejaVu Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('WEREWOLF ARCHIVE CREST', cx, y + h - 56);

  ctx.fillStyle = 'rgba(148, 163, 184, 0.35)';
  ctx.font = '11px "Inter", "DejaVu Sans", sans-serif';
  ctx.fillText(award.awardId.toUpperCase(), cx, y + h - 38);

  ctx.restore();
}

function drawArtworkPanel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  artworkImg: Image | null,
  award: WerewolfAwardResult,
  theme: TierVisualTheme,
): void {
  if (artworkImg) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 14);
    ctx.clip();

    drawCoverImage(ctx, artworkImg, x, y, w, h);

    // Rich gothic vignette overlay so frame blends harmoniously into dark card
    const vignette = ctx.createRadialGradient(
      x + w * 0.5,
      y + h * 0.45,
      w * 0.22,
      x + w * 0.5,
      y + h * 0.5,
      h * 0.72,
    );
    vignette.addColorStop(0, 'rgba(0, 0, 0, 0.04)');
    vignette.addColorStop(0.75, 'rgba(7, 7, 12, 0.42)');
    vignette.addColorStop(1, 'rgba(7, 7, 12, 0.82)');
    ctx.fillStyle = vignette;
    ctx.fillRect(x, y, w, h);

    // Right-edge fade blend
    const edgeFade = ctx.createLinearGradient(x + w - 70, y, x + w, y);
    edgeFade.addColorStop(0, 'rgba(9, 9, 15, 0)');
    edgeFade.addColorStop(1, 'rgba(9, 9, 15, 0.55)');
    ctx.fillStyle = edgeFade;
    ctx.fillRect(x + w - 70, y, 70, h);

    ctx.restore();
  } else {
    drawBlankArtworkTemplate(ctx, x, y, w, h, award, theme);
  }

  // Outer metallic frame stroke
  ctx.save();
  ctx.strokeStyle = theme.accentBorder;
  ctx.lineWidth = 2;
  ctx.shadowColor = theme.glow;
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 14);
  ctx.stroke();
  ctx.restore();
}

function drawAvatarCircle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  name: string,
  avatarImg: Image | null,
  theme: TierVisualTheme,
): void {
  // Glowing outer ring
  ctx.save();
  ctx.shadowColor = theme.glow;
  ctx.shadowBlur = 18;
  ctx.beginPath();
  ctx.arc(cx, cy, radius + 4, 0, Math.PI * 2);
  const ringGrad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
  ringGrad.addColorStop(0, theme.primary);
  ringGrad.addColorStop(1, theme.secondary);
  ctx.fillStyle = ringGrad;
  ctx.fill();
  ctx.restore();

  // Inner dark separator ring
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius + 1, 0, Math.PI * 2);
  ctx.fillStyle = '#0c0c14';
  ctx.fill();
  ctx.restore();

  // Clipped avatar or initials fallback
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();

  if (avatarImg) {
    drawCoverImage(ctx, avatarImg, cx - radius, cy - radius, radius * 2, radius * 2);
  } else {
    const fallbackBg = ctx.createLinearGradient(
      cx - radius,
      cy - radius,
      cx + radius,
      cy + radius,
    );
    fallbackBg.addColorStop(0, '#27243d');
    fallbackBg.addColorStop(1, '#12121f');
    ctx.fillStyle = fallbackBg;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);

    ctx.fillStyle = theme.badgeText;
    ctx.font = `bold ${Math.round(radius * 0.72)}px "Inter", "DejaVu Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(getInitials(name), cx, cy + 2);
  }

  ctx.restore();
}

export async function renderWerewolfAwardPng(
  award: WerewolfAwardResult,
  options?: RenderWerewolfAwardOptions,
): Promise<Buffer> {
  ensureSkiaFontsRegistered();

  const width = WEREWOLF_AWARD_CARD_WIDTH;
  const height = WEREWOLF_AWARD_CARD_HEIGHT;
  const canvas = new Canvas(width, height);
  const ctx = canvas.getContext('2d');
  const theme = TIER_THEMES[award.tier] ?? TIER_THEMES.bronze;

  const [artworkImg, avatarImg] = await Promise.all([
    loadAwardArtwork(award.awardId, options?.artworkBaseDirs),
    loadRecipientAvatar(award, options),
  ]);

  // 1. Background: Deep Midnight Gothic Slate with Tier Ambient Glow
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, '#090910');
  bgGrad.addColorStop(0.55, '#11101b');
  bgGrad.addColorStop(1, '#08080e');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  const topGlow = ctx.createRadialGradient(width * 0.72, 60, 20, width * 0.72, 120, 460);
  topGlow.addColorStop(0, theme.ambientBg);
  topGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = topGlow;
  ctx.fillRect(0, 0, width, height);

  // Subtle card frame border + outer gothic corner brackets
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(14, 14, width - 28, height - 28, 18);
  ctx.stroke();
  ctx.restore();

  drawCornerFiligree(ctx, 20, 20, width - 40, height - 40, 22, theme.accentBorder);

  // 2. Left Artwork Frame (388x504)
  drawArtworkPanel(ctx, 36, 36, 388, 504, artworkImg, award, theme);

  // 3. Right Editorial Content Panel
  const panelX = 456;
  const panelW = width - panelX - 40; // 528px

  // 3a. Tier Badge Pill
  ctx.save();
  ctx.font = 'bold 14px "Inter", "DejaVu Sans", sans-serif';
  const badgeText = theme.badgeLabel;
  const badgePaddingX = 18;
  const badgeW = Math.ceil(ctx.measureText(badgeText).width + badgePaddingX * 2);
  const badgeH = 34;
  const badgeY = 44;

  ctx.shadowColor = theme.glow;
  ctx.shadowBlur = 12;
  ctx.fillStyle = theme.badgeBg;
  ctx.beginPath();
  ctx.roundRect(panelX, badgeY, badgeW, badgeH, 17);
  ctx.fill();
  ctx.shadowBlur = 0;

  ctx.strokeStyle = theme.accentBorder;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = theme.badgeText;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(badgeText, panelX + badgePaddingX, badgeY + badgeH / 2 + 1);

  // Right-aligned subtitle watermark
  const subtitle = options?.matchSubtitle ?? 'WEREWOLF NIGHT • MATCH AWARD';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
  ctx.font = 'bold 11px "Inter", "DejaVu Sans", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(subtitle.toUpperCase(), panelX + panelW, badgeY + badgeH / 2 + 1);
  ctx.restore();

  // 3b. Award Title
  ctx.save();
  let titleFontSize = 46;
  ctx.font = `bold ${titleFontSize}px "DejaVu Serif", serif`;
  while (titleFontSize > 32 && ctx.measureText(award.title).width > panelW) {
    titleFontSize -= 2;
    ctx.font = `bold ${titleFontSize}px "DejaVu Serif", serif`;
  }
  const renderedTitle = truncateText(ctx, award.title, panelW);
  ctx.fillStyle = '#f8fafc';
  ctx.shadowColor = theme.glow;
  ctx.shadowBlur = 16;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(renderedTitle, panelX, 98);
  ctx.restore();

  // 3c. Ornamental Divider under title
  const divY = 162;
  ctx.save();
  const divGrad = ctx.createLinearGradient(panelX, divY, panelX + panelW, divY);
  divGrad.addColorStop(0, theme.primary);
  divGrad.addColorStop(0.65, theme.accentBorder);
  divGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.strokeStyle = divGrad;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(panelX, divY);
  ctx.lineTo(panelX + panelW, divY);
  ctx.stroke();
  ctx.restore();

  // 3d. Award Description (up to 3 lines)
  ctx.save();
  ctx.fillStyle = '#cbd5e1';
  ctx.font = '19px "Inter", "DejaVu Sans", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const descLines = wrapTextLines(ctx, award.description, panelW, 3);
  let descY = 182;
  for (const line of descLines) {
    ctx.fillText(line, panelX, descY);
    descY += 28;
  }
  ctx.restore();

  // 3e. Highlighted Stat Line Card
  const statBoxY = 282;
  const statBoxH = 74;
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
  ctx.beginPath();
  ctx.roundRect(panelX, statBoxY, panelW, statBoxH, 12);
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Left vertical tier bar
  ctx.fillStyle = theme.primary;
  ctx.beginPath();
  ctx.roundRect(panelX, statBoxY, 5, statBoxH, [12, 0, 0, 12]);
  ctx.fill();

  ctx.fillStyle = 'rgba(148, 163, 184, 0.85)';
  ctx.font = 'bold 11px "Inter", "DejaVu Sans", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('CATATAN PRESTASI', panelX + 20, statBoxY + 12);

  ctx.fillStyle = theme.badgeText;
  ctx.font = 'bold 17px "Inter", "DejaVu Sans", "Noto Color Emoji", sans-serif';
  const statLines = wrapTextLines(ctx, award.statLine, panelW - 36, 2);
  let statTextY = statLines.length === 1 ? statBoxY + 34 : statBoxY + 29;
  for (const line of statLines) {
    ctx.fillText(line, panelX + 20, statTextY);
    statTextY += 21;
  }
  ctx.restore();

  // 3f. Recipient Separator & Player Showcase Footer
  const footerRuleY = 384;
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(panelX, footerRuleY);
  ctx.lineTo(panelX + panelW, footerRuleY);
  ctx.stroke();
  ctx.restore();

  const avatarRadius = 48;
  const avatarCx = panelX + avatarRadius + 6;
  const avatarCy = 462;
  drawAvatarCircle(ctx, avatarCx, avatarCy, avatarRadius, award.recipientName, avatarImg, theme);

  const infoX = avatarCx + avatarRadius + 24;
  const infoMaxW = panelX + panelW - infoX;

  // Overline
  ctx.save();
  ctx.fillStyle = 'rgba(148, 163, 184, 0.8)';
  ctx.font = 'bold 11px "Inter", "DejaVu Sans", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('PENERIMA PENGHARGAAN', infoX, 412);

  // Player Name
  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 30px "Inter", "DejaVu Sans", "Noto Color Emoji", sans-serif';
  const displayName = truncateText(ctx, award.recipientName || 'Pemain', infoMaxW);
  ctx.fillText(displayName, infoX, 430);

  // Role Badge Pill
  ctx.font = 'bold 15px "Inter", "DejaVu Sans", "Noto Color Emoji", sans-serif';
  const roleText = truncateText(ctx, award.roleLabel || '🏡 Warga Desa', infoMaxW - 28);
  const roleW = Math.min(infoMaxW, Math.ceil(ctx.measureText(roleText).width + 28));
  const roleH = 32;
  const roleY = 476;

  ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
  ctx.beginPath();
  ctx.roundRect(infoX, roleY, roleW, roleH, 16);
  ctx.fill();

  ctx.strokeStyle = theme.accentBorder;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  ctx.fillStyle = '#e2e8f0';
  ctx.textBaseline = 'middle';
  ctx.fillText(roleText, infoX + 14, roleY + roleH / 2 + 1);
  ctx.restore();

  return await canvas.toBuffer('png');
}
