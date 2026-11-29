const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const before = h;
h = h.replace(/<th>Lifetime<\/th>/, '<th>TOTAL BROUGHT IN</th>');
if (h === before) { console.error('MISSING promoter lifetime header'); process.exit(1); }
fs.writeFileSync(f, h);
console.log('patched');
