const fs = require('fs');
const f = 'src/referrals.ts';
let s = fs.readFileSync(f, 'utf8');
const from = "{ code: '2000', owner: referrer, amount: -commission },";
const to = "{ code: '2080', owner: referrer, amount: -commission },";
if (!s.includes(from)) { console.error('missing leg'); process.exit(1); }
fs.writeFileSync(f, s.replace(from, to));
console.log('reverted');
