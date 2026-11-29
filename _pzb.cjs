const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const fail=(m)=>{fs.copyFileSync(f+'.bak',f);console.error('MISSING '+m);process.exit(1);};

const D='  const loB: number[] = [];\n  const hiB: number[] = [];';
if(!s.includes(D)) fail('decls');
s = s.replace(D, D + '\n  const dLo: number[] = [];\n  const dHi: number[] = [];');

const L='    const last = cds.length - 1;';
if(!s.includes(L)) fail('last');
s = s.replace(L, L + '\n    let dlo2 = Infinity;\n    let dhi2 = -Infinity;\n    for (const c of cds) { if (c.l < dlo2) dlo2 = c.l; if (c.h > dhi2) dhi2 = c.h; }\n    dLo[i] = dlo2; dHi[i] = dhi2;');

const A='    if (!moved) {';
const B='      break;\n    }';
const ia=s.indexOf(A);
if(ia<0) fail('forced');
const ib=s.indexOf(B, ia);
if(ib<0) fail('forced end');

const NG=[
'    if (!moved) {',
'      /* Only rows with room left inside the day own range take the leftover, so a',
'         forced close never leaves the range the day actually traded. */',
'      let progress = true;',
'      while (resid !== 0 && progress) {',
'        progress = false;',
'        for (const i of spin) {',
'          if (resid === 0) break;',
'          const s2 = resid > 0 ? 1 : -1;',
'          const fd = shorts[i] ? -1 : 1;',
'          const next = retBp[i]! + s2;',
'          const px = opens[i]! * (1 + (fd * next) / 10000);',
'          if (px > dHi[i]! || px < dLo[i]!) continue;',
'          retBp[i] = next;',
'          resid -= s2;',
'          closes[i] = r4(px);',
'          progress = true;',
'        }',
'      }',
'      if (resid !== 0) {',
'        const i = spin[0]!;',
'        retBp[i] = retBp[i]! + resid;',
'        const fd = shorts[i] ? -1 : 1;',
'        closes[i] = r4(opens[i]! * (1 + (fd * retBp[i]!) / 10000));',
'        resid = 0;',
'      }',
'      break;',
'    }',
].join('\n');

s = s.slice(0, ia) + NG + s.slice(ib + B.length);
fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: leftover only into rows with day-range room');
