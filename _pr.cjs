const fs=require('fs');
const cp=require('child_process');
function rd(p){return fs.readFileSync(p,'utf8').replace(/\r\n/g,'\n');}

/* ---- market.ts: daily closes ---- */
const mf='src/market.ts';
fs.copyFileSync(mf,mf+'.bak');
let m=rd(mf);
const MA='export async function prices(): Promise<Record<string, Row>> {';
if(!m.includes(MA)){console.error('MISSING prices');process.exit(1);}
m=m.replace(MA,[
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
'',
MA,
].join('\n'));
fs.writeFileSync(mf,m);

/* ---- trades.ts: use real closes ---- */
const tf='src/trades.ts';
fs.copyFileSync(tf,tf+'.bak');
let s=rd(tf);
function rep(a,b,l){ if(!s.includes(a)){fs.copyFileSync(tf+'.bak',tf);fs.copyFileSync(mf+'.bak',mf);console.error('MISSING '+l);process.exit(1);} s=s.replace(a,b); }

rep("import { prices, SYM } from './market.js';",
    "import { prices, SYM, closesOn } from './market.js';", 'import');

rep('function generate(day: string, rateBp: number, live: Record<string, number>): Row[] {',
    'function generate(day: string, rateBp: number, live: Record<string, number>, level: number): Row[] {', 'sig');

rep('  const n = 4 + Math.floor(r() * 3);\n  const level = dayLevel(day);\n',
    '  const n = 4 + Math.floor(r() * 3);\n', 'level line');

rep('async function anchorsFor(): Promise<Record<string, number>> {',
[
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
'',
'async function anchorsFor(): Promise<Record<string, number>> {',
].join('\n'), 'anchorsForDay');

s=s.split('  const rows = generate(day, rateBp, await anchorsFor());').join([
'  const a = await anchorsForDay(day);',
'  const rows = generate(day, rateBp, a.live, a.level);',
].join('\n'));

fs.writeFileSync(tf,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(tf+'.bak',tf);fs.copyFileSync(mf+'.bak',mf);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(tf+'.bak');fs.unlinkSync(mf+'.bak');
console.log('patched: real historical closes');
