const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

const before = h;
h = h.replace(/<th>Brought in<\/th>/, '<th>TOTAL BROUGHT IN</th>');
if (h === before) { console.error('MISSING promoter header'); process.exit(1); }

const before2 = h;
h = h.replace(/' brought in - '/, `' total brought in - '`);
if (h === before2) { console.error('MISSING totals line'); process.exit(1); }

fs.writeFileSync(f, h);
console.log('patched');
