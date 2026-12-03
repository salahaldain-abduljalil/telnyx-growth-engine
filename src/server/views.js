// Server-side HTML. No build step: Tailwind CDN + Chart.js CDN. Every number on every page comes from SQLite.
// Client scripts are plain strings (no template literals) so they can be pasted into a <script> safely.
import { methodology } from '../core/benchmark.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const json = (o) => JSON.stringify(o).replace(/</g, '\\u003c');
const n0 = (v) => (v == null ? 'n/a' : Math.round(v).toLocaleString('en-US'));
const usd = (v) => (v == null ? 'unknown' : `$${v.toFixed(2)}`);
/** Escapes text, then turns http(s) URLs into clickable links (the copy button still copies plain text). */
const linkify = (t) => esc(t).replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a class="text-brand underline" target="_blank" rel="noopener noreferrer" href="${u}">${u}</a>`);
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');
const ordinal = (n) => ['1st', '2nd', '3rd'][n - 1] || `${n}th`;

// ------------------------------------------------------------------ shell
const layout = (title, body) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<script src="https://cdn.tailwindcss.com"></script>
<script>tailwind.config={theme:{extend:{colors:{ink:'#0B0F19',panel:'#111829',line:'#1E2740',brand:'#00E3AA',mute:'#8B95AD'},fontFamily:{sans:['"IBM Plex Sans"','system-ui','sans-serif'],display:['"Space Grotesk"','system-ui','sans-serif'],mono:['"IBM Plex Mono"','ui-monospace','monospace']}}}}</script>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet">
<style>
  body{background:#0B0F19}
  .race-bar{transform-origin:left;animation:grow .9s cubic-bezier(.2,.7,.2,1) both}
  @keyframes grow{from{transform:scaleX(0)}}
  @media (prefers-reduced-motion:reduce){.race-bar{animation:none}}
  a:focus-visible,button:focus-visible,textarea:focus-visible{outline:2px solid #00E3AA;outline-offset:2px}
</style>
</head><body class="text-slate-200 font-sans antialiased">${body}</body></html>`;

const mockBanner = (source) => (source === 'mock'
  ? '<div class="bg-red-500/15 border-b border-red-500/40 text-red-300 text-sm text-center py-2 font-medium">MOCK DATA: synthetic numbers for demonstration, not a real measurement.</div>' : '');

const badge = (text, tone = 'mute') => {
  const t = { mute: 'border-line text-mute', brand: 'border-brand/40 text-brand', red: 'border-red-500/50 text-red-300', amber: 'border-amber-500/50 text-amber-300' }[tone];
  return `<span class="inline-block border ${t} rounded px-2 py-0.5 text-xs font-medium">${esc(text)}</span>`;
};

const copyBtn = (id) => `<button type="button" data-copy="${id}" class="text-xs border border-line hover:border-brand hover:text-brand rounded px-2.5 py-1 transition-colors">Copy</button>`;
const COPY_JS = `document.addEventListener('click',function(e){var b=e.target.closest('[data-copy]');if(!b)return;var el=document.getElementById(b.dataset.copy);navigator.clipboard.writeText(el.textContent).then(function(){var t=b.textContent;b.textContent='Copied';setTimeout(function(){b.textContent=t},1200)})});`;

// ------------------------------------------------------------------ landing page
export function landingPage({ slug, run, summary, cfg, landing, curl, starter }) {
  const keys = Object.keys(summary);
  const rank = (field, lower = true) => {
    const vals = keys.filter((k) => summary[k][field] != null).sort((a, b) => (lower ? summary[a][field] - summary[b][field] : summary[b][field] - summary[a][field]));
    return vals.indexOf('telnyx') + 1 || null;
  };
  const t = summary.telnyx;
  const stats = [
    { label: 'Time to first token, p50', value: `${n0(t.ttft_p50_ms)} ms`, rank: rank('ttft_p50_ms') },
    { label: 'End-to-end latency, p95', value: `${n0(t.e2e_p95_ms)} ms`, rank: rank('e2e_p95_ms') },
    { label: 'Output speed', value: `${n0(t.tokens_per_sec_mean)} tok/s`, rank: rank('tokens_per_sec_mean', false) },
    { label: 'Blended cost per 1M tokens', value: usd(t.cost_per_1m_tokens_blended_usd), rank: rank('cost_per_1m_tokens_blended_usd') },
  ];
  const ttftMax = Math.max(...keys.map((k) => summary[k].ttft_p50_ms || 0), 1);
  const race = [...keys].sort((a, b) => (summary[a].ttft_p50_ms ?? 1e9) - (summary[b].ttft_p50_ms ?? 1e9));
  const m = methodology(cfg);
  const date = (run.finished_at || run.created_at || '').slice(0, 10);

  const body = `
${mockBanner(run.source)}
<header class="border-b border-line">
  <div class="max-w-6xl mx-auto px-5 h-14 flex items-center justify-between">
    <a href="/" class="font-display font-semibold text-lg text-white">Telnyx <span class="text-mute font-normal">Inference</span></a>
    <nav class="flex items-center gap-5 text-sm text-mute">
      <a class="hover:text-white hidden sm:inline" href="#benchmark">Benchmark</a>
      <a class="hover:text-white hidden sm:inline" href="#playground">Playground</a>
      <a class="hover:text-white hidden sm:inline" href="#method">Method</a>
      <a href="/cta/${esc(slug)}" class="bg-brand text-ink font-semibold rounded px-3.5 py-1.5 hover:brightness-110">Start building</a>
    </nav>
  </div>
</header>

<section class="max-w-6xl mx-auto px-5 pt-14 pb-12 grid lg:grid-cols-5 gap-10 items-center">
  <div class="lg:col-span-3">
    <p class="text-sm text-mute mb-4">Benchmarked ${esc(date)} on ${esc(String(cfg.prompts * cfg.iterations))} requests per provider</p>
    <h1 class="font-display font-bold text-4xl sm:text-5xl leading-[1.08] text-white tracking-tight">${esc(landing.headline)}</h1>
    <p class="mt-5 text-lg text-slate-300 max-w-2xl leading-relaxed">${esc(landing.summary)}</p>
    <div class="mt-8 flex flex-wrap gap-3">
      <a href="/cta/${esc(slug)}" class="bg-brand text-ink font-semibold rounded px-5 py-3 hover:brightness-110">Start Building on Telnyx</a>
      <a href="#playground" class="border border-line hover:border-brand rounded px-5 py-3 font-medium">Try it live</a>
      <a href="/raw/${esc(slug)}" class="border border-line hover:border-brand rounded px-5 py-3 font-medium">Download raw results</a>
    </div>
  </div>
  <div class="lg:col-span-2 bg-panel border border-line rounded-xl p-6">
    <h2 class="font-display font-semibold text-white">Time to first token, p50</h2>
    <p class="text-sm text-mute mb-5">Shorter bar means the first word appears sooner.</p>
    ${race.map((k) => { const s = summary[k]; const isT = k === 'telnyx'; const w = Math.max(4, ((s.ttft_p50_ms || 0) / ttftMax) * 100);
      return `<div class="mb-4 last:mb-0"><div class="flex justify-between text-sm mb-1.5"><span class="${isT ? 'text-white font-semibold' : 'text-mute'}">${esc(s.label)}</span><span class="font-mono ${isT ? 'text-brand' : 'text-slate-300'}">${n0(s.ttft_p50_ms)} ms</span></div>
      <div class="h-3 rounded bg-line"><div class="race-bar h-3 rounded ${isT ? 'bg-brand' : 'bg-slate-500'}" style="width:${w}%"></div></div></div>`; }).join('')}
  </div>
</section>

<section class="max-w-6xl mx-auto px-5">
  <dl class="grid grid-cols-2 lg:grid-cols-4 border border-line rounded-xl bg-panel">
    ${stats.map((x, i) => `<div class="p-5 ${i % 2 ? 'border-l border-line' : ''} ${i > 1 ? 'border-t lg:border-t-0 border-line' : ''} ${i === 2 ? 'lg:border-l border-line' : ''}">
      <dt class="text-sm text-mute">${esc(x.label)}</dt>
      <dd class="font-display text-2xl font-semibold text-white mt-1">${esc(x.value)}</dd>
      <dd class="text-sm mt-1 ${x.rank === 1 ? 'text-brand' : 'text-mute'}">${x.rank ? `${ordinal(x.rank)} of ${keys.length}` : 'not comparable'}</dd></div>`).join('')}
  </dl>
</section>

<section id="benchmark" class="max-w-6xl mx-auto px-5 pt-16">
  <h2 class="font-display text-2xl font-semibold text-white">How the ${keys.length === 2 ? 'two' : keys.length === 3 ? 'three' : keys.length} providers compare</h2>
  <p class="text-mute mt-2 max-w-2xl">Same prompts, same settings, same time window. Every provider appears in every chart, including the ones where Telnyx is not first.</p>
  <div class="grid md:grid-cols-2 gap-5 mt-7">
    <figure class="bg-panel border border-line rounded-xl p-5"><figcaption class="text-sm text-slate-300 mb-3">End-to-end latency, p50 and p95 (ms, lower is better)</figcaption><canvas id="c-e2e" height="190"></canvas></figure>
    <figure class="bg-panel border border-line rounded-xl p-5"><figcaption class="text-sm text-slate-300 mb-3">Time to first token, p50 and p95 (ms, lower is better)</figcaption><canvas id="c-ttft" height="190"></canvas></figure>
    <figure class="bg-panel border border-line rounded-xl p-5"><figcaption class="text-sm text-slate-300 mb-3">Output speed (tokens per second, higher is better)</figcaption><canvas id="c-tps" height="190"></canvas></figure>
    <figure class="bg-panel border border-line rounded-xl p-5"><figcaption class="text-sm text-slate-300 mb-3">Blended cost per 1M tokens (USD, lower is better)</figcaption><canvas id="c-cost" height="190"></canvas><p id="c-cost-note" class="hidden text-sm text-amber-300 mt-3">Pricing is not documented for every provider in this run, so cost is not charted.</p></figure>
  </div>
  <div class="overflow-x-auto mt-7 border border-line rounded-xl">
    <table class="w-full text-sm">
      <thead class="bg-panel text-mute text-left"><tr>${['Provider', 'Model', 'OK', 'Error rate', 'TTFT p50', 'TTFT p95', 'E2E p50', 'E2E p95', 'tok/s', '$ per 1M'].map((h) => `<th class="px-3 py-2.5 font-medium whitespace-nowrap">${h}</th>`).join('')}</tr></thead>
      <tbody class="font-mono">${keys.map((k) => { const s = summary[k]; return `<tr class="border-t border-line ${k === 'telnyx' ? 'text-white' : 'text-slate-300'}">
        <td class="px-3 py-2.5 font-sans font-medium whitespace-nowrap">${esc(s.label)}</td><td class="px-3 py-2.5">${esc(s.model)}</td><td class="px-3 py-2.5">${s.ok}/${s.requests}</td><td class="px-3 py-2.5">${s.error_rate_pct}%</td>
        <td class="px-3 py-2.5">${n0(s.ttft_p50_ms)}</td><td class="px-3 py-2.5">${n0(s.ttft_p95_ms)}</td><td class="px-3 py-2.5">${n0(s.e2e_p50_ms)}</td><td class="px-3 py-2.5">${n0(s.e2e_p95_ms)}</td>
        <td class="px-3 py-2.5">${n0(s.tokens_per_sec_mean)}</td><td class="px-3 py-2.5">${usd(s.cost_per_1m_tokens_blended_usd)}</td></tr>`; }).join('')}</tbody>
    </table>
  </div>
</section>

<section id="playground" class="max-w-6xl mx-auto px-5 pt-16">
  <h2 class="font-display text-2xl font-semibold text-white">Run ${esc(run.model.split('/').pop())} yourself</h2>
  <p class="text-mute mt-2 max-w-2xl">This calls Telnyx Inference directly. Responses are capped at 300 tokens and each visitor gets 5 runs per minute.</p>
  <div class="grid lg:grid-cols-2 gap-5 mt-7">
    <div class="bg-panel border border-line rounded-xl p-5 flex flex-col">
      <label for="pg-prompt" class="text-sm text-slate-300 mb-2">Prompt</label>
      <textarea id="pg-prompt" rows="6" maxlength="1000" class="flex-1 bg-ink border border-line rounded p-3 font-mono text-sm focus:border-brand">Write a Python function that retries an HTTP request with exponential backoff.</textarea>
      <div class="mt-3 flex items-center gap-3"><button id="pg-run" type="button" class="bg-brand text-ink font-semibold rounded px-4 py-2 hover:brightness-110 disabled:opacity-50">Run prompt</button><span id="pg-note" class="text-sm text-mute" aria-live="polite"></span></div>
    </div>
    <div class="bg-panel border border-line rounded-xl p-5"><p class="text-sm text-slate-300 mb-2">Response</p><pre id="pg-out" class="font-mono text-sm whitespace-pre-wrap min-h-[10rem] text-slate-200"></pre></div>
  </div>
</section>

<section id="build" class="max-w-6xl mx-auto px-5 pt-16">
  <h2 class="font-display text-2xl font-semibold text-white">Call it from your own code</h2>
  <div class="grid lg:grid-cols-2 gap-5 mt-7">
    <div class="bg-panel border border-line rounded-xl p-5"><div class="flex justify-between items-center mb-3"><p class="text-sm text-slate-300">cURL</p>${copyBtn('curl-snippet')}</div>
      <pre id="curl-snippet" class="font-mono text-xs whitespace-pre-wrap break-all text-slate-200">${esc(curl)}</pre></div>
    <div class="bg-panel border border-line rounded-xl p-5 flex flex-col justify-between"><div><div class="flex justify-between items-center mb-2"><p class="text-sm text-slate-300">Starter app (Node.js 18+)</p>${copyBtn('starter-code')}</div><p class="text-mute text-sm">One file, already set to ${esc(run.model)} and streaming. Copy it, add your API key and run it.</p>
        <details class="mt-3"><summary class="cursor-pointer text-sm text-brand">View code</summary><pre id="starter-code" class="font-mono text-xs whitespace-pre-wrap break-all text-slate-200 mt-3 max-h-72 overflow-auto">${esc(starter)}</pre></details></div>
      <div class="mt-5 flex flex-wrap gap-3"><a href="/models/${esc(slug)}/starter.js" download class="border border-line hover:border-brand rounded px-4 py-2 text-sm font-medium">Download starter.js</a><a href="/cta/${esc(slug)}" class="bg-brand text-ink font-semibold rounded px-4 py-2 text-sm hover:brightness-110">Get an API key</a></div></div>
  </div>
</section>

<section id="method" class="max-w-6xl mx-auto px-5 pt-16 pb-20">
  <h2 class="font-display text-2xl font-semibold text-white">Methodology and pricing sources</h2>
  <div class="grid lg:grid-cols-2 gap-5 mt-7">
    <div class="bg-panel border border-line rounded-xl p-5"><h3 class="font-medium text-white mb-3">How we measured</h3>
      <dl class="space-y-2.5 text-sm">${['design', 'identical_inputs', 'ttft', 'e2e', 'tokens_per_sec', 'percentiles', 'retries', 'concurrency'].map((k) => `<div><dt class="text-mute">${esc(k.replace(/_/g, ' '))}</dt><dd class="text-slate-300">${esc(m[k])}</dd></div>`).join('')}</dl></div>
    <div class="space-y-5">
      <div class="bg-panel border border-line rounded-xl p-5"><h3 class="font-medium text-white mb-3">Pricing sources</h3>
        <table class="w-full text-sm"><thead class="text-mute text-left"><tr><th class="py-1 font-medium">Provider</th><th class="py-1 font-medium">In / out per 1M</th><th class="py-1 font-medium">Source</th></tr></thead><tbody>
        ${keys.map((k) => { const p = summary[k].price_per_1m; const src = p?.source || '';
          return `<tr class="border-t border-line align-top"><td class="py-2 pr-3">${esc(summary[k].label)}</td><td class="py-2 pr-3 font-mono">${p ? `$${p.input} / $${p.output}` : 'unknown'}</td><td class="py-2 break-all">${!p ? '<span class="text-amber-300">not documented</span>' : /^https?:\/\//.test(src) ? (() => { const [url, ...rest] = src.split(/\s+/); return `<a class="text-brand underline" href="${esc(url)}" rel="noopener">${esc(url)}</a>${rest.length ? ` <span class="text-mute">${esc(rest.join(' '))}</span>` : ''}`; })() : esc(src)}</td></tr>`; }).join('')}
        </tbody></table>
        <p class="text-xs text-mute mt-3">${esc(m.cost)}</p></div>
      <div class="bg-panel border border-line rounded-xl p-5"><h3 class="font-medium text-white mb-3">Limitations</h3><ul class="list-disc pl-5 space-y-1.5 text-sm text-slate-300">${m.limitations.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
        <p class="text-sm mt-4"><a class="text-brand underline" href="/raw/${esc(slug)}">Download every request as JSON</a></p></div>
    </div>
  </div>
  <p class="text-xs text-mute mt-8">If you arrived from a tracked link, a first-party cookie (ref_code) is stored for 7 days to attribute sign-ups to that link. No personal data is collected.</p>
</section>

<script src="https://cdn.jsdelivr.net/npm/chart.js@4"></script>
<script>${chartScript(summary)}</script>
<script>${playgroundScript(slug)}</script>
<script>${COPY_JS}</script>`;
  return layout(`${landing.headline}`, body);
}

function chartScript(summary) {
  return `var S=${json(summary)};var order=Object.keys(S);var L=order.map(function(k){return S[k].label});
function col(a){return order.map(function(k){return k==='telnyx'?'#00E3AA'+a:'#6B7694'+a})}
function vals(f){return order.map(function(k){return S[k][f]})}
Chart.defaults.color='#8B95AD';Chart.defaults.font.family='IBM Plex Sans';
function bar(id,sets){new Chart(document.getElementById(id),{type:'bar',data:{labels:L,datasets:sets},options:{plugins:{legend:{display:sets.length>1}},scales:{x:{grid:{display:false}},y:{beginAtZero:true,grid:{color:'#1E2740'}}}}})}
bar('c-e2e',[{label:'p50',data:vals('e2e_p50_ms'),backgroundColor:col('')},{label:'p95',data:vals('e2e_p95_ms'),backgroundColor:col('66')}]);
bar('c-ttft',[{label:'p50',data:vals('ttft_p50_ms'),backgroundColor:col('')},{label:'p95',data:vals('ttft_p95_ms'),backgroundColor:col('66')}]);
bar('c-tps',[{label:'tokens/s',data:vals('tokens_per_sec_mean'),backgroundColor:col('')}]);
if(vals('cost_per_1m_tokens_blended_usd').every(function(v){return v!=null})){bar('c-cost',[{label:'$ per 1M',data:vals('cost_per_1m_tokens_blended_usd'),backgroundColor:col('')}])}else{document.getElementById('c-cost').classList.add('hidden');document.getElementById('c-cost-note').classList.remove('hidden')}`;
}

function playgroundScript(slug) {
  return `var SLUG=${json(slug)};var btn=document.getElementById('pg-run'),out=document.getElementById('pg-out'),note=document.getElementById('pg-note');
btn.onclick=async function(){out.textContent='';note.textContent='Running...';btn.disabled=true;
try{var r=await fetch('/api/playground/'+SLUG,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:document.getElementById('pg-prompt').value})});
if(!r.ok){var j=await r.json().catch(function(){return {}});note.textContent=j.error||('Request failed ('+r.status+')');return}
var rd=r.body.getReader(),dec=new TextDecoder(),buf='';
for(;;){var x=await rd.read();if(x.done)break;buf+=dec.decode(x.value,{stream:true});var i;
while((i=buf.indexOf('\\n\\n'))>=0){var ev=buf.slice(0,i);buf=buf.slice(i+2);if(ev.indexOf('data:')!==0)continue;var d=JSON.parse(ev.slice(5));
if(d.t)out.textContent+=d.t;if(d.error)note.textContent='Error: '+d.error;if(d.done)note.textContent=d.mock?'Mock stream: no live API key is configured on this server.':'Done. Live Telnyx Inference response.'}}
}catch(e){note.textContent='Network error. Check your connection and run it again.'}finally{btn.disabled=false}};`;
}

// ------------------------------------------------------------------ admin shell (campaign + report + index)
const adminNav = (slug, active) => `<header class="border-b border-line"><div class="max-w-6xl mx-auto px-5 h-14 flex items-center justify-between">
  <a href="/" class="font-display font-semibold text-white">Growth Engine</a>
  ${slug ? `<nav class="flex gap-5 text-sm">${[['Landing page', `/models/${slug}`, 'landing'], ['Campaign review', `/campaigns/${slug}`, 'campaign'], ['Conversion report', `/reports/${slug}`, 'report']].map(([l, h, k]) => `<a href="${esc(h)}" class="${active === k ? 'text-brand' : 'text-mute hover:text-white'}">${l}</a>`).join('')}</nav>` : ''}
</div></header>`;

export function indexPage(models) {
  return layout('Growth Engine', `${adminNav(null)}<main class="max-w-6xl mx-auto px-5 py-12">
  <h1 class="font-display text-3xl font-semibold text-white">Benchmarked models</h1>
  <p class="text-mute mt-2">Run a new one with <code class="font-mono text-slate-300">node src/cli.js run --model &lt;id&gt;</code> or <code class="font-mono text-slate-300">POST /api/runs</code>.</p>
  ${models.length ? `<div class="mt-8 grid gap-3">${models.map((r) => `<div class="bg-panel border border-line rounded-xl p-5 flex flex-wrap items-center justify-between gap-3">
    <div><p class="font-medium text-white">${esc(r.model)}</p><p class="text-sm text-mute mt-1">${esc((r.finished_at || '').slice(0, 16))} UTC, run #${r.id}, ${r.resumes} resumes</p></div>
    <div class="flex items-center gap-3">${badge(r.source, r.source === 'mock' ? 'red' : 'brand')}${badge(r.status.replace(/_/g, ' '), r.status === 'completed' ? 'brand' : 'amber')}
    <a class="text-sm text-brand underline" href="/models/${esc(r.slug)}">Landing page</a><a class="text-sm text-brand underline" href="/campaigns/${esc(r.slug)}">Campaign</a><a class="text-sm text-brand underline" href="/reports/${esc(r.slug)}">Report</a></div></div>`).join('')}</div>`
    : '<p class="mt-8 text-slate-300">No benchmark has finished yet. Run the command above, then reload this page.</p>'}
  </main>`);
}

export function notFoundPage(message) {
  return layout('Not found', `${adminNav(null)}<main class="max-w-3xl mx-auto px-5 py-20"><h1 class="font-display text-3xl font-semibold text-white">Page not found</h1><p class="text-slate-300 mt-3">${esc(message)}</p><p class="mt-6"><a class="text-brand underline" href="/">See benchmarked models</a></p></main>`);
}

// ------------------------------------------------------------------ campaign review
const xLength = (t) => t.replace(/https?:\/\/\S+/g, 'x'.repeat(23)).length;

const READONLY_NOTE = `<div class="mt-5 border border-line bg-panel text-slate-300 rounded-lg p-4 text-sm max-w-3xl"><p class="font-medium text-white">Read-only view</p><p class="mt-1">Anyone can read this page. The controls (approve, simulate and clear test traffic) are hidden here and their API endpoints reject requests without the admin token. Per-user roles are not built; a login or SSO check in front of these controls is the natural next step.</p></div>`;

const OPEN_NOTE = `<div class="mt-5 border border-amber-500/40 bg-amber-500/10 text-amber-200 rounded-lg p-4 text-sm max-w-3xl"><p class="font-medium">Demo mode: controls are open to everyone</p><p class="mt-1">Approve, simulate and clear test traffic work for any visitor so this deployment can be tried without credentials. Approving is internal only and posts nothing. Separating admins (who control) from read-only viewers needs a decision on who gets which role, so we would coordinate that with you; starting benchmark runs stays admin-only.</p></div>`;

export function campaignPage({ slug, run, campaign, items, isAdmin = false, openControls = false }) {
  const posts = items.filter((i) => i.kind === 'post');
  const replies = items.filter((i) => i.kind === 'reply').sort((a, b) => (b.meta.score || 0) - (a.meta.score || 0));
  const mock = campaign.source === 'mock';
  const approveBtn = (i) => i.status === 'approved' ? badge('approved', 'brand')
    : !isAdmin ? '<span class="text-xs text-mute">Read-only view</span>'
    : mock ? '<span class="text-xs text-mute">Mock data cannot be approved</span>'
    : `<button type="button" data-approve="${i.id}" class="text-xs bg-brand text-ink font-semibold rounded px-2.5 py-1 hover:brightness-110">Approve for posting</button>`;

  const card = (i, extra) => `<article class="bg-panel border border-line rounded-xl p-5">
    <div class="flex flex-wrap items-center gap-2 mb-3">${extra}${badge(i.generator === 'llm' ? 'written by model' : 'template', i.generator === 'llm' ? 'brand' : 'mute')}${badge(i.status, i.status === 'approved' ? 'brand' : 'amber')}</div>
    <p id="t-${i.id}" class="whitespace-pre-wrap text-slate-100 leading-relaxed">${linkify(i.text)}</p>
    <p class="text-xs mt-3 ${xLength(i.text) > 280 ? 'text-red-300' : 'text-mute'}">${xLength(i.text)} of 280 characters, link counts as 23</p>
    <p class="text-xs text-mute mt-1 break-all">Tracking link: <a class="font-mono text-brand underline" target="_blank" rel="noopener noreferrer" href="${esc(i.meta.tracking_url)}">${esc(i.meta.tracking_url)}</a></p>
    ${i.kind === 'reply' ? `<div class="mt-4 border-t border-line pt-4"><p class="text-xs text-mute mb-1">Replying to <a class="text-brand underline" target="_blank" rel="noopener noreferrer" href="${esc(i.meta.conversation_url)}">@${esc(i.meta.author)}</a>${i.meta.mock ? ' (fabricated mock conversation)' : ''}</p><p class="text-sm text-slate-300 italic">${esc(i.meta.conversation_text)}</p></div>` : ''}
    <div class="mt-4 flex items-center gap-3">${copyBtn('t-' + i.id)}${approveBtn(i)}</div></article>`;

  const body = `${mockBanner(campaign.source)}${adminNav(slug, 'campaign')}
<main class="max-w-6xl mx-auto px-5 py-10">
  <h1 class="font-display text-3xl font-semibold text-white">Campaign for ${esc(run.model)}</h1>
  <p class="text-mute mt-2 max-w-3xl">Everything here is a draft. Nothing is posted or sent from this system; copy the text after review and publish it yourself.</p>
  ${openControls ? OPEN_NOTE : isAdmin ? '' : READONLY_NOTE}
  ${campaign.limitation ? `<div class="mt-5 border border-amber-500/40 bg-amber-500/10 text-amber-200 rounded-lg p-4 text-sm"><p class="font-medium">Conversation discovery limitation</p><p class="mt-1">${esc(campaign.limitation)}</p></div>` : ''}

  <h2 class="font-display text-xl font-semibold text-white mt-10">Posts</h2>
  <div class="grid lg:grid-cols-3 gap-5 mt-4">${posts.map((p) => card(p, badge(`hook: ${p.hook}`, 'mute') + (p.meta.media ? badge('attach graphic', 'brand') : ''))).join('')}</div>

  <h2 class="font-display text-xl font-semibold text-white mt-12">Benchmark graphic</h2>
  <div class="mt-4 bg-panel border border-line rounded-xl p-5 max-w-3xl"><img src="/assets/${esc(slug)}/benchmark.png" alt="Benchmark comparison card" class="rounded-lg w-full border border-line">
    <a class="inline-block mt-4 border border-line hover:border-brand rounded px-4 py-2 text-sm font-medium" href="/assets/${esc(slug)}/benchmark.png" download="${esc(slug)}-benchmark.png">Download PNG</a></div>

  <h2 class="font-display text-xl font-semibold text-white mt-12">Replies to relevant conversations</h2>
  <p class="text-mute mt-1 text-sm">Ranked by relevance: topic match, buying intent, engagement and recency.</p>
  <div class="grid lg:grid-cols-2 gap-5 mt-4">${replies.length ? replies.map((r, idx) => card(r, badge(`#${idx + 1}`, 'mute') + badge(`score ${r.meta.score}`, 'brand') + `<span class="text-xs text-mute">topic ${r.meta.breakdown?.topic}, intent ${r.meta.breakdown?.intent}, engagement ${r.meta.breakdown?.engagement}, recency ${r.meta.breakdown?.recency}</span>`)).join('')
    : '<p class="text-slate-300">No conversations qualified. See the limitation above.</p>'}</div>
</main>
<script>${COPY_JS}
document.addEventListener('click',function(e){var b=e.target.closest('[data-approve]');if(!b)return;b.disabled=true;fetch('/api/items/'+b.dataset.approve+'/approve',{method:'POST'}).then(function(r){if(r.ok)location.reload();else{b.disabled=false;b.textContent='Failed, retry'}})});</script>`;
  return layout(`Campaign: ${run.model}`, body);
}

// ------------------------------------------------------------------ conversion report
export function reportPage({ slug, run, campaign, items, live, test, isAdmin = false, openControls = false }) {
  const mock = campaign.source === 'mock';
  const labelFor = (i) => (i.kind === 'post' ? `Post: ${i.hook}` : `Reply to @${i.meta.author}`);
  const zero = { clicks: 0, views: 0, playground: 0, success: 0, signups: 0 };
  const build = (rows) => {
    const by = new Map(rows.map((r) => [r.tracking_code, r]));
    const lines = items.map((i) => ({ label: labelFor(i), code: i.tracking_code, ...(by.get(i.tracking_code) || zero) }));
    lines.push({ label: 'Direct (no tracking link)', code: null, ...(by.get(null) || zero) });
    const sum = (ls) => ls.reduce((t, l) => Object.fromEntries(Object.keys(zero).map((k) => [k, t[k] + l[k]])), { ...zero });
    const total = sum(lines);
    const tracked = sum(lines.filter((l) => l.code));   // Direct visits have no click, so rates that start from clicks use tracked rows only
    return { lines, total, tracked };
  };
  const table = (title, tone, note, data) => {
    const { lines, total, tracked } = build(data);
    const best = Math.max(...lines.filter((l) => l.code).map((l) => (l.views ? l.signups / l.views : 0)), 0);
    const row = (l, strong) => `<tr class="border-t border-line ${strong ? 'bg-ink font-medium text-white' : ''}">
      <td class="px-3 py-2.5 font-sans whitespace-nowrap">${esc(l.label)}${l.code ? ` <span class="text-mute font-mono text-xs">${esc(l.code)}</span>` : ''}</td>
      ${[l.clicks, l.views, l.playground, l.success, l.signups].map((v) => `<td class="px-3 py-2.5 text-right">${v}</td>`).join('')}
      <td class="px-3 py-2.5 text-right">${pct(l.cv ?? l.views, l.clicks)}</td><td class="px-3 py-2.5 text-right">${pct(l.playground, l.views)}</td><td class="px-3 py-2.5 text-right">${pct(l.success, l.playground)}</td>
      <td class="px-3 py-2.5 text-right ${l.code && l.views && best > 0 && l.signups / l.views === best ? 'text-brand font-semibold' : ''}">${pct(l.signups, l.views)}</td><td class="px-3 py-2.5 text-right">${pct(l.cs ?? l.signups, l.clicks)}</td></tr>`;
    return `<section class="mt-10"><div class="flex flex-wrap items-center gap-3"><h2 class="font-display text-xl font-semibold text-white">${title}</h2>${badge(tone === 'red' ? 'TEST DATA: synthetic traffic' : 'real visitors', tone)}</div>
      <p class="text-sm text-mute mt-1">${note}</p>
      <div class="overflow-x-auto mt-4 border border-line rounded-xl bg-panel"><table class="w-full text-sm"><thead class="text-mute"><tr class="text-right">
        <th class="px-3 py-2.5 text-left font-medium">Source</th>${['Clicks', 'Page views', 'Playground users', 'Inference OK', 'Signup clicks', 'Click to view', 'View to playground', 'Playground to OK', 'View to signup', 'Click to signup'].map((h) => `<th class="px-3 py-2.5 font-medium whitespace-nowrap">${h}</th>`).join('')}</tr></thead>
        <tbody class="font-mono">${lines.map((l) => row(l)).join('')}${row({ label: 'Total', code: null, ...total, cv: tracked.views, cs: tracked.signups }, true)}</tbody></table></div>
      <p class="text-xs text-mute mt-2">In the Total row, the two rates that start from clicks use tracked sources only: Direct visits have no click, so counting them would push the rate above 100%.</p></section>`;
  };

  const body = `${mockBanner(campaign.source)}${adminNav(slug, 'report')}
<main class="max-w-6xl mx-auto px-5 py-10">
  <h1 class="font-display text-3xl font-semibold text-white">Conversion report for ${esc(run.model)}</h1>
  <p class="text-mute mt-2 max-w-3xl">Each row is one tracking link. Counts are distinct visitor sessions that reached each stage, so a refresh or a second prompt does not inflate them.</p>
  ${openControls ? OPEN_NOTE : isAdmin ? '' : READONLY_NOTE}
  ${!isAdmin ? '' : `<div class="mt-5 flex flex-wrap gap-3">
    <button id="sim" type="button" class="bg-brand text-ink font-semibold rounded px-4 py-2 hover:brightness-110 disabled:opacity-50">Simulate Test Traffic</button>
    <button id="clr" type="button" class="border border-line hover:border-red-400 rounded px-4 py-2 font-medium">Clear test traffic</button>
    <span id="msg" class="self-center text-sm text-mute" aria-live="polite"></span>
  </div>`}
  ${mock ? '<p class="mt-4 text-sm text-red-300">This campaign was built from mock benchmark data, so even the "real visitors" table only shows clicks on mock links.</p>' : ''}
  ${table('Live traffic', 'brand', 'Visitors who arrived through a tracking link or directly. Empty until real people click.', live)}
  ${table('Simulated test traffic', 'red', 'Generated by the button above to demonstrate attribution. Synthetic, stored with is_test=1 and never added to the live table.', test)}
  <section class="mt-10 bg-panel border border-line rounded-xl p-5 text-sm text-slate-300 max-w-3xl"><h2 class="font-medium text-white mb-2">How attribution works</h2>
    <ul class="list-disc pl-5 space-y-1.5"><li>A click on <span class="font-mono">/t/&lt;code&gt;</span> is recorded and sets a ref_code cookie for 7 days, then redirects to the landing page.</li><li>Page views, playground runs, successful inference calls and signup clicks inherit that cookie. The latest link clicked wins (last touch).</li><li>Visitors without the cookie count as Direct. A link for a different model is never credited.</li></ul></section>
</main>
${!isAdmin ? '' : `<script>var SLUG=${json(slug)};var msg=document.getElementById('msg');
function act(btn,url,method,text){btn.disabled=true;msg.textContent='Working...';fetch(url,{method:method}).then(function(r){return r.json()}).then(function(j){msg.textContent=text(j);setTimeout(function(){location.reload()},600)}).catch(function(){msg.textContent='Request failed. Try again.';btn.disabled=false})}
document.getElementById('sim').onclick=function(){act(this,'/api/reports/'+SLUG+'/simulate','POST',function(j){return 'Added '+j.events+' synthetic events across '+j.sessions+' sessions.'})};
document.getElementById('clr').onclick=function(){act(this,'/api/reports/'+SLUG+'/simulate','DELETE',function(j){return 'Removed '+j.removed+' test events.'})};</script>`}`;
  return layout(`Report: ${run.model}`, body);
}

// ------------------------------------------------------------------ downloadable starter app
export function starterApp({ model, baseUrl, serviceTier }) {
  return [
    `// Telnyx Inference starter, streaming chat completion with ${model.replace(/[\r\n]/g, ' ')}`,
    '// Run:  TELNYX_API_KEY=your_key node starter.js "your prompt"   (Node 18+)',
    `const MODEL = ${JSON.stringify(model)};`,
    `const API_URL = ${JSON.stringify(baseUrl + '/chat/completions')};`,
    'const prompt = process.argv[2] || "Explain time to first token in one paragraph.";',
    'if (!process.env.TELNYX_API_KEY) { console.error("Set TELNYX_API_KEY first."); process.exit(1); }',
    '',
    'const res = await fetch(API_URL, {',
    '  method: "POST",',
    '  headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.env.TELNYX_API_KEY },',
    '  body: JSON.stringify({ model: MODEL, stream: true, max_tokens: 300,' + (serviceTier ? ` service_tier: ${JSON.stringify(serviceTier)},` : '') + ' messages: [{ role: "user", content: prompt }] }),',
    '});',
    'if (!res.ok) { console.error(res.status, await res.text()); process.exit(1); }',
    '',
    'const decoder = new TextDecoder();',
    'let buf = "";',
    'for await (const chunk of res.body) {',
    '  buf += decoder.decode(chunk, { stream: true });',
    '  let i;',
    '  while ((i = buf.indexOf("\\n")) >= 0) {',
    '    const line = buf.slice(0, i).trim();',
    '    buf = buf.slice(i + 1);',
    '    if (!line.startsWith("data:")) continue;',
    '    const data = line.slice(5).trim();',
    '    if (data === "[DONE]") break;',
    '    try { process.stdout.write(JSON.parse(data).choices?.[0]?.delta?.content || ""); } catch {}',
    '  }',
    '}',
    'console.log();',
    '',
  ].join('\n');
}

export const curlSnippet = ({ model, baseUrl, serviceTier }) => [
  `curl -N ${baseUrl}/chat/completions \\`,
  '  -H "Authorization: Bearer $TELNYX_API_KEY" \\',
  '  -H "Content-Type: application/json" \\',
  `  -d '${JSON.stringify({ model, stream: true, max_tokens: 300, ...(serviceTier ? { service_tier: serviceTier } : {}), messages: [{ role: 'user', content: 'Write a haiku about low latency.' }] })}'`,
].join('\n');