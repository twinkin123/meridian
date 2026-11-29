const fs=require('fs'), cp=require('child_process');
const h=fs.readFileSync('public/admin.html','utf8');
const m=[...h.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const start = h.slice(0, m[0].index).split('\n').length;
fs.writeFileSync('_block0.js', m[0][1]);
console.log('block starts at html line', start);
try { cp.execSync('node --check _block0.js', {stdio:'pipe'}); console.log('OK'); }
catch(e){ console.log(e.stderr.toString()); }
