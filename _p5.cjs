const fs=require('fs');
const path=require('path');
const files=[];
(function walk(d){
  for(const e of fs.readdirSync(d,{withFileTypes:true})){
    const p=path.join(d,e.name);
    if(e.isDirectory()) walk(p);
    else if(/\.(html|js|css)$/.test(e.name)) files.push(p);
  }
})('public');

const R1=/(\d\s*[-\u2013]\s*)4(\s?)%/g;
const R2=/(up\s+to\s+)4(\s?)%/gi;
let total=0;
for(const f of files){
  const s=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
  if(!R1.test(s) && !R2.test(s)){R1.lastIndex=0;R2.lastIndex=0;continue;}
  R1.lastIndex=0;R2.lastIndex=0;
  const out=s.replace(R1,(m,a,sp)=>{total++;console.log('  '+f+' :: '+m);return a+'3'+sp+'%';})
             .replace(R2,(m,a,sp)=>{total++;console.log('  '+f+' :: '+m);return a+'3'+sp+'%';});
  fs.writeFileSync(f,out);
}
console.log('changed: '+total);
