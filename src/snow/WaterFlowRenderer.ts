/**
 * A water curtain running down the glass from the top edge.
 *
 * A continuous film feeds the streams; each stream is a meandering ribbon that
 * widens and narrows along its length, carries a refracting bright core and
 * downward-travelling wave highlights, occasionally splits, and lands in a
 * rippling pool with splash and mist. Streams grow from thin to thick and from
 * few to many over the observation window.
 */
import {
  clamp,
  createSurface,
  hash01,
  mix,
  ramp,
  rand,
  releaseCanvas,
  resizeSurface,
  SceneClock,
  type SceneSurface,
} from "./sceneUtils";

type Stream = {
  x: number;
  baseW: number;
  speed: number;
  phase: number;
  wobble: number;
  wobble2: number;
  seed: number;
  reach: number;
  bright: number;
};

type Splash = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  age: number;
  life: number;
};

type Ripple = { x: number; r: number; age: number; life: number };

type Mist = { x: number; y: number; vy: number; r: number; age: number; life: number };

const RAMP_SECONDS = 26;

let surface: SceneSurface | null = null;
let clock: SceneClock | null = null;
let streams: Stream[] = [];
let splashes: Splash[] = [];
let ripples: Ripple[] = [];
let mist: Mist[] = [];
let running = false;
let paused = false;
let raf = 0;

function area(): number {
  return Math.max(1, (surface?.w ?? 1) * (surface?.h ?? 1));
}

function targetCount(g: number): number {
  const light = clamp(area() / 90000, 6, 30);
  const heavy = clamp(area() / 28000, 22, 96);
  return Math.floor(mix(light, heavy, g));
}

function spawn(g: number, w: number, initial: boolean): Stream {
  return {
    x: Math.random() * w,
    baseW: 1.2 + g * 16 + Math.random() * 6,
    speed: rand(90, 210) + g * 70,
    phase: Math.random() * Math.PI * 2,
    wobble: rand(1.5, 5) * (0.6 + g),
    wobble2: rand(0.2, 1.1),
    seed: Math.random() * 1000,
    reach: initial ? rand(0.65, 1) : rand(0.18, 0.5),
    bright: rand(0.7, 1.15),
  };
}

type Sample = { x: number; y: number; hw: number };

function sampleStream(s: Stream, y: number, t: number, g: number, bottom: number): Sample {
  const cx =
    s.x +
    Math.sin(y * 0.011 + s.phase) * s.wobble +
    Math.sin(y * 0.029 + s.phase * 1.7) * s.wobble2 +
    Math.sin(y * 0.0045 + s.phase * 0.6) * s.wobble * 1.4;
  const taper = 0.72 + 0.34 * Math.sin(y * 0.017 + s.seed);
  const pulse = 0.85 + 0.25 * Math.sin(y * 0.008 - t * 3 + s.phase);
  let hw = Math.max(0.35, s.baseW * taper * pulse * (0.4 + g * 0.6)) * 0.5;
  // A stream that has not reached the pool tapers off instead of ending flat.
  const fade = bottom - y;
  if (fade < 36) hw *= Math.max(0.06, fade / 36);
  return { x: cx, y, hw };
}

function drawStream(ctx: CanvasRenderingContext2D, s: Stream, t: number, g: number, h: number) {
  const bottom = Math.min(h + 30, s.reach * h + 24);
  const step = 16;
  const pts: Sample[] = [];
  for (let y = 0; y <= bottom; y += step) pts.push(sampleStream(s, y, t, g, bottom));
  if (pts[pts.length - 1].y < bottom) pts.push(sampleStream(s, bottom, t, g, bottom));
  if (pts.length < 2) return;

  // Cross-section: dark refracting edges, bright translucent core.
  const span = Math.max(2, s.baseW * 0.62);
  const grd = ctx.createLinearGradient(s.x - span, 0, s.x + span, 0);
  grd.addColorStop(0, "rgba(86,134,176,0)");
  grd.addColorStop(0.16, `rgba(120,176,216,${0.09 + g * 0.13})`);
  grd.addColorStop(0.4, `rgba(196,228,247,${0.16 + g * 0.2})`);
  grd.addColorStop(0.5, `rgba(246,253,255,${0.2 + g * 0.28})`);
  grd.addColorStop(0.6, `rgba(196,228,247,${0.16 + g * 0.2})`);
  grd.addColorStop(0.84, `rgba(120,176,216,${0.09 + g * 0.13})`);
  grd.addColorStop(1, "rgba(86,134,176,0)");

  ctx.beginPath();
  ctx.moveTo(pts[0].x - pts[0].hw, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x - pts[i].hw, pts[i].y);
  for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(pts[i].x + pts[i].hw, pts[i].y);
  ctx.closePath();
  ctx.fillStyle = grd;
  ctx.fill();

  // Bright core running the whole length.
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.strokeStyle = `rgba(248,253,255,${0.05 + g * 0.13})`;
  ctx.lineWidth = Math.max(0.6, s.baseW * 0.28);
  ctx.stroke();

  // Wave highlights travelling downward with the flow.
  const flow = ((t * s.speed * 0.85 + s.seed * 37) % (h + 160)) - 80;
  for (let k = 0; k < 2; k++) {
    const y = flow + k * h * 0.55;
    if (y < 0 || y > bottom) continue;
    const idx = clamp(Math.round(y / step), 0, pts.length - 1);
    const p = pts[idx];
    const radius = Math.max(3, s.baseW * 1.6);
    const rg = ctx.createRadialGradient(p.x, y, 0, p.x, y, radius);
    rg.addColorStop(0, `rgba(255,255,255,${(0.1 + g * 0.2) * s.bright})`);
    rg.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.ellipse(p.x, y, Math.max(2, s.baseW * 1.3), Math.max(6, s.baseW * 2.4), 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Some streams peel off a thinner branch lower down.
  if (hash01(s.seed) > 0.72 && s.reach > 0.55) {
    const startY = h * 0.42;
    const dir = hash01(s.seed * 3.1) > 0.5 ? 1 : -1;
    ctx.beginPath();
    for (let y = startY, first = true; y <= bottom; y += 18) {
      const cx =
        s.x +
        Math.sin(y * 0.011 + s.phase) * s.wobble +
        (y - startY) * 0.06 * dir;
      if (first) {
        ctx.moveTo(cx, y);
        first = false;
      } else ctx.lineTo(cx, y);
    }
    ctx.strokeStyle = `rgba(226,242,252,${0.08 + g * 0.18})`;
    ctx.lineWidth = Math.max(0.6, s.baseW * 0.38);
    ctx.stroke();
  }
}

/** The uneven sheet of water feeding the streams along the top edge. */
function paintTopFilm(ctx: CanvasRenderingContext2D, w: number, g: number, t: number) {
  const depth = 8 + g * 20;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w, 0);
  for (let x = w; x >= 0; x -= 8) {
    const y = depth + Math.sin(x * 0.021 + t * 1.1) * 3 + Math.sin(x * 0.007 - t * 0.7) * 4 + Math.sin(x * 0.05) * 1.5;
    ctx.lineTo(x, Math.max(2, y));
  }
  ctx.closePath();
  const grd = ctx.createLinearGradient(0, 0, 0, depth * 1.5);
  grd.addColorStop(0, `rgba(232,246,255,${0.18 + g * 0.3})`);
  grd.addColorStop(0.6, `rgba(150,200,232,${0.1 + g * 0.2})`);
  grd.addColorStop(1, "rgba(110,170,210,0)");
  ctx.fillStyle = grd;
  ctx.fill();
  ctx.strokeStyle = `rgba(248,253,255,${0.12 + g * 0.24})`;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
}

function spawnSplash(x: number, h: number) {
  const count = 2 + Math.floor(Math.random() * 3);
  for (let i = 0; i < count; i++) {
    splashes.push({
      x: x + rand(-8, 8),
      y: h - rand(0, 8),
      vx: rand(-55, 55),
      vy: rand(-150, -45),
      r: rand(0.7, 2.2),
      age: 0,
      life: rand(0.35, 0.85),
    });
  }
  ripples.push({ x, r: 1, age: 0, life: rand(0.7, 1.4) });
  if (ripples.length > 22) ripples.shift();
}

function updateEffects(dt: number, w: number, h: number, g: number) {
  if (Math.random() < dt * (0.8 + g * 6)) spawnSplash(Math.random() * w, h);
  if (mist.length < 60 && Math.random() < dt * (3 + g * 12)) {
    mist.push({
      x: Math.random() * w,
      y: rand(0, h * 0.08),
      vy: rand(8, 32),
      r: rand(0.6, 1.8),
      age: 0,
      life: rand(1.2, 3),
    });
  }

  for (const s of splashes) {
    s.age += dt;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.vy += 340 * dt;
  }
  splashes = splashes.filter((s) => s.age < s.life && s.y < h + 10);
  for (const rp of ripples) {
    rp.age += dt;
    rp.r = 1 + rp.age * 95;
  }
  ripples = ripples.filter((rp) => rp.age < rp.life);
  for (const m of mist) {
    m.age += dt;
    m.y += m.vy * dt;
  }
  mist = mist.filter((m) => m.age < m.life && m.y < h * 0.35);
}

function paintBottom(ctx: CanvasRenderingContext2D, w: number, h: number, g: number, t: number) {
  const puddle = ctx.createLinearGradient(0, h * (0.86 - g * 0.06), 0, h);
  puddle.addColorStop(0, "rgba(84,140,184,0)");
  puddle.addColorStop(1, `rgba(74,128,172,${0.08 + g * 0.24})`);
  ctx.fillStyle = puddle;
  ctx.fillRect(0, h * 0.8, w, h * 0.2);

  for (let k = 0; k < 3; k++) {
    const baseY = h - 6 - k * 7;
    ctx.strokeStyle = `rgba(220,240,255,${(0.06 + g * 0.12) * (1 - k * 0.25)})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 10) {
      const y = baseY + Math.sin(x * 0.018 + t * (1.6 + k * 0.4) + k) * 1.8;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  for (const rp of ripples) {
    ctx.strokeStyle = `rgba(226,242,255,${(1 - rp.age / rp.life) * 0.4})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(rp.x, h - 2, rp.r, Math.max(1, rp.r * 0.2), 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  for (const s of splashes) {
    ctx.fillStyle = `rgba(240,250,255,${(1 - s.age / s.life) * 0.85})`;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const m of mist) {
    ctx.fillStyle = `rgba(226,242,252,${(1 - m.age / m.life) * 0.35})`;
    ctx.beginPath();
    ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function tick(now: number) {
  if (!running || !surface || !clock) return;
  raf = requestAnimationFrame(tick);
  if (paused) {
    clock.hold(now);
    return;
  }
  const dt = clock.tick(now);
  const t = clock.elapsed;
  const g = ramp(t, RAMP_SECONDS);
  const { ctx, w, h } = surface;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = `rgba(32,54,76,${0.02 + g * 0.08})`;
  ctx.fillRect(0, 0, w, h);

  const target = targetCount(g);
  while (streams.length < target) streams.push(spawn(g, w, false));
  if (streams.length > target) streams.length = target;

  for (const s of streams) {
    s.reach = Math.min(1, s.reach + dt * (0.06 + (s.speed / h) * 0.4));
    s.phase += dt * (0.6 + s.speed / 260);
    drawStream(ctx, s, t, g, h);
  }
  paintTopFilm(ctx, w, g, t);
  updateEffects(dt, w, h, g);
  paintBottom(ctx, w, h, g, t);
}

export function startWaterFlow(el: HTMLCanvasElement) {
  const next = createSurface(el);
  if (!next) return;
  surface = next;
  clock = new SceneClock(performance.now());
  streams = [];
  splashes = [];
  ripples = [];
  mist = [];
  for (let i = 0, n = targetCount(0); i < n; i++) streams.push(spawn(0, next.w, true));
  paused = false;
  if (running) return;
  running = true;
  raf = requestAnimationFrame(tick);
}

export function stopWaterFlow() {
  running = false;
  paused = false;
  cancelAnimationFrame(raf);
  streams = [];
  splashes = [];
  ripples = [];
  mist = [];
  clock = null;
  if (surface) {
    surface.ctx.clearRect(0, 0, surface.w, surface.h);
    releaseCanvas(surface.el);
  }
  surface = null;
}

export function setWaterFlowPaused(held: boolean) {
  paused = held;
}

export function onWaterFlowResize() {
  if (!running || !surface) return;
  const oldW = surface.w;
  const oldH = surface.h;
  resizeSurface(surface);
  const sx = surface.w / Math.max(1, oldW);
  const sy = surface.h / Math.max(1, oldH);
  for (const s of streams) s.x *= sx;
  for (const s of splashes) {
    s.x *= sx;
    s.y *= sy;
  }
  for (const rp of ripples) rp.x *= sx;
  for (const m of mist) {
    m.x *= sx;
    m.y *= sy;
  }
}

export function isWaterFlowRunning() {
  return running;
}
