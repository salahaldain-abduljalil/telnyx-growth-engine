// Benchmark card (1200x675, X-friendly) rendered from run results. SVG -> PNG with resvg: no native toolchain,
// fonts are bundled in assets/fonts so it renders identically on a laptop or a minimal Edge container.
import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
import path from 'node:path';
import { ASSETS_DIR } from '../config/paths.js';

const FONTS = ['assets/fonts/DejaVuSans.ttf', 'assets/fonts/DejaVuSans-Bold.ttf'].map((f) => path.resolve(f));
const C = { bg: '#0B0F19', panel: '#121828', line: '#1E2740', text: '#E6EAF2', muted: '#8B95AD', accent: '#00E3AA', bar: '#3A4565' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** The 4 panels. `lower` = lower is better. Providers with null values (e.g. unknown cost) are shown as "n/a". */
export const PANELS = [
  { key: 'ttft_p50_ms', title: 'Time to first token, p50', unit: 'ms', lower: true },
  { key: 'e2e_p95_ms', title: 'End-to-end latency, p95', unit: 'ms', lower: true },
  { key: 'tokens_per_sec_mean', title: 'Output speed', unit: 'tok/s', lower: false },
  { key: 'cost_per_1m_tokens_blended_usd', title: 'Cost per 1M tokens (blended)', unit: '$', lower: true },
];

const fmt = (v, unit) => (v == null ? 'n/a' : unit === '$' ? `$${v.toFixed(2)}` : `${Math.round(v).toLocaleString('en-US')} ${unit}`);

function panel(x, y, w, h, spec, summary) {
  const rows = Object.entries(summary).map(([key, s]) => ({ key, label: s.label, v: s[spec.key] }));
  const known = rows.filter((r) => r.v != null);
  const best = known.length ? (spec.lower ? Math.min(...known.map((r) => r.v)) : Math.max(...known.map((r) => r.v))) : null;
  const max = known.length ? Math.max(...known.map((r) => r.v)) : 1;
  const barX = x + 24, barW = w - 48 - 150;
  let out = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${C.panel}" stroke="${C.line}"/>`;
  out += `<text x="${x + 24}" y="${y + 38}" font-size="19" font-weight="bold" fill="${C.text}">${esc(spec.title)}</text>`;
  out += `<text x="${x + w - 24}" y="${y + 38}" font-size="14" text-anchor="end" fill="${C.muted}">${spec.lower ? 'lower is better' : 'higher is better'}</text>`;
  rows.forEach((r, i) => {
    const ry = y + 64 + i * 54;
    const win = r.v != null && r.v === best;
    const len = r.v == null ? 0 : Math.max(6, (r.v / max) * barW);
    const isTelnyx = r.key === 'telnyx';
    out += `<text x="${barX}" y="${ry + 4}" font-size="15" fill="${isTelnyx ? C.text : C.muted}" font-weight="${isTelnyx ? 'bold' : 'normal'}">${esc(trunc(r.label, 20))}</text>`;
    out += `<rect x="${barX}" y="${ry + 12}" width="${barW}" height="14" rx="7" fill="${C.line}"/>`;
    if (len) out += `<rect x="${barX}" y="${ry + 12}" width="${len}" height="14" rx="7" fill="${win ? C.accent : C.bar}"/>`;
    out += `<text x="${x + w - 24}" y="${ry + 26}" font-size="16" font-weight="bold" text-anchor="end" fill="${win ? C.accent : C.text}">${esc(fmt(r.v, spec.unit))}</text>`;
  });
  return out;
}

/** meta: { model, source: 'mock'|'live', prompts, iterations, url } */
export function renderBenchmarkSvg(summary, meta) {
  const W = 1200, H = 675, gap = 20, pw = (W - 80 - gap) / 2, ph = 232;
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans">`;
  svg += `<rect width="${W}" height="${H}" fill="${C.bg}"/>`;
  svg += `<text x="40" y="58" font-size="30" font-weight="bold" fill="${C.text}">${esc(trunc(meta.model, 44))}</text>`;
  svg += `<text x="40" y="86" font-size="16" fill="${C.muted}">Head-to-head inference benchmark · streamed chat completions</text>`;
  svg += `<text x="${W - 40}" y="58" font-size="22" font-weight="bold" text-anchor="end" fill="${C.accent}">TELNYX</text>`;
  PANELS.forEach((spec, i) => {
    svg += panel(40 + (i % 2) * (pw + gap), 108 + Math.floor(i / 2) * (ph + gap), pw, ph, spec, summary);
  });
  svg += `<text x="40" y="${H - 22}" font-size="13" fill="${C.muted}">${esc(`${meta.prompts} prompts × ${meta.iterations} runs · p50/p95 over successful requests · identical prompts and settings`)}</text>`;
  if (meta.url) svg += `<text x="${W - 40}" y="${H - 22}" font-size="13" text-anchor="end" fill="${C.accent}">${esc(meta.url)}</text>`;
  if (meta.source === 'mock') {
    // Unmissable: synthetic data must never be mistaken for a measurement.
    svg += `<g transform="rotate(-18 600 340)"><text x="600" y="360" font-size="110" font-weight="bold" text-anchor="middle" fill="#FF4D4D" fill-opacity="0.22">MOCK DATA</text></g>`;
  }
  return svg + '</svg>';
}

export function renderBenchmarkPng(summary, meta) {
  const png = new Resvg(renderBenchmarkSvg(summary, meta), {
    fitTo: { mode: 'width', value: 1200 },
    font: { fontFiles: FONTS, loadSystemFonts: false, defaultFontFamily: 'DejaVu Sans' },
  }).render().asPng();
  return png;
}

export function writeBenchmarkPng(slug, summary, meta) {
  const dir = path.join(ASSETS_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'benchmark.png');
  fs.writeFileSync(file, renderBenchmarkPng(summary, meta));
  return file;
}
