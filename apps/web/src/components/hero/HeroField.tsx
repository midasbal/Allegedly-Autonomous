'use client';

import { useEffect, useRef } from 'react';

/*
 * The hero visual, plain canvas 2D. Left: a diffuse dot-matrix plume, the agent. Right: a denser, solid block with a
 * keyhole notch, the accountable owner. Between them a slowly rotating seal that binds them. The dots repel from the
 * pointer and spring back; the plume is light and moves easily, the block is heavy and barely moves.
 *
 * Budget: one rAF loop; it stops when the canvas is off screen or the tab is hidden; the pixel ratio is capped (2 on
 * desktop, 1.5 on small screens); small screens get fewer, larger dots and a shorter seal text. With
 * prefers-reduced-motion the field is drawn once and never animated.
 */

const TAU = Math.PI * 2;
const COMPACT_WIDTH = 760;

type Group = 'agent' | 'owner' | 'thread';

type Dot = {
  hx: number;
  hy: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  /** alpha bucket 0..2 (agent and owner), phase for threads */
  a: number;
  /** how far the pointer pushes this dot: light dots move more */
  lift: number;
  group: Group;
};

type Scene = {
  dots: Dot[];
  cx: number;
  cy: number;
  sealR: number;
  radius: number;
  compact: boolean;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// a small deterministic hash, so the same size always gives the same field
function hash(i: number, j: number, k = 0): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k + 1, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function makeDot(x: number, y: number, r: number, a: number, lift: number, group: Group): Dot {
  return { hx: x, hy: y, x, y, vx: 0, vy: 0, r, a, lift, group };
}

function build(w: number, h: number): Scene {
  const compact = w < COMPACT_WIDTH;
  const sealR = clamp(Math.min(w * 0.11, h * 0.13), 38, 92);
  const cx = w / 2;
  const cy = compact ? h * 0.5 : h * 0.78;
  const s = compact ? 15 : w < 1100 ? 14 : 13;
  const hmax = clamp(h * 0.17, 38, 120);
  const reach = sealR * 0.55 + 20;
  const dots: Dot[] = [];

  // the agent: a plume that narrows toward the seal and dissolves at its tail
  const tipX = cx - sealR - reach;
  const len = clamp(w * 0.32, 120, 520);
  for (let gi = 0, x = tipX - len; x <= tipX; gi += 1, x += s) {
    for (let gj = 0, y = cy - hmax - s; y <= cy + hmax + s; gj += 1, y += s) {
      const u = (tipX - x) / len;
      const hh = hmax * (0.12 + 0.88 * Math.pow(u, 0.85));
      if (Math.abs(y - cy) > hh) continue;
      const stripe = 0.78 + 0.22 * Math.cos(((y - cy) / s) * 0.9);
      const keep = (0.98 - 0.62 * Math.pow(u, 1.5)) * stripe;
      if (hash(gi, gj, 1) > keep) continue;
      const jitter = 0.4 + 5 * u;
      const jx = (hash(gi, gj, 2) - 0.5) * jitter;
      const jy = (hash(gi, gj, 3) - 0.5) * jitter;
      const bucket = Math.min(2, Math.floor((1 - u + hash(gi, gj, 4) * 0.5) * 1.6));
      dots.push(makeDot(x + jx, y + jy, compact ? 1.2 : 1.5, bucket, 1, 'agent'));
    }
  }

  // the owner: a solid squircle with a keyhole notch on the side that faces the seal
  const a = clamp(w * 0.14, 50, 230);
  const b = hmax * 0.95;
  const xo = cx + sealR + reach + a;
  const so = s * 0.8;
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
      const bucket = hash(gi, gj, 5) > 0.82 ? 1 : 2;
      dots.push(makeDot(x, y, compact ? 1.3 : 1.6, bucket, 0.45, 'owner'));
    }
  }

  // two threads of dots that carry the eye from each form to the seal
  const threadStep = s * 0.9;
  for (let k = 0, x = tipX + threadStep; x < cx - sealR - 8; k += 1, x += threadStep) {
    dots.push(makeDot(x, cy, 1.2, k, 1, 'thread'));
  }
  for (let k = 0, x = cx + sealR + 8; x < notchX - notchR - 4; k += 1, x += threadStep) {
    dots.push(makeDot(x, cy, 1.2, k + 7, 0.7, 'thread'));
  }

  return { dots, cx, cy, sealR, radius: compact ? 70 : 120, compact };
}

export function HeroField() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const host = canvas?.parentElement;
    if (!canvas || !ctx || !host) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const style = getComputedStyle(document.documentElement);
    const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
    const paper = color('--paper', '#ece7dc');
    const graphite = color('--graphite', '#8c877c');
    const line = color('--line', '#2a2925');
    const stamp = color('--stamp', '#e0482f');

    let scene: Scene | null = null;
    let w = 0;
    let h = 0;
    let raf = 0;
    let running = false;
    let onScreen = true;
    let px = -9999;
    let py = -9999;
    let last = 0;
    const t0 = performance.now();
    const alphaAgent = [0.5, 0.75, 1];
    const alphaOwner = [0.5, 0.78, 1];

    const sealFont = () => {
      const family = getComputedStyle(document.body).getPropertyValue('--face-data').trim() || 'monospace';
      return family;
    };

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
      draw(performance.now());
    }

    function step(now: number) {
      if (!scene) return;
      const dt = Math.min(2.5, (now - last) / 16.7 || 1);
      last = now;
      const k = 0.07 * dt;
      const damp = Math.pow(0.82, dt);
      const r2 = scene.radius * scene.radius;
      for (const d of scene.dots) {
        const dx = d.x - px;
        const dy = d.y - py;
        const d2 = dx * dx + dy * dy;
        if (d2 < r2 && d2 > 0.01) {
          const dist = Math.sqrt(d2);
          const f = (1 - dist / scene.radius) ** 2 * 9 * d.lift * dt;
          d.vx += (dx / dist) * f;
          d.vy += (dy / dist) * f;
        }
        d.vx += (d.hx - d.x) * k;
        d.vy += (d.hy - d.y) * k;
        d.vx *= damp;
        d.vy *= damp;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
      }
    }

    function drawSeal(t: number) {
      if (!scene || !ctx) return;
      const { cx, cy, sealR, compact } = scene;
      const rot = t * 0.14;

      // hairline circles
      ctx.lineWidth = 1;
      ctx.strokeStyle = line;
      ctx.beginPath();
      ctx.arc(cx, cy, sealR * 1.02, 0, TAU);
      ctx.moveTo(cx + sealR * 0.62, cy);
      ctx.arc(cx, cy, sealR * 0.62, 0, TAU);
      ctx.stroke();

      // outer ring of dots, with a longer tick every eighth dot
      const n = compact ? 48 : 72;
      ctx.fillStyle = paper;
      ctx.globalAlpha = 0.92;
      ctx.beginPath();
      for (let i = 0; i < n; i += 1) {
        if (i % 8 === 0) continue;
        const ang = rot + (i / n) * TAU;
        const x = cx + Math.cos(ang) * sealR;
        const y = cy + Math.sin(ang) * sealR;
        ctx.moveTo(x + 1.5, y);
        ctx.arc(x, y, 1.5, 0, TAU);
      }
      ctx.fill();
      ctx.strokeStyle = paper;
      ctx.beginPath();
      for (let i = 0; i < n; i += 8) {
        const ang = rot + (i / n) * TAU;
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        ctx.moveTo(cx + c * (sealR - 7), cy + s * (sealR - 7));
        ctx.lineTo(cx + c * (sealR + 5), cy + s * (sealR + 5));
      }
      ctx.stroke();

      // the single red mark: an index notch on the ring
      ctx.fillStyle = stamp;
      ctx.globalAlpha = 1;
      const ia = rot + 0.5 * (TAU / n);
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ia) * (sealR + 9), cy + Math.sin(ia) * (sealR + 9), 2.4, 0, TAU);
      ctx.fill();

      // text on a circle, turning the other way
      const text = compact ? 'ALLEGEDLY · BOUND · ' : 'ALLEGEDLY · BOUND TO AN OWNER · ON THE RECORD · ';
      const fontPx = compact ? 7 : 9;
      ctx.font = `500 ${fontPx}px ${sealFont()}`;
      ctx.fillStyle = graphite;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.globalAlpha = 1;
      const tr = sealR * 0.8;
      for (let i = 0; i < text.length; i += 1) {
        const ang = -rot * 0.7 + (i / text.length) * TAU - Math.PI / 2;
        ctx.save();
        ctx.translate(cx + Math.cos(ang) * tr, cy + Math.sin(ang) * tr);
        ctx.rotate(ang + Math.PI / 2);
        ctx.fillText(text.charAt(i), 0, 0);
        ctx.restore();
      }

      // inner ring and the centre
      ctx.fillStyle = paper;
      ctx.globalAlpha = 0.7;
      const m = compact ? 18 : 28;
      ctx.beginPath();
      for (let i = 0; i < m; i += 1) {
        const ang = -rot * 1.6 + (i / m) * TAU;
        const x = cx + Math.cos(ang) * sealR * 0.5;
        const y = cy + Math.sin(ang) * sealR * 0.5;
        ctx.moveTo(x + 1.1, y);
        ctx.arc(x, y, 1.1, 0, TAU);
      }
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = paper;
      ctx.beginPath();
      ctx.moveTo(cx - sealR * 0.14, cy);
      ctx.lineTo(cx + sealR * 0.14, cy);
      ctx.moveTo(cx, cy - sealR * 0.14);
      ctx.lineTo(cx, cy + sealR * 0.14);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, 3, 0, TAU);
      ctx.fill();
    }

    function draw(now: number) {
      if (!scene || !ctx) return;
      const t = reduced ? 0 : (now - t0) / 1000;
      ctx.clearRect(0, 0, w, h);

      for (const group of ['agent', 'owner'] as const) {
        const alphas = group === 'agent' ? alphaAgent : alphaOwner;
        ctx.fillStyle = group === 'agent' ? graphite : paper;
        for (let bucket = 0; bucket < 3; bucket += 1) {
          ctx.globalAlpha = alphas[bucket] ?? 1;
          ctx.beginPath();
          for (const d of scene.dots) {
            if (d.group !== group || d.a !== bucket) continue;
            // a dot pushed away from home swells a little: the field looks distorted around the pointer
            const swell = 1 + Math.min(1.1, Math.hypot(d.x - d.hx, d.y - d.hy) * 0.05);
            const r = d.r * swell;
            ctx.moveTo(d.x + r, d.y);
            ctx.arc(d.x, d.y, r, 0, TAU);
          }
          ctx.fill();
        }
      }

      ctx.fillStyle = paper;
      for (const d of scene.dots) {
        if (d.group !== 'thread') continue;
        ctx.globalAlpha = 0.18 + 0.4 * (0.5 + 0.5 * Math.sin(t * 2.2 - d.a * 0.55));
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r, 0, TAU);
        ctx.fill();
      }

      ctx.globalAlpha = 1;
      drawSeal(t);
    }

    function frame(now: number) {
      if (!running) return;
      step(now);
      draw(now);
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
    };
    const onLeave = () => {
      px = -9999;
      py = -9999;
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
    void document.fonts?.ready.then(() => draw(performance.now()));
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
