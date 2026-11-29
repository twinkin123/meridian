const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8');
const t = '<th><button data-sort="locked" type="button">Locked</button></th>';
const i = h.indexOf(t);
if (i < 0) { console.error('MISSING locked header'); process.exit(1); }
const j = i + t.length;
fs.writeFileSync(f, h.slice(0, j) + '\n            <th>Funded</th>' + h.slice(j));
console.log('patched');
