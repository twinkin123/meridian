const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const before = h;
h = h.replace(/money\(x\.life_usd\)/, 'money(x.brought)');
if (h === before) { console.error('MISSING promoter lifetime cell'); process.exit(1); }
fs.writeFileSync(f, h);
console.log('patched');
