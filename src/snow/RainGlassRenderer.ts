/**
 * Condensation on the inside of a windshield.
 *
 * Fog blooms from the rim in mottled patches (two drifting noise octaves),
 * a soft clear viewing area survives in the middle, dew beads condense,
 * slowly grow and merge, and occasional wipe marks briefly clear the glass.
 * Per the domain spec there are no falling rain trails here.
 */
import {
  clamp,
  createSurface,
  dewSprite,
  hash01,
  makeFogNoise,
  ramp,
  rand,
  releaseCanvas,
  resizeSurface,
  SceneClock,
  type SceneSurface,
} from "./sceneUtils";

type Dew = {
  x: number;
  y: number;
  r: number;
  target: number;
  seed: number;
};

type Wipe = {
  x: number;
  y: number;
  rx: number;
  ry: number;
  angle: number;
  born: number;
  life: number;
};

/** Default observation window is 30s, so the fog must be fully developed by then. */
const FOG_SECONDS = 26;
const DEW_MAX = 220;

let surface: SceneSurface | null = null;
let clock: SceneClock | null = null;
let fogCoarse: HTMLCanvasElement | null = null;
let fogFine: HTMLCanvasElement | null = null;
let dews: Dew[] = [];
let wipes: Wipe[] = [];
let nextWipeAt = 6;
let running = false;
let paused = false;
let raf = 0;

function paintFogLayer(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  w: number,
  h: number,
  t: number,
  scale: number,
  driftX: number,
  driftY: number,
  freqX: number,
  freqY: number,
  alpha: number,
) {
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  const dw = w * scale;
  const dh = h * scale;
  const ox = Math.sin(t * freqX) * driftX - (dw - w) / 2;
  const oy = Math.cos(t * freqY) * driftY - (dh - h) / 2;
  ctx.drawImage(img, ox, oy, dw, dh);
  ctx.restore();
}

function paintFog(ctx: CanvasRenderingContext2D, w: number, h: number, g: number, t: number) {
  if (!fogCoarse || !fogFine) return;
  // Uniform milky film first, then the drifting mottling on top of it.
  ctx.fillStyle = `rgba(220,232,242,${0.08 + g * 0.26})`;
  ctx.fillRect(0, 0, w, h);

  // Slight breathing of the whole film — moisture is never perfectly static.
  const breath = 1 + Math.sin(t * 0.55) * 0.035;
  paintFogLayer(ctx, fogCoarse, w, h, t, 1.18, w * 0.035, h * 0.03, 0.045, 0.037, (0.08 + g * 0.32) * breath);
  paintFogLayer(ctx, fogFine, w, h, t, 1.32, w * 0.02, h * 0.022, 0.075, 0.061, (0.03 + g * 0.2) * breath);

  // Glass edges are colder: condensation is always heavier around the rim.
  const vig = ctx.createRadialGradient(
    w * 0.5, h * 0.48, Math.min(w, h) * 0.22,
    w * 0.5, h * 0.48, Math.max(w, h) * 0.76,
  );
  vig.addColorStop(0, "rgba(224,235,244,0)");
  vig.addColorStop(1, `rgba(224,235,244,${0.05 + g * 0.15})`);
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);

  // A soft, slowly drifting clear viewing area, shrinking as the glass fogs up.
  const cx = w * 0.5 + Math.sin(t * 0.11) * w * 0.015;
  const cy = h * 0.46 + Math.cos(t * 0.09) * h * 0.012;
  const radius = Math.max(w, h) * 0.62 * (1 - g * 0.6);
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  const hole = ctx.createRadialGradient(cx, cy, radius * 0.04, cx, cy, radius);
  hole.addColorStop(0, `rgba(0,0,0,${0.3 + g * 0.2})`);
  hole.addColorStop(0.45, `rgba(0,0,0,${0.16 + g * 0.14})`);
  hole.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = hole;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

function spawnDew(w: number, h: number): Dew {
  // Condensation nucleates mostly near the cold edges.
  const edge = Math.random();
  let x = Math.random() * w;
  let y = Math.random() * h;
  if (edge < 0.6) {
    const side = Math.floor(Math.random() * 4);
    if (side === 0) y = Math.random() * h * 0.22;
    else if (side === 1) y = h * (0.78 + Math.random() * 0.22);
    else if (side === 2) x = Math.random() * w * 0.2;
    else x = w * (0.8 + Math.random() * 0.2);
  }
  const big = Math.random() < 0.22;
  return {
    x,
    y,
    r: big ? rand(2.4, 4.6) : rand(0.6, 1.8),
    target: big ? rand(7, 14) : rand(2, 5),
    seed: Math.random() * 1000,
  };
}

/** Area-conserving coalescence of neighbouring beads (grid-bucketed). */
function mergeDews() {
  const cell = 18;
  const buckets = new Map<string, Dew[]>();
  for (const d of dews) {
    const key = `${Math.floor(d.x / cell)},${Math.floor(d.y / cell)}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(d);
    else buckets.set(key, [d]);
  }

  const keep: Dew[] = [];
  const consumed = new Set<Dew>();
  for (const d of dews) {
    if (consumed.has(d)) continue;
    let cur = d;
    const gx = Math.floor(d.x / cell);
    const gy = Math.floor(d.y / cell);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const bucket = buckets.get(`${gx + ox},${gy + oy}`);
        if (!bucket) continue;
        for (const other of bucket) {
          if (other === d || other === cur || consumed.has(other)) continue;
          const dx = other.x - cur.x;
          const dy = other.y - cur.y;
          const reach = (cur.r + other.r) * 0.65;
          if (dx * dx + dy * dy > reach * reach) continue;
          const a1 = cur.r * cur.r;
          const a2 = other.r * other.r;
          cur = {
            x: (cur.x * a1 + other.x * a2) / (a1 + a2),
            y: (cur.y * a1 + other.y * a2) / (a1 + a2),
            r: Math.sqrt(a1 + a2),
            target: Math.max(cur.target, other.target),
            seed: cur.seed,
          };
          consumed.add(other);
        }
      }
    }
    keep.push(cur);
  }
  dews = keep;
}

function syncDews(g: number, w: number, h: number, dt: number) {
  const want = Math.min(DEW_MAX, Math.floor(20 + g * g * 200));
  while (dews.length < want) dews.push(spawnDew(w, h));
  for (const d of dews) {
    const rate = 0.1 + hash01(d.seed) * 0.22;
    d.r = Math.min(14, d.r + (d.target - d.r) * Math.min(1, dt * rate));
  }
  mergeDews();
  while (dews.length < want) dews.push(spawnDew(w, h));
  if (dews.length > want) dews.length = want;
}

function paintDews(ctx: CanvasRenderingContext2D, g: number) {
  ctx.save();
  ctx.globalAlpha = 0.58 + g * 0.38;
  for (const d of dews) {
    const sprite = dewSprite(d.r);
    ctx.drawImage(sprite, d.x - sprite.width / 2, d.y - sprite.height / 2);
  }
  ctx.restore();
}

function updateWipes(t: number, w: number, h: number, g: number) {
  if (t >= nextWipeAt && wipes.length < 3) {
    wipes.push({
      x: rand(w * 0.18, w * 0.82),
      y: rand(h * 0.2, h * 0.8),
      rx: rand(60, 170),
      ry: rand(16, 42),
      angle: rand(-0.38, 0.38),
      born: t,
      life: rand(5.5, 9),
    });
    nextWipeAt = t + rand(6.5, 11) - g * 2;
  }
  wipes = wipes.filter((wp) => t - wp.born < wp.life);
}

/** A wipe clears both fog and beads, then slowly re-fogs. */
function paintWipes(ctx: CanvasRenderingContext2D, t: number) {
  for (const wp of wipes) {
    const age = (t - wp.born) / wp.life;
    if (age < 0 || age > 1) continue;
    const strength = (1 - age) * 0.62;
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.translate(wp.x, wp.y);
    ctx.rotate(wp.angle);
    ctx.scale(wp.rx, wp.ry);
    const grd = ctx.createRadialGradient(0, 0, 0.04, 0, 0, 1);
    grd.addColorStop(0, `rgba(0,0,0,${strength})`);
    grd.addColorStop(0.62, `rgba(0,0,0,${strength * 0.7})`);
    grd.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

/** Thin condensed water line along the frame of the glass. */
function paintRim(ctx: CanvasRenderingContext2D, w: number, h: number, g: number) {
  const band = 2 + g * 5;
  const a = 0.08 + g * 0.2;
  const top = ctx.createLinearGradient(0, 0, 0, band);
  top.addColorStop(0, `rgba(236,245,252,${a})`);
  top.addColorStop(1, "rgba(236,245,252,0)");
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, w, band);
  const bottom = ctx.createLinearGradient(0, h - band, 0, h);
  bottom.addColorStop(0, "rgba(214,232,244,0)");
  bottom.addColorStop(1, `rgba(214,232,244,${a})`);
  ctx.fillStyle = bottom;
  ctx.fillRect(0, h - band, w, band);
}

function tick(now: number) {
  if (!running || !surface || !clock || !fogCoarse || !fogFine) return;
  raf = requestAnimationFrame(tick);
  if (paused) {
    clock.hold(now);
    return;
  }
  const dt = clock.tick(now);
  const t = clock.elapsed;
  const g = ramp(t, FOG_SECONDS);
  const { ctx, w, h } = surface;

  ctx.clearRect(0, 0, w, h);
  paintFog(ctx, w, h, g, t);
  syncDews(g, w, h, dt);
  paintDews(ctx, g);
  updateWipes(t, w, h, g);
  paintWipes(ctx, t);
  paintRim(ctx, w, h, g);
}

export function startRainGlass(el: HTMLCanvasElement) {
  const next = createSurface(el);
  if (!next) return;
  surface = next;
  clock = new SceneClock(performance.now());
  fogCoarse = makeFogNoise(1.7, 44, 26, 7, 0.36);
  fogFine = makeFogNoise(9.4, 96, 56, 4, 0.43);
  dews = [];
  wipes = [];
  nextWipeAt = 6;
  paused = false;
  if (running) return;
  running = true;
  raf = requestAnimationFrame(tick);
}

export function stopRainGlass() {
  running = false;
  paused = false;
  cancelAnimationFrame(raf);
  dews = [];
  wipes = [];
  fogCoarse = null;
  fogFine = null;
  clock = null;
  if (surface) {
    surface.ctx.clearRect(0, 0, surface.w, surface.h);
    releaseCanvas(surface.el);
  }
  surface = null;
}

export function setRainGlassPaused(held: boolean) {
  paused = held;
}

export function onRainGlassResize() {
  if (!running || !surface) return;
  const oldW = surface.w;
  const oldH = surface.h;
  resizeSurface(surface);
  const sx = surface.w / Math.max(1, oldW);
  const sy = surface.h / Math.max(1, oldH);
  for (const d of dews) {
    d.x *= sx;
    d.y *= sy;
  }
  for (const wp of wipes) {
    wp.x *= sx;
    wp.y *= sy;
    wp.rx *= sx;
    wp.ry *= sy;
  }
}

export function isRainGlassRunning() {
  return running;
}
