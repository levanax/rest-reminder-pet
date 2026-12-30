/**
 * Shared toolkit for the non-snow reminder scenes.
 *
 * The snow scene has its own (physical) renderer; the glass / blinds / water
 * scenes share canvas sizing, active-time bookkeeping and reusable sprites here.
 */

export type SceneSurface = {
  el: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  dpr: number;
};

export function createSurface(el: HTMLCanvasElement): SceneSurface | null {
  const ctx = el.getContext("2d", { alpha: true });
  if (!ctx) return null;
  const surface: SceneSurface = { el, ctx, w: 0, h: 0, dpr: 1 };
  resizeSurface(surface);
  return surface;
}

export function resizeSurface(s: SceneSurface): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  s.dpr = dpr;
  s.w = window.innerWidth;
  s.h = window.innerHeight;
  s.el.width = Math.max(1, Math.floor(s.w * dpr));
  s.el.height = Math.max(1, Math.floor(s.h * dpr));
  s.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/** Drop the fullscreen backing store after a scene stops. */
export function releaseCanvas(el: HTMLCanvasElement): void {
  el.width = 1;
  el.height = 1;
}

/**
 * Active seconds only. While a session is held we call `hold()` and never
 * `tick()`, so a paused scene resumes exactly where it left off instead of
 * jumping forward by however long the pause lasted.
 */
export class SceneClock {
  elapsed = 0;
  private last: number;

  constructor(now: number) {
    this.last = now;
  }

  tick(now: number): number {
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.elapsed += dt;
    return dt;
  }

  hold(now: number): void {
    this.last = now;
  }
}

export const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

export function smoothstep(v: number): number {
  const t = clamp(v, 0, 1);
  return t * t * (3 - 2 * t);
}

export const rand = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);

/** Deterministic 0..1 jitter from an integer, stable across frames and resizes. */
export function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Ramp from 0 to 1 over `seconds` of active time. */
export function ramp(activeSeconds: number, seconds: number): number {
  return smoothstep(activeSeconds / seconds);
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/* ------------------------------------------------------------------ noise */

function valueGrid(cols: number, rows: number, seed: number): Float32Array {
  const g = new Float32Array(cols * rows);
  for (let i = 0; i < g.length; i++) {
    const x = Math.sin((i + seed) * 12.9898) * 43758.5453;
    g[i] = x - Math.floor(x);
  }
  return g;
}

type NoiseGrid = { cols: number; rows: number; data: Float32Array };

/** Bilinear sample with wrapped indices so the tile repeats seamlessly. */
function sampleGrid(grid: NoiseGrid, fx: number, fy: number): number {
  const { cols, rows, data } = grid;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const at = (x: number, y: number): number =>
    data[(((y % rows) + rows) % rows) * cols + (((x % cols) + cols) % cols)];
  const a = at(x0, y0);
  const b = at(x0 + 1, y0);
  const c = at(x0, y0 + 1);
  const d = at(x0 + 1, y0 + 1);
  const top = a + (b - a) * sx;
  const bottom = c + (d - c) * sx;
  return top + (bottom - top) * sy;
}

/**
 * Tileable fractal value noise turned into a milky fog mask. Only the upper
 * part of the value range is opaque, so clear valleys stay see-through —
 * this is what makes condensation look mottled rather than like a white sheet.
 */
export function makeFogNoise(
  seed: number,
  cols = 48,
  rows = 28,
  cell = 6,
  threshold = 0.38,
): HTMLCanvasElement {
  const cw = cols * cell;
  const ch = rows * cell;
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const g = canvas.getContext("2d")!;
  const img = g.createImageData(cw, ch);
  const data = img.data;
  const grids: NoiseGrid[] = [
    { cols, rows, data: valueGrid(cols, rows, seed) },
    { cols: cols * 2, rows: rows * 2, data: valueGrid(cols * 2, rows * 2, seed + 7.3) },
    { cols: cols * 4, rows: rows * 4, data: valueGrid(cols * 4, rows * 4, seed + 19.1) },
  ];

  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      let v = 0;
      let amp = 0.56;
      let total = 0;
      for (const grid of grids) {
        v += sampleGrid(grid, (x / cw) * grid.cols, (y / ch) * grid.rows) * amp;
        total += amp;
        amp *= 0.5;
      }
      v /= total;
      const a = smoothstep((v - threshold) / (1 - threshold));
      const i = (y * cw + x) * 4;
      data[i] = 214;
      data[i + 1] = 224;
      data[i + 2] = 233;
      // Even the valleys carry a thin film — condensation is never perfectly clear.
      data[i + 3] = Math.floor((0.18 + a * 0.82) * 235);
    }
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

/* ------------------------------------------------------------- dew sprites */

/**
 * A refracting water bead: dark contact rim, cool inverted body, upper
 * specular arc, lower caustic and a pin highlight. Far more convincing than a
 * flat white dot on transparent glass.
 */
function makeDewSprite(r: number): HTMLCanvasElement {
  const pad = Math.ceil(r * 2.2) + 3;
  const canvas = document.createElement("canvas");
  canvas.width = pad * 2;
  canvas.height = pad * 2;
  const g = canvas.getContext("2d")!;
  g.translate(pad, pad);

  const rim = g.createRadialGradient(0, r * 0.18, r * 0.55, 0, r * 0.1, r * 1.2);
  rim.addColorStop(0, "rgba(40,62,80,0)");
  rim.addColorStop(0.72, "rgba(34,56,74,0.22)");
  rim.addColorStop(1, "rgba(30,48,64,0)");
  g.fillStyle = rim;
  g.beginPath();
  g.arc(0, r * 0.08, r * 1.2, 0, Math.PI * 2);
  g.fill();

  const body = g.createRadialGradient(-r * 0.35, -r * 0.42, r * 0.05, 0, 0, r);
  body.addColorStop(0, "rgba(255,255,255,0.92)");
  body.addColorStop(0.28, "rgba(232,242,250,0.62)");
  body.addColorStop(0.7, "rgba(168,192,212,0.30)");
  body.addColorStop(1, "rgba(96,128,156,0.10)");
  g.fillStyle = body;
  g.beginPath();
  g.ellipse(0, 0, r * 0.94, r, 0, 0, Math.PI * 2);
  g.fill();

  g.strokeStyle = "rgba(255,255,255,0.85)";
  g.lineWidth = Math.max(0.7, r * 0.16);
  g.lineCap = "round";
  g.beginPath();
  g.arc(0, 0, r * 0.78, Math.PI * 1.08, Math.PI * 1.72);
  g.stroke();

  g.strokeStyle = "rgba(220,240,255,0.5)";
  g.lineWidth = Math.max(0.6, r * 0.1);
  g.beginPath();
  g.arc(0, 0, r * 0.8, Math.PI * 0.2, Math.PI * 0.72);
  g.stroke();

  g.fillStyle = "rgba(255,255,255,0.9)";
  g.beginPath();
  g.ellipse(-r * 0.32, -r * 0.38, Math.max(0.5, r * 0.17), Math.max(0.4, r * 0.11), -0.5, 0, Math.PI * 2);
  g.fill();
  return canvas;
}

const dewCache = new Map<number, HTMLCanvasElement>();

/** Cached in 0.5px steps so a few hundred beads stay cheap to draw. */
export function dewSprite(r: number): HTMLCanvasElement {
  const key = Math.max(0.5, Math.round(r * 2) / 2);
  let sprite = dewCache.get(key);
  if (!sprite) {
    sprite = makeDewSprite(key);
    dewCache.set(key, sprite);
  }
  return sprite;
}

/** Create an offscreen layer in CSS-pixel coordinates with the same DPR. */
export function makeLayer(w: number, h: number, dpr: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(w * dpr));
  canvas.height = Math.max(1, Math.floor(h * dpr));
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return canvas;
}
