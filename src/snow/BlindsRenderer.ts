/**
 * Venetian blinds lowering over the glass.
 *
 * The open stack drops from the head rail, holds, then the slats rotate closed.
 * Each slat is a curved, lit surface with its own jitter and a soft cast shadow
 * into the gap below; ladder tapes, a bead chain and the compressed stack of
 * not-yet-unfurled slats give the mechanism its physical presence.
 */
import {
  clamp,
  createSurface,
  hash01,
  releaseCanvas,
  resizeSurface,
  SceneClock,
  type SceneSurface,
} from "./sceneUtils";

const DROP_SECONDS = 2.4;
const HOLD_SECONDS = 0.6;
const CLOSE_SECONDS = 9.5;

const RAIL_H = 14;
const SLAT_GAP = 3;
const SLAT_OPEN_H = 4;
const SLAT_CLOSED_H = 28;

let surface: SceneSurface | null = null;
let clock: SceneClock | null = null;
let running = false;
let paused = false;
let raf = 0;

function easeOutCubic(t: number): number {
  const u = clamp(t, 0, 1);
  return 1 - Math.pow(1 - u, 3);
}

function easeInOutCubic(t: number): number {
  const u = clamp(t, 0, 1);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

function phases(t: number): { drop: number; close: number } {
  if (t <= DROP_SECONDS) return { drop: easeOutCubic(t / DROP_SECONDS), close: 0 };
  const afterDrop = t - DROP_SECONDS;
  if (afterDrop <= HOLD_SECONDS) return { drop: 1, close: 0 };
  return { drop: 1, close: easeInOutCubic((afterDrop - HOLD_SECONDS) / CLOSE_SECONDS) };
}

function slotPitch(): number {
  return SLAT_CLOSED_H + SLAT_GAP;
}

function drawRail(ctx: CanvasRenderingContext2D, w: number) {
  const g = ctx.createLinearGradient(0, 0, 0, RAIL_H);
  g.addColorStop(0, "#6d655a");
  g.addColorStop(0.42, "#4e4840");
  g.addColorStop(1, "#37322c");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, RAIL_H);

  ctx.fillStyle = "rgba(255,248,232,0.16)";
  ctx.fillRect(0, 0, w, 2);
  ctx.fillStyle = "rgba(0,0,0,0.32)";
  ctx.fillRect(0, RAIL_H - 2, w, 2);

  // Fine brushed-metal grain.
  ctx.fillStyle = "rgba(255,255,255,0.035)";
  for (let y = 4; y < RAIL_H - 3; y += 3) ctx.fillRect(0, y, w, 1);

  // End caps.
  for (const x of [0, w - 24]) {
    ctx.fillStyle = "rgba(24,20,16,0.35)";
    ctx.fillRect(x, 0, 24, RAIL_H);
    ctx.fillStyle = "rgba(255,246,226,0.16)";
    ctx.fillRect(x, 1, 24, 1);
  }

  // Shadow cast by the rail onto the first slat.
  const shade = ctx.createLinearGradient(0, RAIL_H, 0, RAIL_H + 7);
  shade.addColorStop(0, "rgba(0,0,0,0.3)");
  shade.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, RAIL_H, w, 7);
}

/** Compressed slats still bundled in the head rail while the stack descends. */
function drawStack(ctx: CanvasRenderingContext2D, w: number, drop: number) {
  if (drop > 0.985) return;
  const count = Math.max(0, Math.floor((1 - drop) * 8));
  for (let i = 0; i < count; i++) {
    const y = RAIL_H + 2 + i * 3.2;
    ctx.fillStyle = `rgba(74,66,56,${0.1 + (1 - drop) * 0.16})`;
    ctx.fillRect(0, y, w, 2);
  }
}

function drawSlat(
  ctx: CanvasRenderingContext2D,
  y: number,
  slatH: number,
  close: number,
  index: number,
  t: number,
  w: number,
) {
  if (slatH < 0.6) return;
  const j = hash01(index * 1.37 + 2.1);
  const shade = 0.9 + j * 0.2;

  const grad = ctx.createLinearGradient(0, y, 0, y + slatH);
  grad.addColorStop(0, `rgb(${Math.floor(122 * shade)},${Math.floor(114 * shade)},${Math.floor(96 * shade)})`);
  grad.addColorStop(0.2, `rgb(${Math.floor(104 * shade)},${Math.floor(96 * shade)},${Math.floor(80 * shade)})`);
  grad.addColorStop(0.62, `rgb(${Math.floor(92 * shade)},${Math.floor(85 * shade)},${Math.floor(71 * shade)})`);
  grad.addColorStop(1, `rgb(${Math.floor(65 * shade)},${Math.floor(59 * shade)},${Math.floor(49 * shade)})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, y, w, slatH);

  // Side light: window side brighter, right side in shadow.
  const side = ctx.createLinearGradient(0, 0, w, 0);
  side.addColorStop(0, "rgba(255,248,230,0.11)");
  side.addColorStop(0.36, "rgba(255,248,230,0)");
  side.addColorStop(1, "rgba(0,0,0,0.11)");
  ctx.fillStyle = side;
  ctx.fillRect(0, y, w, slatH);

  // Curved-face highlight; on open slats it sits near the rim, on closed ones
  // it spreads across the face. A tiny per-slat sway keeps the stack alive.
  const sway = (1 - close) * Math.sin(t * 0.9 + hash01(index * 3.71 + 8.3) * 6.28) * 1.1;
  const hy = y + slatH * (0.24 + close * 0.12) + sway * 0.3;
  const band = ctx.createLinearGradient(0, hy, 0, hy + Math.max(1.5, slatH * 0.3));
  band.addColorStop(0, `rgba(255,250,236,${0.04 + close * 0.15})`);
  band.addColorStop(1, "rgba(255,250,236,0)");
  ctx.fillStyle = band;
  ctx.fillRect(0, hy, w, Math.max(1.5, slatH * 0.3));

  ctx.fillStyle = `rgba(255,246,228,${0.08 + close * 0.18})`;
  ctx.fillRect(0, y, w, Math.max(1, slatH * 0.12));
  ctx.fillStyle = `rgba(0,0,0,${0.16 + close * 0.24})`;
  ctx.fillRect(0, y + slatH - Math.max(1, slatH * 0.14), w, Math.max(1, slatH * 0.14));

  ctx.fillStyle = `rgba(255,255,255,${0.04 + close * 0.05})`;
  ctx.fillRect(0, y, 3, slatH);
  ctx.fillStyle = `rgba(0,0,0,${0.1 + close * 0.08})`;
  ctx.fillRect(w - 3, y, 3, slatH);
}

/** Soft shadow a tilted slat throws into the gap below it. */
function drawGapShadow(ctx: CanvasRenderingContext2D, y: number, gapH: number, close: number, w: number) {
  if (gapH <= 0.5) return;
  const sh = ctx.createLinearGradient(0, y, 0, y + gapH);
  sh.addColorStop(0, `rgba(0,0,0,${0.02 + close * 0.24})`);
  sh.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = sh;
  ctx.fillRect(0, y, w, gapH);
}

function drawTapes(
  ctx: CanvasRenderingContext2D,
  w: number,
  visibleBottom: number,
  pitch: number,
) {
  const xs = w > 1400 ? [w * 0.2, w * 0.5, w * 0.8] : [w * 0.22, w * 0.78];
  for (const x of xs) {
    ctx.fillStyle = "rgba(48,42,36,0.55)";
    ctx.fillRect(x - 1.5, RAIL_H, 3, Math.max(0, visibleBottom - RAIL_H));
    ctx.fillStyle = "rgba(232,220,198,0.26)";
    ctx.fillRect(x - 1.5, RAIL_H, 1, Math.max(0, visibleBottom - RAIL_H));
    for (let y = RAIL_H + pitch * 0.5; y < visibleBottom; y += pitch) {
      ctx.fillStyle = "rgba(48,42,36,0.5)";
      ctx.fillRect(x - 7, y, 14, 1.4);
    }
  }
}

function drawCord(ctx: CanvasRenderingContext2D, w: number, h: number, drop: number, visibleBottom: number) {
  if (drop < 0.04) return;
  const x = w - 22;
  const end = Math.min(visibleBottom + 46, h * 0.94);
  ctx.strokeStyle = "rgba(60,52,44,0.5)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(x, RAIL_H);
  ctx.lineTo(x, end);
  ctx.stroke();

  ctx.fillStyle = "rgba(226,214,192,0.75)";
  for (let y = RAIL_H + 6; y < end - 8; y += 9) {
    ctx.beginPath();
    ctx.arc(x, y, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = "rgba(58,50,42,0.8)";
  ctx.fillRect(x - 3, end - 6, 6, 12);
  ctx.fillStyle = "rgba(230,220,200,0.35)";
  ctx.fillRect(x - 3, end - 6, 2, 12);
}

function tick(now: number) {
  if (!running || !surface || !clock) return;
  raf = requestAnimationFrame(tick);
  if (paused) {
    clock.hold(now);
    return;
  }
  clock.tick(now);
  const t = clock.elapsed;
  const { drop, close } = phases(t);
  const { ctx, w, h } = surface;
  const pitch = slotPitch();
  const slatH = SLAT_OPEN_H + (SLAT_CLOSED_H - SLAT_OPEN_H) * close;
  const gapH = Math.max(0, pitch - slatH);
  const visibleBottom = RAIL_H + (h - RAIL_H) * drop;
  const maxSlots = Math.ceil((h - RAIL_H) / pitch) + 2;

  ctx.clearRect(0, 0, w, h);

  // Closing the slats darkens the room; only the gaps still show light.
  if (close > 0.02) {
    const dim = ctx.createLinearGradient(0, 0, 0, h);
    dim.addColorStop(0, `rgba(16,14,12,${close * 0.34})`);
    dim.addColorStop(1, `rgba(16,14,12,${close * 0.58})`);
    ctx.fillStyle = dim;
    ctx.fillRect(0, 0, w, h);
  }

  drawStack(ctx, w, drop);
  drawRail(ctx, w);

  for (let i = 0; i < maxSlots; i++) {
    const sway = (1 - close) * Math.sin(t * 0.9 + hash01(i * 3.71 + 8.3) * 6.28) * 1.1;
    const y = RAIL_H + i * pitch + sway;
    if (y >= visibleBottom) break;
    const drawH = Math.min(slatH, visibleBottom - y);
    if (drawH <= 0) continue;
    drawSlat(ctx, y, drawH, close, i, t, w);
    drawGapShadow(ctx, y + drawH, gapH, close, w);
  }

  // Tapes and the bead chain sit in front of the slats they hold.
  drawTapes(ctx, w, visibleBottom, pitch);
  drawCord(ctx, w, h, drop, visibleBottom);

  // Soft shadow under the descending stack edge.
  if (drop < 0.999) {
    const edge = visibleBottom;
    const shade = ctx.createLinearGradient(0, edge, 0, edge + 18);
    shade.addColorStop(0, "rgba(0,0,0,0.28)");
    shade.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, edge, w, 18);
  }
}

export function startBlinds(el: HTMLCanvasElement) {
  const next = createSurface(el);
  if (!next) return;
  surface = next;
  clock = new SceneClock(performance.now());
  paused = false;
  if (running) return;
  running = true;
  raf = requestAnimationFrame(tick);
}

export function stopBlinds() {
  running = false;
  paused = false;
  cancelAnimationFrame(raf);
  clock = null;
  if (surface) {
    surface.ctx.clearRect(0, 0, surface.w, surface.h);
    releaseCanvas(surface.el);
  }
  surface = null;
}

export function setBlindsPaused(held: boolean) {
  paused = held;
}

export function onBlindsResize() {
  if (!running || !surface) return;
  resizeSurface(surface);
}

export function isBlindsRunning() {
  return running;
}
