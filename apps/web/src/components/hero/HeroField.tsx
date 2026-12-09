'use client';

import { useEffect, useRef } from 'react';

/*
 * The hero visual, plain canvas 2D, in four beats:
 *  1. On load the dots assemble from scatter into two forms.
 *  2. Left, the agent: a loose plume that drifts. Right, the owner: a dense, ordered grid with a keyhole notch.
 *  3. A slow stream: a dot leaves the agent, passes through the seal and arrives in the owner's grid, which marks it
 *     (bound, on the record). The agent's dot is gone for a while, then drifts back.
 *  4. The seal between them turns slowly. Flat hairlines, tick marks and crisp circular text; no glow.
 * Dots differ in size and brightness (depth) and shift a little with the cursor (parallax); near the cursor they are
 * repelled and spring back.
 *
 * Budget: one rAF loop that stops when the canvas is off screen or the tab is hidden; pixel ratio capped (2 on desktop,
 * 1.5 on small screens); small screens get fewer, larger dots, fewer stream particles, no parallax and a lighter seal.
 * With prefers-reduced-motion the finished picture is drawn once and nothing moves.
 */

const TAU = Math.PI * 2;
const COMPACT_WIDTH = 760;

type Group = 'agent' | 'owner' | 'thread';

type Dot = {
  /** home position (the form) */
  hx: number;
  hy: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  /** brightness 0..1 and depth 0..1 (depth sets size, brightness and parallax) */
  b: number;
  z: number;
  /** pushed by the pointer: light dots move more */
  lift: number;
  /** when the dot starts to assemble, in seconds */
  delay: number;
  /** drift of the agent's dots: amplitude, speed, phase */
  da: number;
  ds: number;
  dp: number;
  /** seconds left in which the dot is "away" (it is travelling in the stream) */
  away: number;
  /** seconds left of the arrival mark (owner's dots) */
  flash: number;
  group: Group;
};

type Stream = {
  from: Dot;
  to: Dot;
  t: number;
  speed: number;
  wait: number;
};

type Scene = {
  dots: Dot[];
  agent: Dot[];
  owner: Dot[];
  streams: Stream[];
  /** per frame: dots sorted by group, brightness and visibility level (2 groups x 4 brightness x 4 levels) */
  bins: Dot[][];
  cx: number;
  cy: number;
  sealR: number;
  radius: number;
  compact: boolean;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const ease = (t: number) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const easeInOut = (t: number) => {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};

// a small deterministic hash, so the same size always gives the same field
function hash(i: number, j: number, k = 0): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k + 1, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function makeDot(x: number, y: number, r: number, group: Group, lift: number, seed: number): Dot {
  const z = hash(seed, 7, 11);
  return {
    hx: x,
    hy: y,
    x,
    y,
    vx: 0,
    vy: 0,
    r,
    b: 0.35 + 0.65 * hash(seed, 3, 5),
    z,
    lift,
    delay: 0,
    da: 0,
    ds: 0,
    dp: 0,
    away: 0,
    flash: 0,
    group,
  };
}

function build(w: number, h: number): Scene {
  const compact = w < COMPACT_WIDTH;
  const sealR = clamp(Math.min(w * 0.095, h * 0.36), 40, 128);
  const cx = w / 2;
  const cy = h / 2;
  const s = compact ? 17 : w < 1100 ? 15 : 14;
  const hmax = clamp(h * 0.3, 40, 128);
  const reach = sealR * 0.42 + 26;
  const dots: Dot[] = [];
  const agent: Dot[] = [];
  const owner: Dot[] = [];
  let seed = 1;

  // the agent: a plume that narrows toward the seal and dissolves at its tail
  const tipX = cx - sealR - reach;
  const len = clamp(w * 0.31, 110, 520);
  for (let gi = 0, x = tipX - len; x <= tipX; gi += 1, x += s) {
    for (let gj = 0, y = cy - hmax - s; y <= cy + hmax + s; gj += 1, y += s) {
      const u = (tipX - x) / len;
      const hh = hmax * (0.1 + 0.9 * Math.pow(u, 0.85));
      if (Math.abs(y - cy) > hh) continue;
      const stripe = 0.8 + 0.2 * Math.cos(((y - cy) / s) * 0.9);
      const keep = (0.97 - 0.6 * Math.pow(u, 1.5)) * stripe;
      if (hash(gi, gj, 1) > keep) continue;
      const jitter = 0.6 + 7 * u;
      const jx = (hash(gi, gj, 2) - 0.5) * jitter;
      const jy = (hash(gi, gj, 3) - 0.5) * jitter;
      const d = makeDot(
        x + jx,
        y + jy,
        (compact ? 1.0 : 1.2) + 0.9 * hash(gi, gj, 6),
        'agent',
        1,
        (seed += 1),
      );
      d.da = 1.5 + 6 * u;
      d.ds = 0.25 + 0.5 * hash(gi, gj, 8);
      d.dp = hash(gi, gj, 9) * TAU;
      d.delay = 0.1 + u * 0.9 + hash(gi, gj, 10) * 0.7;
      dots.push(d);
      agent.push(d);
    }
  }

  // the owner: a solid squircle with a keyhole notch on the side that faces the seal
  const a = clamp(w * 0.135, 52, 230);
  const b = hmax * 0.95;
  const xo = cx + sealR + reach + a;
  const so = s * 0.78;
  const notchX = xo - a;
  const notchR = b * 0.34;
  for (let gi = 0, x = xo - a; x <= xo + a; gi += 1, x += so) {
    for (let gj = 0, y = cy - b; y <= cy + b; gj += 1, y += so) {
      const dx = (x - xo) / a;
      const dy = (y - cy) / b;
      if (dx ** 4 + dy ** 4 > 1) continue;
      const dn = Math.hypot(x - notchX, y - cy);
      if (dn < notchR) continue;
      if (Math.abs(dn - b * 0.52) < so * 0.6) continue; // an engraved arc around the notch
      const d = makeDot(x, y, compact ? 1.3 : 1.55, 'owner', 0.4, (seed += 1));
      d.b = 0.62 + 0.38 * hash(gi, gj, 12);
      d.delay = 0.3 + ((x - (xo - a)) / (2 * a)) * 0.9 + hash(gi, gj, 13) * 0.5;
      dots.push(d);
      owner.push(d);
    }
  }

  // two threads of dots that carry the eye from each form to the seal
  const threadStep = s * 0.9;
  for (let k = 0, x = tipX + threadStep; x < cx - sealR - 10; k += 1, x += threadStep) {
    const d = makeDot(x, cy, 1.2, 'thread', 1, (seed += 1));
    d.b = k;
    d.delay = 1.0 + k * 0.04;
    dots.push(d);
  }
  for (let k = 0, x = cx + sealR + 10; x < notchX - notchR - 6; k += 1, x += threadStep) {
    const d = makeDot(x, cy, 1.2, 'thread', 0.7, (seed += 1));
    d.b = k + 7;
    d.delay = 1.1 + k * 0.04;
    dots.push(d);
  }

  // the stream: a few dots at a time travel from the agent, through the seal, into the owner's grid
  const nStreams = compact ? 3 : 7;
  const streams: Stream[] = [];
  for (let i = 0; i < nStreams; i += 1) {
    const from = agent[Math.floor(hash(i, 21, 1) * agent.length)];
    const to = owner[Math.floor(hash(i, 22, 2) * owner.length)];
    if (!from || !to) break;
    streams.push({ from, to, t: 0, speed: 0.16 + 0.05 * hash(i, 23, 3), wait: 3.2 + i * 1.5 });
  }

  // each dot starts scattered: it will assemble from here once its delay has passed
  for (const d of dots) {
    const ang = hash(Math.round(d.hx), Math.round(d.hy), 31) * TAU;
    const dist = 60 + 240 * hash(Math.round(d.hx), Math.round(d.hy), 32);
    d.x = clamp(d.hx + Math.cos(ang) * dist, -20, w + 20);
    d.y = clamp(d.hy + Math.sin(ang) * dist, -20, h + 20);
  }

  const bins: Dot[][] = Array.from({ length: 32 }, () => []);
  return { dots, agent, owner, streams, bins, cx, cy, sealR, radius: compact ? 70 : 125, compact };
}

export function HeroField() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const host = canvas?.parentElement?.parentElement;
    if (!canvas || !ctx || !host) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const style = getComputedStyle(document.documentElement);
    const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
    const paper = color('--paper', '#ece7dc');
    const graphite = color('--graphite', '#8c877c');
    const line = color('--line', '#2a2925');
    const accent = color('--accent', '#e8b931');

    let scene: Scene | null = null;
    let w = 0;
    let h = 0;
    let raf = 0;
    let running = false;
    let onScreen = true;
    let px = -9999;
    let py = -9999;
    let parX = 0;
    let parY = 0;
    let parTX = 0;
    let parTY = 0;
    let last = 0;
    let t = 0; // seconds since the field was built
    const t0 = performance.now();

    function resize() {
      if (!canvas || !ctx) return;
      const rect = canvas.getBoundingClientRect();
      w = Math.max(1, Math.round(rect.width));
      h = Math.max(1, Math.round(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, w < COMPACT_WIDTH ? 1.5 : 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      scene = build(w, h);
      if (reduced) {
        for (const d of scene.dots) {
          d.x = d.hx;
          d.y = d.hy;
        }
        t = 10;
      }
      draw();
    }

    function streamPoint(st: Stream, p: number): { x: number; y: number } {
      if (!scene) return { x: 0, y: 0 };
      // from the agent dot to the seal's left edge, through the seal, then to the owner's dot, in one smooth path
      const ax = st.from.hx;
      const ay = st.from.hy;
      const bx = st.to.hx;
      const by = st.to.hy;
      const { cx, cy, sealR } = scene;
      if (p < 0.4) {
        const q = easeInOut(p / 0.4);
        return { x: ax + (cx - sealR - ax) * q, y: ay + (cy - ay) * q };
      }
      if (p < 0.6) {
        const q = (p - 0.4) / 0.2;
        return { x: cx - sealR + 2 * sealR * q, y: cy };
      }
      const q = easeInOut((p - 0.6) / 0.4);
      return { x: cx + sealR + (bx - cx - sealR) * q, y: cy + (by - cy) * q };
    }

    function step(dtSec: number) {
      if (!scene) return;
      const dt = dtSec * 60;
      const k = 0.075 * dt;
      const damp = Math.pow(0.8, dt);
      const r2 = scene.radius * scene.radius;
      const { compact } = scene;

      parX += (parTX - parX) * Math.min(1, 0.06 * dt);
      parY += (parTY - parY) * Math.min(1, 0.06 * dt);

      for (const d of scene.dots) {
        if (t < d.delay) continue;
        if (d.away > 0) d.away -= dtSec;
        if (d.flash > 0) d.flash -= dtSec;
        let tx = d.hx;
        let ty = d.hy;
        if (d.group === 'agent' && !compact) {
          // the agent's field is loose: each dot drifts around its place
          tx += Math.cos(t * d.ds + d.dp) * d.da;
          ty += Math.sin(t * d.ds * 0.8 + d.dp * 1.3) * d.da * 0.7;
        }
        const dx = d.x - (px - parX * (d.z - 0.5) * 18);
        const dy = d.y - (py - parY * (d.z - 0.5) * 18);
        const d2 = dx * dx + dy * dy;
        if (d2 < r2 && d2 > 0.01) {
          const dist = Math.sqrt(d2);
          const f = (1 - dist / scene.radius) ** 2 * 9 * d.lift * dt;
          d.vx += (dx / dist) * f;
          d.vy += (dy / dist) * f;
        }
        d.vx += (tx - d.x) * k;
        d.vy += (ty - d.y) * k;
        d.vx *= damp;
        d.vy *= damp;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
      }

      for (const st of scene.streams) {
        if (st.wait > 0) {
          st.wait -= dtSec;
          if (st.wait <= 0) {
            st.t = 0.0001;
            st.from.away = 1 / st.speed + 3;
          }
          continue;
        }
        if (st.t > 0) {
          st.t += st.speed * dtSec;
          if (st.t >= 1) {
            st.t = 0;
            st.to.flash = 3.2;
            st.wait = 2.5 + Math.random() * 4;
            // the next trip: another dot of the agent, another place in the owner's grid
            const a = scene.agent[Math.floor(Math.random() * scene.agent.length)];
            const o = scene.owner[Math.floor(Math.random() * scene.owner.length)];
            if (a && o && a.away <= 0) {
              st.from = a;
              st.to = o;
            }
          }
        }
      }
    }

    function drawSeal() {
      if (!scene || !ctx) return;
      const { cx, cy, sealR: R, compact } = scene;
      const intro = reduced ? 1 : ease((t - 0.2) / 1.8);
      const rot = reduced ? 0 : t * 0.1;
      ctx.save();
      ctx.globalAlpha = intro;
      const scale = 0.86 + 0.14 * intro;
      ctx.translate(cx, cy);
      ctx.scale(scale, scale);
      ctx.translate(-cx, -cy);
      ctx.lineWidth = 0.75;
      ctx.lineCap = 'butt';

      // engraved hairline rings
      ctx.strokeStyle = line;
      ctx.beginPath();
      for (const f of compact ? [1.06, 0.97, 0.66, 0.34] : [1.09, 1.06, 0.97, 0.94, 0.69, 0.66, 0.5, 0.34]) {
        ctx.moveTo(cx + R * f, cy);
        ctx.arc(cx, cy, R * f, 0, TAU);
      }
      ctx.stroke();
      ctx.strokeStyle = graphite;
      ctx.globalAlpha = intro * 0.7;
      ctx.beginPath();
      ctx.arc(cx, cy, R * 1.0, 0, TAU);
      ctx.stroke();
      ctx.globalAlpha = intro;

      // tick marks: minor every 5 degrees, mid every 15, major every 30, turning with the seal
      const n = compact ? 36 : 72;
      ctx.strokeStyle = paper;
      for (let pass = 0; pass < 2; pass += 1) {
        ctx.beginPath();
        ctx.lineWidth = pass === 0 ? 0.6 : 1.1;
        for (let i = 0; i < n; i += 1) {
          const major = i % (n / 12) === 0;
          if ((pass === 1) !== major) continue;
          const mid = i % (n / 24) === 0;
          const a = rot + (i / n) * TAU;
          const c = Math.cos(a);
          const s = Math.sin(a);
          const inner = major ? R * 0.86 : mid ? R * 0.91 : R * 0.95;
          ctx.moveTo(cx + c * inner, cy + s * inner);
          ctx.lineTo(cx + c * R * 0.99, cy + s * R * 0.99);
        }
        ctx.stroke();
      }

      // the single accent mark: an index on the outer ring
      ctx.fillStyle = accent;
      const ia = rot;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ia) * R * 1.075, cy + Math.sin(ia) * R * 1.075, compact ? 2.4 : 3.2, 0, TAU);
      ctx.fill();

      // crisp circular text, turning the other way
      const text = compact ? 'ALLEGEDLY · BOUND · ' : 'ALLEGEDLY · BOUND TO AN OWNER · ON THE RECORD · ';
      const fontPx = Math.max(7, Math.round(R * 0.082));
      const family = getComputedStyle(document.body).getPropertyValue('--face-data').trim() || 'monospace';
      ctx.font = `500 ${fontPx}px ${family}`;
      ctx.fillStyle = graphite;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tr = R * 0.8;
      const arc = TAU * tr;
      let acc = 0;
      const widths = [...text].map((ch) => ctx.measureText(ch).width);
      const total = widths.reduce((s, x) => s + x, 0);
      const gap = (arc - total) / text.length;
      const base = -rot * 0.7 - Math.PI / 2;
      for (let i = 0; i < text.length; i += 1) {
        const cw = widths[i] ?? 0;
        const ang = base + (acc + cw / 2) / tr;
        acc += cw + gap;
        ctx.save();
        ctx.translate(cx + Math.cos(ang) * tr, cy + Math.sin(ang) * tr);
        ctx.rotate(ang + Math.PI / 2);
        ctx.fillText(text.charAt(i), 0, 0);
        ctx.restore();
      }

      // inner ring of dots, and the centre
      ctx.fillStyle = paper;
      ctx.globalAlpha = intro * 0.75;
      const m = compact ? 20 : 36;
      ctx.beginPath();
      for (let i = 0; i < m; i += 1) {
        const ang = -rot * 1.5 + (i / m) * TAU;
        const x = cx + Math.cos(ang) * R * 0.55;
        const y = cy + Math.sin(ang) * R * 0.55;
        ctx.moveTo(x + 1.1, y);
        ctx.arc(x, y, 1.1, 0, TAU);
      }
      ctx.fill();
      ctx.globalAlpha = intro;
      ctx.strokeStyle = paper;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(cx - R * 0.16, cy);
      ctx.lineTo(cx + R * 0.16, cy);
      ctx.moveTo(cx, cy - R * 0.16);
      ctx.lineTo(cx, cy + R * 0.16);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.07, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    function draw() {
      if (!scene || !ctx) return;
      ctx.clearRect(0, 0, w, h);

      // dots: each is put in a bin by group, brightness (depth) and visibility level, so a bin is one path and one fill
      const bins = scene.bins;
      for (const bin of bins) bin.length = 0;
      for (const d of scene.dots) {
        if (d.group === 'thread' || d.flash > 0) continue;
        const appear = reduced ? 1 : ease((t - d.delay) / 0.9);
        if (appear <= 0.02) continue;
        // level 0..2: arriving; level 3: away in the stream (a faint ghost that returns)
        // (a returning dot climbs back through the levels instead of popping)
        const lvl =
          d.away > 1.2 ? 3 : d.away > 0.6 ? 0 : d.away > 0 ? 1 : appear < 0.34 ? 0 : appear < 0.67 ? 1 : 2;
        const bucket = Math.min(3, Math.floor(d.b * 4));
        bins[((d.group === 'agent' ? 0 : 1) * 4 + bucket) * 4 + lvl]?.push(d);
      }
      const levelAlpha = [0.3, 0.65, 1, 0.1];
      const parallax = !reduced && !scene.compact;
      for (let bi = 0; bi < bins.length; bi += 1) {
        const bin = bins[bi];
        if (!bin || bin.length === 0) continue;
        const group = bi < 16 ? 'agent' : 'owner';
        const bucket = Math.floor((bi % 16) / 4);
        const lvl = bi % 4;
        const base = (group === 'agent' ? [0.38, 0.58, 0.8, 1] : [0.55, 0.72, 0.88, 1])[bucket] ?? 1;
        ctx.fillStyle = group === 'agent' ? graphite : paper;
        ctx.globalAlpha = base * (levelAlpha[lvl] ?? 1);
        ctx.beginPath();
        for (const d of bin) {
          const pxo = parallax ? parX * (d.z - 0.5) * 18 : 0;
          const pyo = parallax ? parY * (d.z - 0.5) * 18 : 0;
          const swell = 1 + Math.min(1.1, Math.hypot(d.x - d.hx, d.y - d.hy) * 0.04);
          const r = d.r * (0.75 + 0.5 * d.z) * swell;
          ctx.moveTo(d.x + pxo + r, d.y + pyo);
          ctx.arc(d.x + pxo, d.y + pyo, r, 0, TAU);
        }
        ctx.fill();
      }

      // the owner's dots that just received a stream dot are marked in the accent colour, then settle back to paper
      ctx.fillStyle = accent;
      for (const d of scene.owner) {
        if (d.flash <= 0) continue;
        ctx.globalAlpha = Math.min(1, d.flash / 1.2) * 0.95;
        const pxo = reduced || scene.compact ? 0 : parX * (d.z - 0.5) * 18;
        ctx.beginPath();
        ctx.arc(d.x + pxo, d.y, d.r * (1.35 + 0.5 * Math.min(1, d.flash / 3.2)), 0, TAU);
        ctx.fill();
      }

      // the threads
      ctx.fillStyle = paper;
      for (const d of scene.dots) {
        if (d.group !== 'thread') continue;
        const appear = reduced ? 1 : ease((t - d.delay) / 0.8);
        if (appear <= 0) continue;
        ctx.globalAlpha = appear * (0.16 + 0.36 * (0.5 + 0.5 * Math.sin(t * 2.2 - d.b * 0.55)));
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, TAU);
        ctx.fill();
      }

      // the stream dots, each with a short tail
      if (!reduced) {
        ctx.fillStyle = paper;
        for (const st of scene.streams) {
          if (st.t <= 0) continue;
          for (let i = 0; i < 6; i += 1) {
            const p = st.t - i * 0.012;
            if (p <= 0) continue;
            const pt = streamPoint(st, p);
            ctx.globalAlpha = (1 - i / 6) * 0.95;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, (scene.compact ? 1.7 : 2.2) * (1 - i * 0.12), 0, TAU);
            ctx.fill();
          }
        }
      }

      ctx.globalAlpha = 1;
      drawSeal();
    }

    function frame(now: number) {
      if (!running) return;
      const dtSec = Math.min(0.05, (now - last) / 1000 || 0.016);
      last = now;
      t = (now - t0) / 1000;
      step(dtSec);
      draw();
      raf = requestAnimationFrame(frame);
    }

    function start() {
      if (reduced || running || !onScreen || document.hidden) return;
      running = true;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }

    function stop() {
      running = false;
      cancelAnimationFrame(raf);
    }

    const onMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      px = event.clientX - rect.left;
      py = event.clientY - rect.top;
      parTX = clamp((px - rect.width / 2) / (rect.width / 2), -1, 1);
      parTY = clamp((py - rect.height / 2) / (rect.height / 2), -1, 1);
    };
    const onLeave = () => {
      px = -9999;
      py = -9999;
      parTX = 0;
      parTY = 0;
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
    const intersection = new IntersectionObserver(
      (entries) => {
        onScreen = entries.some((entry) => entry.isIntersecting);
        if (onScreen) start();
        else stop();
      },
      { threshold: 0 },
    );
    intersection.observe(canvas);

    resize();
    if (!reduced) {
      host.addEventListener('pointermove', onMove, { passive: true });
      host.addEventListener('pointerleave', onLeave);
      host.addEventListener('pointercancel', onLeave);
      document.addEventListener('visibilitychange', onVisibility);
    }
    // the seal's text needs its face: draw again once the fonts are in (matters for the one still frame)
    void document.fonts?.ready.then(() => draw());
    start();

    return () => {
      stop();
      resizeObserver.disconnect();
      intersection.disconnect();
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
      host.removeEventListener('pointercancel', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return <canvas ref={canvasRef} className="hero__field" aria-hidden="true" />;
}
