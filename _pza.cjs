const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const fail=(m)=>{fs.copyFileSync(f+'.bak',f);console.error('MISSING '+m);process.exit(1);};

const A='    if (!moved) {';
const B='      break;\n    }';
const ia=s.indexOf(A);
if(ia<0) fail('forced block');
const ib=s.indexOf(B, ia);
if(ib<0) fail('forced end');

const NG=[
'    if (!moved) {',
'      /* Everything is pinned at a candle wall. The leftover is spread one bp at a',
'         time across the whole book, so no single trade carries it. */',
'      let j = 0;',
'      let passes = 0;',
'      while (resid !== 0 && passes < 4000) {',
'        passes++;',
'        const i = spin[j % spin.length]!;',
'        j++;',
'        const s2 = resid > 0 ? 1 : -1;',
'        retBp[i] = retBp[i]! + s2;',
'        resid -= s2;',
'        const fd = shorts[i] ? -1 : 1;',
'        closes[i] = r4(opens[i]! * (1 + (fd * retBp[i]!) / 10000));',
'      }',
'      break;',
'    }',
].join('\n');

s = s.slice(0, ia) + NG + s.slice(ib + B.length);
fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: leftover spread across the book');
