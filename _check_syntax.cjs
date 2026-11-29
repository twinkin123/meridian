const fs=require('fs');
const h=fs.readFileSync('public/admin.html','utf8');
const m=[...h.matchAll(/<script>([\s\S]*?)<\/script>/g)];
console.log('blocks:', m.length);
m.forEach((b,i)=>{ try { new Function(b[1]); console.log('block',i,'OK'); } catch(e){ console.log('block',i,'SYNTAX:', e.message); } });
