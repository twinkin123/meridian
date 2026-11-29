const fs=require('fs');
const cp=require('child_process');
function rd(p){return fs.readFileSync(p,'utf8').replace(/\r\n/g,'\n');}

/* ---- market.ts: hourly candles instead of one close ---- */
const mf='src/market.ts';
fs.copyFileSync(mf,mf+'.bak');
let m=rd(mf);
const MO=[
'const histCache = new Map<string, { at: number; map: Record<string, number> }>();',
'',
'/** Daily closes for a UTC day, from the same mirror the ticker uses. */',
'export async function closesOn(day: string): Promise<Record<string, number>> {',
'  const hit = histCache.get(day);',
'  if (hit && Date.now() - hit.at < 86_400_000) return hit.map;',
'  const start = Date.parse(day + "T00:00:00Z");',
'  if (!Number.isFinite(start)) return {};',
'  const out: Record<string, number> = {};',
'  await Promise.all(',
'    IDS.map(async (id) => {',
'      try {',
'        const r = await fetch(',
'          `https://data-api.binance.vision/api/v3/klines?symbol=${bin(id)}&interval=1d&startTime=${start}&limit=1`,',
'          { headers: { accept: "application/json" } },',
'        );',
'        if (!r.ok) return;',
'        const k = (await r.json()) as unknown[][];',
'        const close = Number(k?.[0]?.[4]);',
'        if (Number.isFinite(close) && close > 0) out[id] = close;',
'      } catch (_) {}',
'    }),',
'  );',
'  if (Object.keys(out).length >= 8) histCache.set(day, { at: Date.now(), map: out });',
'  return out;',
'}',
].join('\n');
const MN=[
'type Bar = { h: number; l: number; c: number };',
'const histCache = new Map<string, { at: number; map: Record<string, Bar[]> }>();',
'',
'/** Hourly candles for a UTC day, so a row can be priced at its own timestamp. */',
'export async function candlesOn(day: string): Promise<Record<string, Bar[]>> {',
'  const hit = histCache.get(day);',
'  if (hit && Date.now() - hit.at < 3_600_000) return hit.map;',
'  const start = Date.parse(day + "T00:00:00Z");',
'  if (!Number.isFinite(start)) return {};',
'  const out: Record<string, Bar[]> = {};',
'  await Promise.all(',
'    IDS.map(async (id) => {',
'      try {',
'        const r = await fetch(',
'          `https://data-api.binance.vision/api/v3/klines?symbol=${bin(id)}&interval=1h&startTime=${start}&limit=24`,',
'          { headers: { accept: "application/json" } },',
'        );',
'        if (!r.ok) return;',
'        const k = (await r.json()) as unknown[][];',
'        const bars: Bar[] = [];',
'        for (const row of k) {',
'          const h = Number(row[2]);',
'          const l = Number(row[3]);',
'          const c = Number(row[4]);',
'          if (Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(c) && c > 0) bars.push({ h, l, c });',
'        }',
'        if (bars.length) out[id] = bars;',
'      } catch (_) {}',
'    }),',
'  );',
'  if (Object.keys(out).length >= 8) histCache.set(day, { at: Date.now(), map: out });',
'  return out;',
'}',
].join('\n');
if(!m.includes(MO)){console.error('MISSING closesOn');process.exit(1);}
m=m.replace(MO,MN);
fs.writeFileSync(mf,m);

/* ---- trades.ts ---- */
const tf='src/trades.ts';
fs.copyFileSync(tf,tf+'.bak');
let s=rd(tf);
function rep(a,b,l){ if(!s.includes(a)){fs.copyFileSync(tf+'.bak',tf);fs.copyFileSync(mf+'.bak',mf);console.error('MISSING '+l);process.exit(1);} s=s.replace(a,b); }

rep("import { prices, SYM, closesOn } from './market.js';",
    "import { prices, SYM, candlesOn } from './market.js';", 'import');

rep('type Row = {', 'type Candle = { h: number; l: number; c: number };\n\ntype Row = {', 'candle type');

rep('function generate(day: string, rateBp: number, live: Record<string, number>, level: number): Row[] {',
    'function generate(day: string, rateBp: number, book: Record<string, Candle[]>): Row[] {', 'sig');

rep([
'  const priced = COINS.filter((c) => live[c[0]] != null);',
'  const bag = (priced.length >= 8 ? priced : COINS).slice();',
'  const picks: Array<[string, number]> = [];',
'  for (let i = 0; i < n; i++) {',
'    const p = bag.splice(Math.floor(r() * bag.length), 1)[0]!;',
'    picks.push([p[0], (live[p[0]] ?? p[1]) * level]);',
'  }',
].join('\n'), [
'  const price: Record<string, number> = {};',
'  for (const [sym, arr] of Object.entries(book)) price[sym] = arr[arr.length - 1]!.c;',
'  for (const c of COINS) if (price[c[0]] == null) price[c[0]] = c[1];',
'',
'  /* Majors are weighted threefold so the book looks like a real one. */',
'  const MAJORS = ["BTC", "ETH", "SOL"];',
'  const bag: string[] = [];',
'  for (const sym of Object.keys(price)) {',
'    bag.push(sym);',
'    if (MAJORS.includes(sym)) bag.push(sym, sym);',
'  }',
'  const picks: string[] = [];',
'  for (let i = 0; i < n; i++) picks.push(bag.splice(Math.floor(r() * bag.length), 1)[0]!);',
].join('\n'), 'picks');

rep([
'  const opens: number[] = [];',
'  const closes: number[] = [];',
'  const shorts: boolean[] = [];',
'  const times: Array<{ t0: number; t1: number }> = [];',
'  for (let i = 0; i < n; i++) {',
'    opens[i] = r4(picks[i]![1] * (0.997 + r() * 0.006));',
'    shorts[i] = r() < 0.5;',
'    closes[i] = r4(shorts[i] ? opens[i]! * (1 - actuals[i]! / 100) : opens[i]! * (1 + actuals[i]! / 100));',
'    const t0 = Math.floor(r() * 1300);',
'    times[i] = { t0, t1: Math.min(1439, t0 + 10 + Math.floor(r() * 70)) };',
'  }',
].join('\n'), [
'  const opens: number[] = [];',
'  const closes: number[] = [];',
'  const shorts: boolean[] = [];',
'  const times: Array<{ t0: number; t1: number }> = [];',
'  /* Today cannot hold a trade later than the clock, so its times stop at now. */',
'  const nowMin = day === utcToday()',
'    ? Math.max(40, new Date().getUTCHours() * 60 + new Date().getUTCMinutes())',
'    : 1439;',
'  for (let i = 0; i < n; i++) {',
'    const px = price[picks[i]!]!;',
'    const cds = book[picks[i]!] ?? [{ h: px * 1.01, l: px * 0.99, c: px }];',
'    const span = Math.max(1, nowMin - 40);',
'    const t0 = 5 + Math.floor(r() * span);',
'    const t1 = Math.min(nowMin, t0 + 10 + Math.floor(r() * 90));',
'    times[i] = { t0, t1 };',
'    const cd = cds[Math.min(cds.length - 1, Math.floor((t0 / 1440) * cds.length))]!;',
'    const lo = Math.min(cd.l, cd.h);',
'    const hi = Math.max(cd.l, cd.h);',
'    let o = cd.c * (0.9985 + r() * 0.003);',
'    if (o < lo) o = lo;',
'    if (o > hi) o = hi;',
'    opens[i] = r4(o);',
'    shorts[i] = r() >= 0.62;',
'    const raw = shorts[i] ? opens[i]! * (1 - actuals[i]! / 100) : opens[i]! * (1 + actuals[i]! / 100);',
'    let dlo = Infinity;',
'    let dhi = -Infinity;',
'    for (const c of cds) { if (c.l < dlo) dlo = c.l; if (c.h > dhi) dhi = c.h; }',
'    closes[i] = r4(Math.max(dlo, Math.min(dhi, raw)));',
'  }',
].join('\n'), 'pricing');

rep('  const rows: Row[] = picks.map((c, i) => ({\n    symbol: c[0],',
    '  const rows: Row[] = picks.map((c, i) => ({\n    symbol: c,', 'symbol');

rep([
'/* Real close for a past day so the rows sit where the chart was; live spot for',
'   today. The seeded walk is only a fallback when the history is unreachable. */',
'async function anchorsForDay(day: string): Promise<{ live: Record<string, number>; level: number }> {',
'  if (day === utcToday()) return { live: await anchorsFor(), level: 1 };',
'  try {',
'    const hist = await closesOn(day);',
'    const out: Record<string, number> = {};',
'    for (const [id, v] of Object.entries(hist)) {',
'      const sym = SYM[id];',
'      if (sym) out[sym.toUpperCase()] = v;',
'    }',
'    if (Object.keys(out).length >= 8) return { live: out, level: 1 };',
'  } catch (_) {}',
'  return { live: await anchorsFor(), level: dayLevel(day) };',
'}',
].join('\n'), [
'/* Hourly candles for the day, so an entry lands where price actually was at the',
'   trade timestamp. The seeded walk is only a fallback when history fails. */',
'async function anchorsForDay(day: string): Promise<Record<string, Candle[]>> {',
'  try {',
'    const bars = await candlesOn(day);',
'    const book: Record<string, Candle[]> = {};',
'    for (const [id, arr] of Object.entries(bars)) {',
'      const sym = SYM[id];',
'      if (sym && arr.length) book[sym.toUpperCase()] = arr;',
'    }',
'    if (Object.keys(book).length >= 8) return book;',
'  } catch (_) {}',
'  const live = await anchorsFor();',
'  const level = day === utcToday() ? 1 : dayLevel(day);',
'  const book: Record<string, Candle[]> = {};',
'  for (const [sym, px] of Object.entries(live)) {',
'    const p = px * level;',
'    book[sym] = [{ h: p * 1.01, l: p * 0.99, c: p }];',
'  }',
'  return book;',
'}',
].join('\n'), 'anchorsForDay');

s=s.split([
'  const a = await anchorsForDay(day);',
'  const rows = generate(day, rateBp, a.live, a.level);',
].join('\n')).join('  const rows = generate(day, rateBp, await anchorsForDay(day));');

fs.writeFileSync(tf,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(tf+'.bak',tf);fs.copyFileSync(mf+'.bak',mf);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(tf+'.bak');fs.unlinkSync(mf+'.bak');
console.log('patched: entries placed on the real intraday candle');
