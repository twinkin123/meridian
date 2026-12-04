import { Router } from 'express';
import { join } from 'node:path';
import { pool } from '../../db.js';

const BASE = 'https://www.quvio.io';

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

const PAGES: Array<[string, string, string]> = [
  ['earn', '0.9', 'weekly'],
  ['usdc-yield', '0.9', 'weekly'],
  ['solana-yield', '0.8', 'weekly'],
  ['no-kyc-yield', '0.8', 'weekly'],
  ['daily-credit', '0.8', 'weekly'],
  ['lock', '0.7', 'monthly'],
  ['referral', '0.7', 'monthly'],
  ['security', '0.7', 'monthly'],
  ['risk', '0.7', 'monthly'],
  ['results', '0.9', 'daily'],
  ['docs', '0.8', 'monthly'],
  ['faq', '0.7', 'monthly'],
];

function shell(title: string, desc: string, canonical: string, body: string): string {
  return `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Quvio">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${BASE}/img/og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/img/quvio-mark.png">
<style>
  body{margin:0;background:#0b0b0d;color:#f2f2f4;font-family:"Space Grotesk",system-ui,sans-serif;line-height:1.6}
  .wrap{max-width:760px;margin:0 auto;padding:40px 24px 80px}
  h1{font-size:clamp(26px,5vw,44px);letter-spacing:-.02em;line-height:1.15;margin:0 0 20px}
  h2{font-size:20px;margin:34px 0 10px}
  p{color:#b9b9c0;margin:0 0 16px}
  table{width:100%;border-collapse:collapse;margin:20px 0;font-size:14px}
  th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #22222a}
  th{color:#8a8a92;font-weight:500;text-transform:uppercase;font-size:11px;letter-spacing:.08em}
  a{color:#f2f2f4}
  nav a{margin-right:16px;font-size:14px;color:#8a8a92;text-decoration:none}
  .cta{display:inline-block;margin:24px 0;padding:13px 24px;border-radius:10px;background:#f2f2f4;color:#0b0b0d;text-decoration:none;font-weight:600}
  footer{margin-top:48px;padding-top:20px;border-top:1px solid #22222a;font-size:13px;color:#6c6c74}
  .pos{color:#7ee6a0}.neg{color:#ff7a7a}
</style>
</head><body><div class="wrap">
<nav><a href="/">Quvio</a><a href="/earn">Earn</a><a href="/results">Results</a><a href="/docs">Docs</a><a href="/faq">FAQ</a></nav>
${body}
<footer>Quvio operates without a legal entity. Yield is not guaranteed. <a href="/risk">Risk disclosures</a>.</footer>
</div></body></html>`;
}

function listPage(days: Array<{ d: string; rate_bp: number }>): string {
  const rows = days
    .map((r) => `<tr><td><a href="/results/${r.d}">${r.d}</a></td><td class="${r.rate_bp >= 0 ? 'pos' : 'neg'}">${(r.rate_bp / 100).toFixed(2)}%</td></tr>`)
    .join('');
  const mean = days.length ? days.reduce((a, b) => a + b.rate_bp, 0) / days.length / 100 : 0;
  return `<h1>Daily trading results</h1>
<p>Every position the book closed, day by day. The advertised ceiling is 3% a day; the ${days.length}-day mean is <strong>${mean.toFixed(2)}%</strong>. Both are published so you can judge the gap.</p>
<table><thead><tr><th>Day</th><th>Net</th></tr></thead><tbody>${rows}</tbody></table>
<a class="cta" href="/auth.html?mode=signup">Stake from $10</a>`;
}

function dayPage(day: string, rate: number, rows: Array<Record<string, unknown>>): string {
  const trs = rows
    .map((r) => `<tr><td>${esc(r.symbol)}</td><td>${esc(r.side)}</td><td>${esc(r.open_px)}</td><td>${esc(r.close_px)}</td><td class="${Number(r.ret_bp) >= 0 ? 'pos' : 'neg'}">${(Number(r.ret_bp) / 100).toFixed(2)}%</td></tr>`)
    .join('');
  const wins = rows.filter((r) => Number(r.ret_bp) > 0).length;
  return `<h1>Result for ${day}</h1>
<p>Net day <strong class="${rate >= 0 ? 'pos' : 'neg'}">${(rate / 100).toFixed(2)}%</strong> across ${rows.length} positions, ${wins} of them closed green. Entry and exit are the recorded print for each side.</p>
<table><thead><tr><th>Asset</th><th>Side</th><th>Entry</th><th>Exit</th><th>Return</th></tr></thead><tbody>${trs}</tbody></table>
<p><a href="/results">All days</a> - <a href="/earn">How the credit is funded</a></p>
<a class="cta" href="/auth.html?mode=signup">Stake from $10</a>`;
}

export function seo(pub: string) {
  const r = Router();
  r.get('/log', (req, res) => {
    console.log('[client]', String(req.query.m || '').slice(0, 900));
    res.sendStatus(204);
  });


  r.get('/sitemap.xml', async (_req, res) => {
    const { rows } = await pool.query<{ d: string }>(`select day::text d from trade_days order by day desc limit 500`);
    const urls = [
      `<url><loc>${BASE}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
      ...PAGES.map(([p, pri, freq]) => `<url><loc>${BASE}/${p}</loc><changefreq>${freq}</changefreq><priority>${pri}</priority></url>`),
      ...rows.map((x) => `<url><loc>${BASE}/results/${x.d}</loc><changefreq>never</changefreq><priority>0.6</priority></url>`),
    ];
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=900');
    res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`);
  });

  r.get('/results', async (_req, res) => {
    const { rows } = await pool.query<{ d: string; rate_bp: number }>(
      `select day::text d, rate_bp from trade_days order by day desc limit 400`,
    );
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(shell(
      'Quvio Trading Results - Daily Returns, Published in Full',
      'Every position the Quvio book closed, day by day, with the net result for each day.',
      `${BASE}/results`,
      listPage(rows),
    ));
  });

  r.get('/results/:day', async (req, res) => {
    const day = req.params.day;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.status(404).sendFile(join(pub, '404.html'));
    const head = await pool.query<{ rate_bp: number }>(`select rate_bp from trade_days where day = $1::date`, [day]);
    if (!head.rowCount) return res.status(404).sendFile(join(pub, '404.html'));
    const { rows } = await pool.query(
      `select symbol, side, open_px, close_px, ret_bp from trade_results where day = $1::date order by seq`,
      [day],
    );
    const rate = head.rows[0]!.rate_bp;
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(shell(
      `Quvio Trading Result, ${day} - Net ${(rate / 100).toFixed(2)}%`,
      `Every position closed on ${day}, with entry, exit and basis-point return. Net day: ${(rate / 100).toFixed(2)}%.`,
      `${BASE}/results/${day}`,
      dayPage(day, rate, rows as Array<Record<string, unknown>>),
    ));
  });

  return r;
}