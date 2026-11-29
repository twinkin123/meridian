const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
function rep(a,b,l){ if(!s.includes(a)){fs.copyFileSync(f+'.bak',f);console.error('MISSING '+l);process.exit(1);} s=s.replace(a,b); }

rep([
'function r4(v: number): number {',
'  return +v.toFixed(dec(v));',
'}',
].join('\n'), [
'function r4(v: number): number {',
'  return +v.toFixed(dec(v));',
'}',
'',
'/* Cumulative drift from today, seeded off each day string, so a past day sits at',
'   its own plausible level and the series trends. Today is exactly 1, so its rows',
'   open on live spot. */',
'function dayLevel(day: string): number {',
'  const today = Date.parse(utcToday() + "T00:00:00Z");',
'  const d0 = Date.parse(day + "T00:00:00Z");',
'  let n = Math.round((today - d0) / 86_400_000);',
'  if (!Number.isFinite(n) || n <= 0) return 1;',
'  if (n > 120) n = 120;',
'  const cur = new Date(d0);',
'  let f = 1;',
'  for (let i = 0; i < n; i++) {',
'    const key = cur.toISOString().slice(0, 10);',
'    f *= 1 + (seed(key)() - 0.5) * 0.03;',
'    cur.setUTCDate(cur.getUTCDate() + 1);',
'  }',
'  return f;',
'}',
].join('\n'), 'dayLevel');

rep('  const n = 4 + Math.floor(r() * 3);\n',
    '  const n = 4 + Math.floor(r() * 3);\n  const level = dayLevel(day);\n', 'level');

rep('    picks.push([p[0], live[p[0]] ?? p[1]]);',
    '    picks.push([p[0], (live[p[0]] ?? p[1]) * level]);', 'anchor');

rep([
'    const m = 0.15 + r() * 0.55;',
'    mags[i] = m;',
'    signs[i] = r() < 0.42 ? -1 : 1;',
].join('\n'), [
'    const losing = r() < 0.42;',
'    const m = losing ? 0.15 + r() * 1.05 : 0.15 + r() * 0.55;',
'    mags[i] = m;',
'    signs[i] = losing ? -1 : 1;',
].join('\n'), 'loss tail');

rep('  if (k > 1.8) k = 1.8;\n  if (k < 0.4) k = 0.4;',
    '  if (k > 1.9) k = 1.9;\n  if (k < 0.25) k = 0.25;', 'clamp');

fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: day levels + wider loss tail');
