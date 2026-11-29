const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const fail=(m)=>{fs.copyFileSync(f+'.bak',f);console.error('MISSING '+m);process.exit(1);};

const A='  for (let i = 0; i < n; i++) {\n    const px = price[picks[i]!]!;';
const B='  /* Residue is worked off';
const ia=s.indexOf(A), ib=s.indexOf(B);
if(ia<0) fail('pricing loop');
if(ib<0||ib<ia) fail('residue block');

const NG=[
'  for (let i = 0; i < n; i++) {',
'    const px = price[picks[i]!]!;',
'    const cds = book[picks[i]!] ?? [{ h: px * 1.01, l: px * 0.99, c: px }];',
'    const last = cds.length - 1;',
'    const span = Math.max(1, nowMin - 40);',
'    const t0 = 5 + Math.floor(r() * span);',
'    const iA = Math.min(last, Math.floor((t0 / 1440) * cds.length));',
'    const cA = cds[iA]!;',
'    loA[i] = Math.min(cA.l, cA.h); hiA[i] = Math.max(cA.l, cA.h);',
'    opens[i] = r4(inRange(cA, r));',
'    shorts[i] = target[i]! < 0 ? r() < 0.55 : r() < 0.62;',
'    const dir = shorts[i] ? -1 : 1;',
'    const want = opens[i]! * (1 + (dir * target[i]!) / 10000);',
'    /* The exit hour is the first one whose range actually holds the target, so a',
'       position is held until price gets there instead of closing inside a minute. */',
'    let iB = Math.min(last, iA + 1);',
'    for (let j = iA + 1; j <= Math.min(last, iA + 14); j++) {',
'      const c = cds[j]!;',
'      if (want >= Math.min(c.l, c.h) && want <= Math.max(c.l, c.h)) { iB = j; break; }',
'    }',
'    const cB = cds[iB]!;',
'    loB[i] = Math.min(cB.l, cB.h); hiB[i] = Math.max(cB.l, cB.h);',
'    let e = want;',
'    if (e < loB[i]!) e = loB[i]!;',
'    if (e > hiB[i]!) e = hiB[i]!;',
'    closes[i] = r4(e);',
'    retBp[i] = Math.round(((shorts[i] ? -1 : 1) * (closes[i]! / opens[i]! - 1)) * 100);',
'    const t1 = Math.min(nowMin, Math.max(t0 + 10, iB * 60 + Math.floor(r() * 55)));',
'    times[i] = { t0, t1 };',
'  }',
'',
].join('\n');

s = s.slice(0, ia) + NG + s.slice(ib);

fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: exit walks to the candle holding the target');
