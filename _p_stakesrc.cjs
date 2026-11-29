const fs = require('fs');
const f = 'src/stakes.ts';
let s = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const from = `      \`insert into deposits (user_id, sig, asset, qty, usd_at_det, status, unlock_at)
       values ($1, $2, 'USDC', $3, $3, 'locked', now() + ($4 || ' days')::interval)`;
const to = `      \`insert into deposits (user_id, sig, asset, qty, usd_at_det, status, unlock_at, source)
       values ($1, $2, 'USDC', $3, $3, 'locked', now() + ($4 || ' days')::interval, 'stake')`;
if (!s.includes(from)) { console.error('MISSING stake insert'); process.exit(1); }
fs.writeFileSync(f, s.replace(from, to));
console.log('patched');
