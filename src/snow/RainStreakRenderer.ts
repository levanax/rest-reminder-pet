/**
 * Rain running down a window pane.
 *
 * A field of capillary beads clings to the glass. Drops are pinned by surface
 * tension, collect mass, then break free and accelerate down a meandering path,
 * swallowing beads and other drops on the way. They leave wet trails that
 * slowly evaporate, and splash into the water line at the bottom.
 */
import {
  clamp,
  createSurface,
  dewSprite,
  makeLayer,
  mix,
  ramp,
  rand,
  releaseCanvas,
  resizeSurface,
  SceneClock,
  type SceneSurface,
} from "./sceneUtils";

type Bead = {
  x: number;
  y: number;
  r: number;
  hidden: boolean;
  rehydrate: number;
};

type Runner = {
  x: number;
  y: number;
  r: number;
  mass: number;
  vy: number;
  stuck: boolean;
  hold: number;
  phase: number;
  wobble: number;
  lean: number;
  prevX: number;
  prevY: number;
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

/** Must be fully developed within the default 30s observation window. */
const RAMP_SECONDS = 28;

let surface: SceneSurface | null = null;
let clock: SceneClock | null = null;
let trail: HTMLCanvasElement | null = null;
let trailCtx: CanvasRenderingContext2D | null = null;
let beads: Bead[] = [];
let runners: Runner[] = [];
let splashes: Splash[] = [];
let ripples: Ripple[] = [];
let running = false;
let paused = false;
let raf = 0;

function area(): number {
  return Math.max(1, (surface?.w ?? 1) * (surface?.h ?? 1));
}

function density(): number {
  return clamp(area() / 960000, 0.45, 1.8);
}

function beadTarget(): number {
  return Math.floor(clamp(area() / 1800, 140, 620));
}

function runnerTarget(g: number): number {
  return Math.floor(mix(9, 32, g) * density());
}

function spawnBead(w: number, h: number): Bead {
  const big = Math.random() < 0.08;
  return {
    x: Math.random() * w,
    y: Math.random() * h,
    r: big ? rand(2.4, 4.2) : rand(0.5, 2.2),
    hidden: false,
    rehydrate: 0,
  };
}

function spawnRunner(g: number, w: number, h: number, initial: boolean): Runner {
  const big = Math.random() < 0.34 + g * 0.46;
  const r = big ? rand(3.2, 6.4) : rand(1.2, 2.6);
  const x = Math.random() * w;
  const y = initial ? rand(-h * 0.15, h * 0.95) : rand(-h * 0.12, -4);
  return {
    x,
    y,
    r,
    mass: r * r,
    vy: big ? rand(40, 90) : rand(10, 30),
    stuck: !big && Math.random() < 0.7,
    hold: rand(0.15, 2.2),
    phase: Math.random() * Math.PI * 2,
    wobble: rand(0.5, 2.2),
    lean: rand(-0.45, 0.45),
    prevX: x,
    prevY: y,
  };
}

/** Returns true when the drop has run off the bottom edge. */
function advanceRunner(r: Runner, dt: number, g: number, w: number, h: number): boolean {
  r.prevX = r.x;
  r.prevY = r.y;

  if (r.stuck) {
    r.hold -= dt;
    r.r = Math.min(11, r.r + dt * 0.45 * (0.5 + g));
    r.mass = r.r * r.r;
    if (r.hold <= 0 && r.r >= 2.2) {
      r.stuck = false;
      r.vy = Math.max(r.vy, 35 + r.r * 6);
    }
    return false;
  }

  // Drops on glass creep rather than free-fall; they should stay visible long
  // enough to read as a bead dragging a wet tail, not as a falling streak.
  const accel = 32 + r.mass * 0.45 + g * 24;
  r.vy = Math.min(230, r.vy + accel * dt);
  r.y += r.vy * dt;
  // Surface tension + microscopic dirt make the path wander, never dead straight.
  r.x += (Math.sin(r.y * 0.021 + r.phase) * r.wobble * 5 + r.lean * 4) * dt;
  if (r.x < -20) r.x = w + 20;
  if (r.x > w + 20) r.x = -20;

  // Drops occasionally catch on the glass, so trails break up but still read
  // as one continuous wet line rather than a string of dots.
  if (Math.random() < dt * 0.3) {
    r.stuck = true;
    r.hold = rand(0.05, 0.3);
    r.vy *= 0.35;
  }
  return r.y - r.r * 3 > h + 20;
}

function paintTrailSegment(r: Runner) {
  // Only fat drops leave a visible wet track; fine drizzle just beads up.
  if (!trailCtx || r.stuck || r.r < 2.6) return;
  const a = clamp((r.r - 2.4) * 0.016, 0, 0.075);
  trailCtx.save();
  trailCtx.lineCap = "round";
  trailCtx.strokeStyle = `rgba(212,232,248,${a})`;
  trailCtx.lineWidth = Math.max(1, r.r * 0.55);
  trailCtx.beginPath();
  trailCtx.moveTo(r.prevX, r.prevY);
  trailCtx.lineTo(r.x, r.y);
  trailCtx.stroke();
  trailCtx.strokeStyle = `rgba(245,252,255,${a * 0.45})`;
  trailCtx.lineWidth = Math.max(0.4, r.r * 0.2);
  trailCtx.beginPath();
  trailCtx.moveTo(r.prevX, r.prevY);
  trailCtx.lineTo(r.x, r.y);
  trailCtx.stroke();
  trailCtx.restore();
}

/** A running drop sweeps up beads it passes; the bead re-condenses later. */
function absorbBeads() {
  const cell = 26;
  const buckets = new Map<string, Bead[]>();
  for (const b of beads) {
    if (b.hidden) continue;
    const key = `${Math.floor(b.x / cell)},${Math.floor(b.y / cell)}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(b);
    else buckets.set(key, [b]);
  }
  for (const r of runners) {
    if (r.stuck) continue;
    const gx = Math.floor(r.x / cell);
    const gy = Math.floor(r.y / cell);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const bucket = buckets.get(`${gx + ox},${gy + oy}`);
        if (!bucket) continue;
        for (const b of bucket) {
          const dx = b.x - r.x;
          const dy = b.y - r.y;
          const reach = r.r + b.r + 2;
          if (dx * dx + dy * dy > reach * reach) continue;
          r.mass += b.r * b.r * 0.45;
          r.r = Math.min(12, Math.sqrt(r.mass));
          b.hidden = true;
          b.rehydrate = rand(3.5, 11);
        }
      }
    }
  }
}

/** A faster drop catching a slower one merges into a fatter, faster drop. */
function mergeRunners() {
  const cell = 24;
  const buckets = new Map<number, Runner[]>();
  for (const r of runners) {
    const key = Math.floor(r.x / cell);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(r);
    else buckets.set(key, [r]);
  }
  const removed = new Set<Runner>();
  for (const r of runners) {
    if (removed.has(r)) continue;
    const gx = Math.floor(r.x / cell);
    for (let k = -1; k <= 1; k++) {
      const bucket = buckets.get(gx + k);
      if (!bucket) continue;
      for (const o of bucket) {
        if (o === r || removed.has(o)) continue;
        if (Math.abs(o.x - r.x) > r.r + o.r) continue;
        if (Math.abs(o.y - r.y) > r.r + o.r) continue;
        const lower = r.y >= o.y ? r : o;
        const upper = lower === r ? o : r;
        lower.mass += upper.mass * 0.75;
        lower.r = Math.min(13, Math.sqrt(lower.mass));
        lower.vy = Math.max(lower.vy, upper.vy);
        removed.add(upper);
        if (upper === r) break;
      }
      if (removed.has(r)) break;
    }
  }
  if (removed.size) runners = runners.filter((r) => !removed.has(r));
}

function spawnSplash(x: number, h: number) {
  const count = 2 + Math.floor(Math.random() * 4);
  for (let i = 0; i < count; i++) {
    splashes.push({
      x: x + rand(-6, 6),
      y: h - rand(0, 6),
      vx: rand(-45, 45),
      vy: rand(-120, -35),
      r: rand(0.7, 2),
      age: 0,
      life: rand(0.35, 0.8),
    });
  }
  ripples.push({ x, r: 1, age: 0, life: rand(0.7, 1.3) });
  if (ripples.length > 24) ripples.shift();
}

function updateEffects(dt: number, h: number) {
  for (const s of splashes) {
    s.age += dt;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.vy += 320 * dt;
  }
  splashes = splashes.filter((s) => s.age < s.life && s.y < h + 10);
  for (const rp of ripples) {
    rp.age += dt;
    rp.r = 1 + rp.age * 90;
  }
  ripples = ripples.filter((rp) => rp.age < rp.life);
}

function paintRunner(ctx: CanvasRenderingContext2D, r: Runner, g: number) {
  const tailLen = r.r * 3.2 + r.vy * 0.11;
  const tail = ctx.createLinearGradient(0, r.y - tailLen, 0, r.y);
  tail.addColorStop(0, "rgba(190,216,234,0)");
  tail.addColorStop(1, `rgba(216,236,250,${clamp(0.16 + r.r * 0.05, 0, 0.6)})`);
  ctx.fillStyle = tail;
  ctx.beginPath();
  ctx.moveTo(r.x - r.r * 0.2, r.y - tailLen);
  ctx.lineTo(r.x + r.r * 0.2, r.y - tailLen);
  ctx.lineTo(r.x + r.r * 0.72, r.y);
  ctx.lineTo(r.x - r.r * 0.72, r.y);
  ctx.closePath();
  ctx.fill();

  const sprite = dewSprite(r.r);
  ctx.save();
  ctx.translate(r.x, r.y);
  ctx.scale(1, 1.18);
  ctx.globalAlpha = 0.72 + g * 0.25;
  ctx.drawImage(sprite, -sprite.width / 2, -sprite.height / 2);
  ctx.restore();
}

function paintBottom(ctx: CanvasRenderingContext2D, w: number, h: number, g: number, t: number) {
  const puddle = ctx.createLinearGradient(0, h * (0.93 - g * 0.03), 0, h);
  puddle.addColorStop(0, "rgba(120,170,205,0)");
  puddle.addColorStop(1, `rgba(120,170,205,${0.05 + g * 0.16})`);
  ctx.fillStyle = puddle;
  ctx.fillRect(0, h * 0.9, w, h * 0.1);

  for (const rp of ripples) {
    const a = (1 - rp.age / rp.life) * 0.35;
    ctx.strokeStyle = `rgba(226,242,255,${a})`;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.ellipse(rp.x, h - 2, rp.r, Math.max(1, rp.r * 0.18), 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.strokeStyle = `rgba(230,245,255,${0.1 + g * 0.18})`;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let x = 0; x <= w; x += 8) {
    const y = h - 1.5 - Math.sin(x * 0.03 + t * 2.2) * 1.2 - Math.sin(x * 0.011 - t * 1.4) * 1.6;
    if (x === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  for (const s of splashes) {
    ctx.fillStyle = `rgba(240,250,255,${(1 - s.age / s.life) * 0.8})`;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function tick(now: number) {
  if (!running || !surface || !clock || !trail || !trailCtx) return;
  raf = requestAnimationFrame(tick);
  if (paused) {
    clock.hold(now);
    return;
  }
  const dt = clock.tick(now);
  const t = clock.elapsed;
  const g = ramp(t, RAMP_SECONDS);
  const { ctx, w, h } = surface;

  // Wet trails evaporate instead of persisting forever.
  trailCtx.save();
  trailCtx.globalCompositeOperation = "destination-out";
  trailCtx.fillStyle = "rgba(0,0,0,0.038)";
  trailCtx.fillRect(0, 0, w, h);
  trailCtx.restore();

  const bt = beadTarget();
  while (beads.length < bt) beads.push(spawnBead(w, h));
  if (beads.length > bt) beads.length = bt;
  const rt = runnerTarget(g);
  while (runners.length < rt) runners.push(spawnRunner(g, w, h, true));
  if (runners.length > rt) runners.length = rt;

  for (const b of beads) {
    if (!b.hidden) continue;
    b.rehydrate -= dt;
    if (b.rehydrate <= 0) {
      b.hidden = false;
      b.r = rand(0.5, 2.2);
      b.x = Math.random() * w;
      b.y = Math.random() * h;
    }
  }

  for (let i = runners.length - 1; i >= 0; i--) {
    const r = runners[i];
    const ranOff = advanceRunner(r, dt, g, w, h);
    paintTrailSegment(r);
    if (ranOff) {
      spawnSplash(r.x, h);
      runners.splice(i, 1);
      runners.push(spawnRunner(g, w, h, false));
    }
  }

  absorbBeads();
  mergeRunners();
  updateEffects(dt, h);

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = `rgba(38,56,74,${0.04 + g * 0.07})`;
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(trail, 0, 0, w, h);

  ctx.save();
  ctx.globalAlpha = 0.42 + g * 0.2;
  for (const b of beads) {
    if (b.hidden) continue;
    const sprite = dewSprite(b.r);
    ctx.drawImage(sprite, b.x - sprite.width / 2, b.y - sprite.height / 2);
  }
  ctx.restore();

  for (const r of runners) paintRunner(ctx, r, g);
  paintBottom(ctx, w, h, g, t);
}

function buildTrail(w: number, h: number, dpr: number) {
  trail = makeLayer(w, h, dpr);
  trailCtx = trail.getContext("2d");
  if (trailCtx) trailCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

export function startRainStreak(el: HTMLCanvasElement) {
  const next = createSurface(el);
  if (!next) return;
  surface = next;
  clock = new SceneClock(performance.now());
  buildTrail(next.w, next.h, next.dpr);
  beads = [];
  runners = [];
  splashes = [];
  ripples = [];
  const g = 0;
  for (let i = 0, n = beadTarget(); i < n; i++) beads.push(spawnBead(next.w, next.h));
  for (let i = 0, n = runnerTarget(g); i < n; i++) runners.push(spawnRunner(g, next.w, next.h, true));
  paused = false;
  if (running) return;
  running = true;
  raf = requestAnimationFrame(tick);
}

export function stopRainStreak() {
  running = false;
  paused = false;
  cancelAnimationFrame(raf);
  beads = [];
  runners = [];
  splashes = [];
  ripples = [];
  trail = null;
  trailCtx = null;
  clock = null;
  if (surface) {
    surface.ctx.clearRect(0, 0, surface.w, surface.h);
    releaseCanvas(surface.el);
  }
  surface = null;
}

export function setRainStreakPaused(held: boolean) {
  paused = held;
}

export function onRainStreakResize() {
  if (!running || !surface) return;
  const oldW = surface.w;
  const oldH = surface.h;
  resizeSurface(surface);
  const sx = surface.w / Math.max(1, oldW);
  const sy = surface.h / Math.max(1, oldH);
  for (const b of beads) {
    b.x *= sx;
    b.y *= sy;
  }
  for (const r of runners) {
    r.x *= sx;
    r.y *= sy;
    r.prevX *= sx;
    r.prevY *= sy;
  }
  buildTrail(surface.w, surface.h, surface.dpr);
}

export function isRainStreakRunning() {
  return running;
}
