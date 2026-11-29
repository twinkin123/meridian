const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const fail=(m)=>{fs.copyFileSync(f+'.bak',f);console.error('MISSING '+m);process.exit(1);};

const O1='    for (let j = iA + 1; j <= Math.min(last, iA + 14); j++) {';
if(!s.includes(O1)) fail('search bound');
s = s.replace(O1, '    for (let j = iA + 1; j <= last; j++) {');

const O2='    if (!moved) break;';
if(!s.includes(O2)) fail('break');
s = s.replace(O2, [
'    if (!moved) {',
'      /* Everything is pinned at a candle wall. The leftover goes on the widest',
'         range row and its close is allowed a few bp outside, so the day reconciles. */',
'      let bi = -1;',
'      let bw = -1;',
'      for (const i of spin) {',
'        const w = hiB[i]! - loB[i]!;',
'        if (w > bw) { bw = w; bi = i; }',
'      }',
'      if (bi < 0) break;',
'      const forced = retBp[bi]! + resid;',
'      retBp[bi] = forced;',
'      const fdir = shorts[bi] ? -1 : 1;',
'      closes[bi] = r4(opens[bi]! * (1 + (fdir * forced) / 10000));',
'      resid = 0;',
'      break;',
'    }',
].join('\n'));

fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: full-day exit search + forced reconciliation');
