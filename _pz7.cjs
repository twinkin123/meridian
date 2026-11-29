const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const O='- 1)) * 100);';
if((s.split(O).length - 1) !== 2){fs.copyFileSync(f+'.bak',f);console.error('expected 2 occurrences');process.exit(1);}
s = s.split(O).join('- 1)) * 10000);');
fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK: tsc failed');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('patched: returns in true basis points');
