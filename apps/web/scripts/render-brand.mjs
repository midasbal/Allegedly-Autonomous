// Renders the logo kit into assets/brand/: the wordmark (as the site's header and footer draw it), the seal mark (SealMark), and
// a 1920 by 1080 cover, as SVG with every glyph converted to outlines (no <text>, no font, no external reference) and as PNG.
//
//   node apps/web/scripts/render-brand.mjs
//
// It reads the three faces the site ships (npm packages @fontsource-variable/schibsted-grotesk, @fontsource/instrument-serif and
// @fontsource/ibm-plex-mono, all SIL OFL 1.1, which allows this) with fontkit, and rasterises with sharp. Both are dev
// dependencies of apps/web used by this script only. The output is deterministic: running it twice writes the same files.
//
// The geometry is the site's own, not a new design:
//   - the wordmark is components/Wordmark.tsx variant 1 with the CSS of styles/header.css: "allegedly" in serif italic at 1.5em
//     (letter-spacing -0.01em), a gap of 0.28em, then "AUTONOMOUS" in the grotesk at weight 900, 0.64em, letter-spacing 0.16em,
//     both on one baseline;
//   - the seal is components/SealMark.tsx: five rings, 72 ticks, the text set on a circle of radius 68 (mono 500, 7.4 units,
//     letter-spacing 0.6, stretched to a length of 424), a cross, a centre dot and the index mark at the top in the accent.
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fontkit from 'fontkit';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '..');
const repo = resolve(web, '../..');
const out = join(repo, 'assets/brand');

// ---- the identity (styles/tokens.css) ----
const C = {
  ink: '#0D0D0B',
  paper: '#ECE7DC',
  accent: '#E8B931',
  graphite: '#8C877C',
  graphiteSoft: '#B0AB9F',
  line: '#2A2925',
};

// ---- the faces ----
const file = (pkg, name) => join(web, 'node_modules', pkg, 'files', name);
const serif = fontkit.openSync(
  file('@fontsource/instrument-serif', 'instrument-serif-latin-400-italic.woff'),
);
const mono500 = fontkit.openSync(file('@fontsource/ibm-plex-mono', 'ibm-plex-mono-latin-500-normal.woff'));
const mono400 = fontkit.openSync(file('@fontsource/ibm-plex-mono', 'ibm-plex-mono-latin-400-normal.woff'));
// the headline face is one variable font; the wordmark and the cover use its heaviest weight, as the site does (900)
const groteskBytes = readFileSync(
  file('@fontsource-variable/schibsted-grotesk', 'schibsted-grotesk-latin-wght-normal.woff2'),
);
const groteskVariable = fontkit.create(groteskBytes);
const grotesk900 = groteskVariable.getVariation({ wght: 900 });
// a variation instance shares the tables of the variable font; the unit and the cap height are read from the font itself
const unitsPerEm = (font) => (font === grotesk900 ? groteskVariable.unitsPerEm : font.unitsPerEm);

// ---- outlines ----
const num = (v) => {
  const s = (Math.round(v * 1000) / 1000).toString();
  return s === '-0' ? '0' : s;
};

class Bounds {
  constructor() {
    this.minX = Infinity;
    this.minY = Infinity;
    this.maxX = -Infinity;
    this.maxY = -Infinity;
  }
  add(x, y) {
    this.minX = Math.min(this.minX, x);
    this.minY = Math.min(this.minY, y);
    this.maxX = Math.max(this.maxX, x);
    this.maxY = Math.max(this.maxY, y);
  }
  get width() {
    return this.maxX - this.minX;
  }
  get height() {
    return this.maxY - this.minY;
  }
}

/** One glyph's outline, through a transform from font units to output units, as path data. */
function glyphPath(glyph, map, bounds) {
  const parts = [];
  const pt = (x, y) => {
    const [px, py] = map(x, y);
    bounds?.add(px, py);
    return `${num(px)} ${num(py)}`;
  };
  for (const { command, args } of glyph.path.commands) {
    if (command === 'moveTo') parts.push(`M${pt(args[0], args[1])}`);
    else if (command === 'lineTo') parts.push(`L${pt(args[0], args[1])}`);
    else if (command === 'quadraticCurveTo') parts.push(`Q${pt(args[0], args[1])} ${pt(args[2], args[3])}`);
    else if (command === 'bezierCurveTo')
      parts.push(`C${pt(args[0], args[1])} ${pt(args[2], args[3])} ${pt(args[4], args[5])}`);
    else if (command === 'closePath') parts.push('Z');
  }
  return parts.join('');
}

/** The glyphs of a string with the font's own kerning: [{glyph, advance (font units), dx, dy}] */
function shape(font, text) {
  const run = font.layout(text);
  return run.glyphs.map((glyph, i) => ({
    glyph,
    advance: run.positions[i].xAdvance,
    dx: run.positions[i].xOffset,
    dy: run.positions[i].yOffset,
  }));
}

/**
 * A line of text on a baseline: x is the left of the first glyph's origin, y the baseline. `spacing` is CSS letter-spacing in
 * output units (it follows every glyph, as in CSS). Returns the path data and the advance of the whole run.
 */
function line(font, text, size, spacing, x, y, bounds) {
  const k = size / unitsPerEm(font);
  let pen = x;
  const d = [];
  for (const g of shape(font, text)) {
    const ox = pen;
    d.push(glyphPath(g.glyph, (gx, gy) => [ox + (gx + g.dx) * k, y - (gy + g.dy) * k], bounds));
    pen += g.advance * k + spacing;
  }
  return { d: d.join(''), width: pen - x };
}

/** The width a run would take, without drawing it. */
const measure = (font, text, size, spacing) => line(font, text, size, spacing, 0, 0, null).width;

// ---- the wordmark: Wordmark.tsx variant 1 with header.css ----
/** em = the size of the element in output units; the serif is 1.5em, the heavy part 0.64em, the gap 0.28em. */
function wordmark(em, x, y, bounds) {
  const serifSize = 1.5 * em;
  const heavySize = 0.64 * em;
  const a = line(serif, 'allegedly', serifSize, -0.01 * serifSize, x, y, bounds);
  const b = line(grotesk900, 'AUTONOMOUS', heavySize, 0.16 * heavySize, x + a.width + 0.28 * em, y, bounds);
  return {
    d: a.d + b.d,
    width: a.width + 0.28 * em + b.width,
    capHeight: (groteskVariable.capHeight / groteskVariable.unitsPerEm) * heavySize,
  };
}

// ---- the seal: SealMark.tsx ----
const RING_TEXT = 'ALLEGEDLY · BOUND TO AN OWNER · ON THE RECORD · ';

/** The ring text as outlines on the circle of radius 68, glyph by glyph, as SVG does for a textPath with textLength 424. */
function ringText() {
  const size = 7.4;
  const spacing = 0.6;
  const k = size / mono500.unitsPerEm;
  const glyphs = shape(mono500, RING_TEXT);
  const natural = glyphs.reduce((sum, g) => sum + g.advance * k + spacing, 0);
  const extra = (424 - natural) / (glyphs.length - 1); // lengthAdjust="spacing"
  const R = 68;
  const d = [];
  let s = 0;
  for (const g of glyphs) {
    const adv = g.advance * k;
    const mid = s + adv / 2;
    const theta = mid / R; // clockwise from the top
    const cx = R * Math.sin(theta);
    const cy = -R * Math.cos(theta);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    d.push(
      glyphPath(g.glyph, (gx, gy) => {
        const lx = (gx + g.dx) * k - adv / 2;
        const ly = -(gy + g.dy) * k;
        return [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos];
      }),
    );
    s += adv + spacing + extra;
  }
  return d.join('');
}

/** The seal as SVG elements in a -100..100 box. `ink` is the colour of the strokes and the ring text. */
function sealElements({ ink, mark = C.accent, text = true, strokeWidth = 0.7 }) {
  const ticks = [];
  for (let i = 0; i < 72; i += 1) {
    const a = (i / 72) * Math.PI * 2;
    const r2 = i % 6 === 0 ? 80 : i % 3 === 0 ? 85 : 88;
    const w = i % 6 === 0 ? 1.1 : 0.6;
    ticks.push(
      `<path d="M${num(Math.sin(a) * 92)} ${num(-Math.cos(a) * 92)}L${num(Math.sin(a) * r2)} ${num(-Math.cos(a) * r2)}" stroke-width="${w}"/>`,
    );
  }
  return [
    `<g fill="none" stroke="${ink}" stroke-width="${strokeWidth}">`,
    '<circle r="96"/><circle r="92"/><circle r="62"/><circle r="50"/><circle r="30"/>',
    ticks.join(''),
    '<path d="M-10 0H10M0 -10V10"/>',
    '</g>',
    text ? `<path fill="${ink}" d="${ringText()}"/>` : '',
    `<circle r="2.4" fill="${ink}"/>`,
    `<circle cx="0" cy="-96" r="3" fill="${mark}"/>`,
  ].join('');
}

// ---- the files ----
const svgOpen = (w, h, viewBox, label) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${viewBox}" role="img" aria-label="${label}"><title>${label}</title>`;

function wordmarkSvg(ink) {
  const probe = new Bounds();
  const m = wordmark(100, 0, 0, probe);
  const pad = m.capHeight; // the clear space: the height of the capital A of AUTONOMOUS, on every side
  const w = probe.width + 2 * pad;
  const h = probe.height + 2 * pad;
  const d = wordmark(100, pad - probe.minX, pad - probe.minY, null).d;
  return {
    svg: `${svgOpen(num(w), num(h), `0 0 ${num(w)} ${num(h)}`, 'Allegedly Autonomous')}<path fill="${ink}" d="${d}"/></svg>\n`,
    ratio: h / w,
  };
}

function markSvg(ink) {
  return `${svgOpen(1000, 1000, '-100 -100 200 200', 'Allegedly Autonomous: the seal')}${sealElements({ ink })}</svg>\n`;
}

function coverSvg() {
  const W = 1920;
  const H = 1080;
  const parts = [`<rect width="${W}" height="${H}" fill="${C.ink}"/>`];
  parts.push(
    `<rect x="40.5" y="40.5" width="${W - 81}" height="${H - 81}" fill="none" stroke="${C.line}" stroke-width="1.5"/>`,
  );
  // the seal, large, cropped by the right edge and the bottom, as a watermark (no ring text, as on the stage and in the previews)
  parts.push(
    `<g transform="translate(1500 640) scale(5.1)">${sealElements({ ink: C.line, text: false, strokeWidth: 0.55 })}</g>`,
  );
  // the wordmark, top left
  parts.push(`<path fill="${C.paper}" d="${wordmark(64, 96, 168, null).d}"/>`);
  // the tag
  const tag = 'TESTNET PROTOTYPE';
  const tagSize = 22;
  const tagSpacing = 4;
  const tagW = measure(mono500, tag, tagSize, tagSpacing);
  parts.push(
    `<rect x="96" y="238" width="${num(tagW + 36)}" height="44" fill="none" stroke="${C.accent}" stroke-width="2"/>`,
  );
  parts.push(`<path fill="${C.accent}" d="${line(mono500, tag, tagSize, tagSpacing, 114, 268, null).d}"/>`);
  // the headline, as the footer sets it: the grotesk at 900, tight
  const head = ['Autonomy,', 'with a', 'paper trail.'];
  const headSize = 168;
  head.forEach((text, i) => {
    parts.push(
      `<path fill="${C.paper}" d="${line(grotesk900, text, headSize, -0.035 * headSize, 92, 470 + i * 150, null).d}"/>`,
    );
  });
  const sub = [
    'Bind an agent’s key to an owner on Concordium,',
    'and keep a receipt that anyone can replay.',
  ];
  sub.forEach((text, i) => {
    parts.push(
      `<path fill="${C.graphiteSoft}" d="${line(mono400, text, 30, 0.2, 96, 868 + i * 46, null).d}"/>`,
    );
  });
  const foot = 'CONCORDIUM TRUSTED AGENTS HACKATHON · DEC 2026';
  parts.push(`<path fill="${C.graphite}" d="${line(mono400, foot, 20, 3, 96, 1000, null).d}"/>`);
  // the stamp, top right, as on the receipt card
  const stamp = 'ON THE RECORD';
  const stampSize = 34;
  const stampSpacing = 8;
  const stampW = measure(mono500, stamp, stampSize, stampSpacing);
  // on the lower half of the seal, centred under its index mark, with an ink backing as the receipt's stamp has a panel
  const sx = 1500 - (stampW - stampSpacing) / 2;
  const sy = 880;
  parts.push(
    `<g transform="rotate(-6 1500 ${sy - 10})"><rect x="${num(sx - 24)}" y="${sy - 52}" width="${num(stampW + 48 - stampSpacing)}" height="84" fill="${C.ink}" stroke="${C.accent}" stroke-width="4"/><path fill="${C.accent}" d="${line(mono500, stamp, stampSize, stampSpacing, sx, sy - 2, null).d}"/></g>`,
  );
  return `${svgOpen(W, H, `0 0 ${W} ${H}`, 'Allegedly Autonomous: autonomy, with a paper trail')}${parts.join('')}</svg>\n`;
}

// ---- checks: every SVG must render without fonts and without the network ----
function checkSvg(name, svg) {
  const problems = [];
  if (/<text[\s>]/i.test(svg)) problems.push('has <text>');
  if (/<tspan|<textPath/i.test(svg)) problems.push('has text elements');
  if (/font-family|font-size|@font-face|@import/i.test(svg)) problems.push('names a font');
  if (/<image|<use|<script|<style|<foreignObject/i.test(svg)) problems.push('has a non-drawing element');
  if (/xlink:href|\shref=|url\(/i.test(svg)) problems.push('has a reference');
  const urls = [...svg.matchAll(/https?:\/\/[^"'\s)]+/g)]
    .map((m) => m[0])
    .filter((u) => u !== 'http://www.w3.org/2000/svg');
  if (urls.length > 0) problems.push(`has an address: ${urls[0]}`);
  if (problems.length > 0) throw new Error(`${name}: ${problems.join(', ')}`);
}

const svgDir = join(out, 'svg');
const pngDir = join(out, 'png');
mkdirSync(svgDir, { recursive: true });
mkdirSync(pngDir, { recursive: true });

const written = [];
const writeText = (path, text) => {
  checkSvg(path, text);
  writeFileSync(path, text);
  written.push({ path, bytes: statSync(path).size });
};

async function writePng(path, svg, width, height, background) {
  let image = sharp(Buffer.from(svg), { density: 384 }).resize(width, height, {
    fit: 'contain',
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  });
  if (background) image = image.flatten({ background });
  await image.png({ compressionLevel: 9, effort: 10 }).toFile(path);
  written.push({ path, bytes: statSync(path).size });
}

const wordLight = wordmarkSvg(C.paper);
const wordDark = wordmarkSvg(C.ink);
writeText(join(svgDir, 'wordmark-horizontal-light.svg'), wordLight.svg);
writeText(join(svgDir, 'wordmark-horizontal-dark.svg'), wordDark.svg);
writeText(join(svgDir, 'mark-seal-light.svg'), markSvg(C.paper));
writeText(join(svgDir, 'mark-seal-dark.svg'), markSvg(C.ink));
const cover = coverSvg();
writeText(join(svgDir, 'cover-1920x1080.svg'), cover);

for (const size of [512, 1024]) {
  const h = Math.round(size * wordLight.ratio);
  await writePng(join(pngDir, `wordmark-horizontal-light-${size}.png`), wordLight.svg, size, h);
  await writePng(join(pngDir, `wordmark-horizontal-light-${size}-on-ink.png`), wordLight.svg, size, h, C.ink);
  await writePng(join(pngDir, `wordmark-horizontal-dark-${size}.png`), wordDark.svg, size, h);
  await writePng(
    join(pngDir, `wordmark-horizontal-dark-${size}-on-paper.png`),
    wordDark.svg,
    size,
    h,
    C.paper,
  );
  await writePng(join(pngDir, `mark-seal-light-${size}.png`), markSvg(C.paper), size, size);
  await writePng(join(pngDir, `mark-seal-light-${size}-on-ink.png`), markSvg(C.paper), size, size, C.ink);
  await writePng(join(pngDir, `mark-seal-dark-${size}.png`), markSvg(C.ink), size, size);
  await writePng(join(pngDir, `mark-seal-dark-${size}-on-paper.png`), markSvg(C.ink), size, size, C.paper);
}
await writePng(join(pngDir, 'cover-1920x1080.png'), cover, 1920, 1080);

for (const { path, bytes } of written)
  console.log(`${String(bytes).padStart(8)}  ${path.slice(repo.length + 1)}`);
const big = written.filter((w) => w.path.endsWith('.png') && w.bytes > 400 * 1024);
console.log(
  big.length === 0
    ? 'every PNG is under 400 KB'
    : `over 400 KB: ${big.map((b) => b.path.slice(repo.length + 1)).join(', ')}`,
);
console.log(`wordmark box ${num(1 / wordLight.ratio)} : 1 (width : height)`);
