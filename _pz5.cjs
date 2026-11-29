const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const fail=(m)=>{fs.copyFileSync(f+'.bak',f);console.error('MISSING '+m);process.exit(1);};

const O=[
'  for (let i = 0; i < n; i++) {',
'    const losing = r() < 0.45;',
'    target[i] = losing ? -Math.round((60 + r() * 120) * scale) : Math.round((30 + r() * 90) * scale);',
'  }',
].join('\n');
if(!s.includes(O)) fail('target draw');

const N=[
'  for (let i = 0; i < n; i++) {',
'    const losing = r() < 0.45;',
'    target[i] = losing ? -Math.round((60 + r() * 120) * scale) : Math.round((30 + r() * 90) * scale);',
'  }',
'',
'  /* Targets already sum to rateBp, so the winners carry the day and the price',
'     loop below only has clamp error left to fix. */',
'  let delta = rateBp - target.reduce((a, b) => a + b, 0);',
'  const winIdx = target.map((_, i) => i).filter((i) => target[i]! > 0);',
'  const pool = winIdx.length ? winIdx : target.map((_, i) => i);',
'  let k = 0;',
'  while (delta !== 0) {',
'    const i = pool[k % pool.length]!;',
'    target[i] = target[i]! + (delta > 0 ? 1 : -1);',
'    delta += delta > 0 ? -1 : 1;',
'    k++;',
'  }',
].join('\n');

s = s.replace(O, N);

/* the later block now redeclares delta; rename it there */
const O2 = [
'  let delta = rateBp - retBp.reduce((a, b) => a + b, 0);',
'  const spin = retBp.map((_, i) => i).sort(() => r() - 0.5);',
].join('\n');
if(!s.includes(O2)) fail('second delta');
s = s.replace(O2, [
'  let resid = rateBp - retBp.reduce((a, b) => a + b, 0);',
'  const spin = retBp.map((_, i) => i).sort(() => r() - 0.5);',
].join('\n'));

s = s.split('  while (delta !== 0 && guard < 40000) {').join('  while (resid !== 0 && guard < 40000) {');
s = s.split('      if (delta === 0) break;').join('      if (resid === 0) break;');
s = s.split('      const sgn = delta > 0 ? 1 : -1;').join('      const sgn = resid > 0 ? 1 : -1;');
s = s.split('      if (nb !== retBp[i]) { delta += retBp[i]! - nb; retBp[i] = nb; }')
     .join('      if (nb !== retBp[i]) { resid += retBp[i]! - nb; retBp[i] = nb; }');

fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: residue settled in target space');
