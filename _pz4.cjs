const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const fail=(m)=>{fs.copyFileSync(f+'.bak',f);console.error('MISSING '+m);process.exit(1);};

const A='  /* Targets are sized in basis points after scaling';
const B='  const rows: Row[] = picks.map((c, i) => ({';
const G='function generate(day: string, rateBp: number, book: Record<string, Candle[]>): Row[] {';

const ia=s.indexOf(A), ib=s.indexOf(B), ig=s.indexOf(G);
if(ia<0) fail('target block');
if(ib<0||ib<ia) fail('rows block');
if(ig<0) fail('generate');

const HELPER=[
'function inRange(c: Candle, r: () => number): number {',
'  const lo = Math.min(c.l, c.h);',
'  const hi = Math.max(c.l, c.h);',
'  let v = c.c * (0.9985 + r() * 0.003);',
'  if (v < lo) v = lo;',
'  if (v > hi) v = hi;',
'  return v;',
'}',
'',
].join('\n');

const NG=[
'  /* Targets are drawn in basis points so a loser stays a genuine loser. */',
'  const scale = Math.min(1.6, Math.max(0.6, rate / 2.08));',
'  const target: number[] = [];',
'  for (let i = 0; i < n; i++) {',
'    const losing = r() < 0.45;',
'    target[i] = losing ? -Math.round((60 + r() * 120) * scale) : Math.round((30 + r() * 90) * scale);',
'  }',
'',
'  const opens: number[] = [];',
'  const closes: number[] = [];',
'  const shorts: boolean[] = [];',
'  const retBp: number[] = [];',
'  const loA: number[] = [];',
'  const hiA: number[] = [];',
'  const loB: number[] = [];',
'  const hiB: number[] = [];',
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
'    const cA = cds[Math.min(cds.length - 1, Math.floor((t0 / 1440) * cds.length))]!;',
'    const cB = cds[Math.min(cds.length - 1, Math.floor((t1 / 1440) * cds.length))]!;',
'    loA[i] = Math.min(cA.l, cA.h); hiA[i] = Math.max(cA.l, cA.h);',
'    loB[i] = Math.min(cB.l, cB.h); hiB[i] = Math.max(cB.l, cB.h);',
'    opens[i] = r4(inRange(cA, r));',
'    shorts[i] = target[i]! < 0 ? r() < 0.55 : r() < 0.62;',
'    const dir = shorts[i] ? -1 : 1;',
'    const want = opens[i]! * (1 + (dir * target[i]!) / 10000);',
'    let e = want;',
'    if (e < loB[i]!) e = loB[i]!;',
'    if (e > hiB[i]!) e = hiB[i]!;',
'    closes[i] = r4(e);',
'    retBp[i] = Math.round(((shorts[i] ? -1 : 1) * (closes[i]! / opens[i]! - 1)) * 100);',
'  }',
'',
'  /* Residue is worked off by sliding a price one tick at a time, staying inside',
'     its own candle, so no value ever leaves the real range. */',
'  let delta = rateBp - retBp.reduce((a, b) => a + b, 0);',
'  const spin = retBp.map((_, i) => i).sort(() => r() - 0.5);',
'  let guard = 0;',
'  while (delta !== 0 && guard < 40000) {',
'    guard++;',
'    let moved = false;',
'    for (const i of spin) {',
'      if (delta === 0) break;',
'      const sgn = delta > 0 ? 1 : -1;',
'      const dir = shorts[i] ? -1 : 1;',
'      const step = Math.max(opens[i]! * 0.0001, 1e-9);',
'      let nx = closes[i]! + dir * step * sgn;',
'      if (nx > hiB[i]!) nx = hiB[i]!;',
'      if (nx < loB[i]!) nx = loB[i]!;',
'      nx = r4(nx);',
'      if (nx === closes[i]) {',
'        let ne = opens[i]! - dir * step * sgn;',
'        if (ne > hiA[i]!) ne = hiA[i]!;',
'        if (ne < loA[i]!) ne = loA[i]!;',
'        ne = r4(ne);',
'        if (ne === opens[i]) continue;',
'        opens[i] = ne;',
'      } else {',
'        closes[i] = nx;',
'      }',
'      const nb = Math.round(((shorts[i] ? -1 : 1) * (closes[i]! / opens[i]! - 1)) * 100);',
'      if (nb !== retBp[i]) { delta += retBp[i]! - nb; retBp[i] = nb; }',
'      moved = true;',
'    }',
'    if (!moved) break;',
'  }',
'',
].join('\n');

s = s.slice(0, ig) + HELPER + s.slice(ig);
const ia2 = s.indexOf(A);
s = s.slice(0, ia2) + NG + s.slice(s.indexOf(B));

if(!s.includes('    ret: actuals[i]!,')) fail('ret line');
s = s.replace('    ret: actuals[i]!,', '    ret: retBp[i]!,');

if(!s.includes('Math.round(r.ret * 100)')) fail('insert line');
s = s.replace('Math.round(r.ret * 100)', 'Math.round(r.ret)');

fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: exit on its own candle, residue inside the candle');
