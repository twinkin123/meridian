const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
function rep(a,b,l){ if(!s.includes(a)){fs.copyFileSync(f+'.bak',f);console.error('MISSING '+l);process.exit(1);} s=s.replace(a,b); }

rep([
'/* Seeded off the day string, so a day regenerates to identical trades.',
'   Moves are sized 0.15-0.7% and then scaled to hit the day rate, which keeps a',
'   single position inside a plausible band instead of swallowing the whole day. */',
].join('\n'), [
'/* Seeded off the day string, so a day regenerates to identical trades.',
'   Returns are picked directly in basis points, so a loss stays a loss and the',
'   day residue rides on the winners instead of flattening the losers. */',
].join('\n'), 'doc');

rep([
'  const mags: number[] = [];',
'  const signs: number[] = [];',
'  let sum = 0;',
'  for (let i = 0; i < n; i++) {',
'    const losing = r() < 0.42;',
'    const m = losing ? 0.15 + r() * 1.05 : 0.15 + r() * 0.55;',
'    mags[i] = m;',
'    signs[i] = losing ? -1 : 1;',
'    sum += m;',
'  }',
'',
'  let k = rate / sum;',
'  if (k > 1.9) k = 1.9;',
'  if (k < 0.25) k = 0.25;',
'',
'  /* Whole basis points, so the rows sum to rateBp exactly. Residue is spread',
'     one bp at a time, largest move first, instead of landing on a single row. */',
'  const bps: number[] = [];',
'  for (let i = 0; i < n; i++) bps[i] = Math.round(mags[i]! * k * signs[i]! * 100);',
'  let delta = rateBp - bps.reduce((a, b) => a + b, 0);',
'  const order = bps.map((_, i) => i).sort((a, b) => Math.abs(bps[b]!) - Math.abs(bps[a]!));',
'  let oi = 0;',
'  while (delta !== 0) {',
'    const i = order[oi % order.length]!;',
'    bps[i] = bps[i]! + (delta > 0 ? 1 : -1);',
'    delta += delta > 0 ? -1 : 1;',
'    oi++;',
'  }',
'  const actuals: number[] = bps.map((b) => b / 100);',
].join('\n'), [
'  /* Targets are sized in basis points after scaling, so a loser stays a genuine',
'     loser instead of being flattened by the day scale factor. */',
'  const scale = Math.min(1.6, Math.max(0.6, rate / 2.08));',
'  const bps: number[] = [];',
'  for (let i = 0; i < n; i++) {',
'    const losing = r() < 0.45;',
'    bps[i] = losing',
'      ? -Math.round((60 + r() * 120) * scale)',
'      : Math.round((30 + r() * 90) * scale);',
'  }',
'',
'  /* The day residue lands on the winners only, so losses keep their depth while',
'     the rows still sum to rateBp exactly. */',
'  let delta = rateBp - bps.reduce((a, b) => a + b, 0);',
'  const winners = bps.map((_, i) => i).filter((i) => bps[i]! > 0);',
'  const pool = winners.length ? winners : bps.map((_, i) => i);',
'  let oi = 0;',
'  while (delta !== 0) {',
'    const i = pool[oi % pool.length]!;',
'    bps[i] = bps[i]! + (delta > 0 ? 1 : -1);',
'    delta += delta > 0 ? -1 : 1;',
'    oi++;',
'  }',
'  const actuals: number[] = bps.map((b) => b / 100);',
].join('\n'), 'bp targets');

rep('    shorts[i] = signs[i]! < 0 || r() < 0.22;', '    shorts[i] = r() < 0.5;', 'side');

fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: deep losers, residue on winners');
