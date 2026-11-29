const fs=require('fs');
const cp=require('child_process');
const f='src/trades.ts';
fs.copyFileSync(f,f+'.bak');
let s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const O=' - 1)) * 100);';
const n=s.split(O).length-1;
if(n!==2){fs.copyFileSync(f+'.bak',f);console.error('occurrences: '+n);process.exit(1);}
s=s.split(O).join(' - 1)) * 10000);');
fs.writeFileSync(f,s);
try{cp.execSync('npx tsc --noEmit',{stdio:'inherit'});}catch{fs.copyFileSync(f+'.bak',f);console.error('ROLLED BACK');process.exit(1);}
fs.unlinkSync(f+'.bak');
console.log('ret_bp now in basis points');
