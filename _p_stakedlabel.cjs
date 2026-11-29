const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
let n = 0;

const a = /<th>Staked<\/th>/;
if (a.test(h)) { h = h.replace(a, '<th>Lifetime staked</th>'); n++; }

const b = /<button data-sort="deposited"[^>]*>Staked<\/button>/;
if (b.test(h)) { h = h.replace(b, '<button data-sort="deposited" type="button">Lifetime staked</button>'); n++; }

if (n < 2) { console.error('MISSING staked header, matched ' + n); process.exit(1); }
fs.writeFileSync(f, h);
console.log('patched');
