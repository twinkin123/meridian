const fs = require('fs');
const f = 'src/admin.ts';
let s = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const from = `         where r.referred_by = p.id and d.status = 'locked' and d.source = 'onchain') brought,`;
const to = `         where r.referred_by = p.id and d.source = 'stake') brought,`;
if (!s.includes(from)) { console.error('MISSING brought filter'); process.exit(1); }
fs.writeFileSync(f, s.replace(from, to));
console.log('patched');
