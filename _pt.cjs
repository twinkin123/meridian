const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const old=[
'  const actuals: number[] = [];',
'  for (let i = 0; i < n; i++) actuals[i] = +(mags[i]! * k * signs[i]!).toFixed(2);',
'  const drift = +(rate - actuals.reduce((a, b) => a + b, 0)).toFixed(2);',
'  if (drift !== 0) {',
'    const step = +(drift / n).toFixed(2);',
'    for (let i = 0; i < n; i++) actuals[i] = +(actuals[i]! + step).toFixed(2);',
'    const rest = +(rate - actuals.reduce((a, b) => a + b, 0)).toFixed(2);',
'    if (rest !== 0) {',
'      let bi = 0;',
'      for (let i = 1; i < n; i++) if (Math.abs(actuals[i]!) > Math.abs(actuals[bi]!)) bi = i;',
'      actuals[bi] = +(actuals[bi]! + rest).toFixed(2);',
'    }',
'  }',
].join('\n');
const neu=[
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
].join('\n');
if(!s.includes(old)){fs.copyFileSync(f+'.bak',f);console.error('MISSING drift block');process.exit(1);}
s=s.replace(old,neu);
fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: exact bp sum');
