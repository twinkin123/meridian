const fs = require('fs');
const cp = require('child_process');
const f = 'src/release.ts';
fs.copyFileSync(f, f + '.bak');
let s = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const oldA = "      and coalesce((select sum(s.amount_raw) from sweeps s\n                         where s.deposit_address = u.privy_address\n                           and s.asset = d.asset and s.status = 'confirmed'), 0)\n              >= (select coalesce(sum(x.qty), 0) from deposits x\n                   where x.user_id = d.user_id and x.asset = d.asset and x.source = 'onchain')";
const newA = "      and coalesce((select sum(s.amount_raw) from sweeps s\n                         where s.deposit_address = u.privy_address\n                           and s.asset = d.asset and s.status = 'confirmed'), 0)\n              >= (select coalesce(sum(x.qty), 0) from deposits x\n                   where x.user_id = d.user_id and x.asset = d.asset and x.source = 'onchain'\n                     and (x.created_at, x.id) <= (d.created_at, d.id))";
if (!s.includes(oldA)) { fs.copyFileSync(f + '.bak', f); console.error('MISSING releaseUnswept predicate'); process.exit(1); }
s = s.replace(oldA, newA);
const oldB = "        and coalesce((select sum(s.amount_raw) from sweeps s\n                       where s.deposit_address = u.privy_address\n                         and s.asset = d.asset and s.status = 'confirmed'), 0)\n            >= (select coalesce(sum(x.qty), 0) from deposits x\n                 where x.user_id = d.user_id and x.asset = d.asset and x.source = 'onchain')";
const newB = "        and coalesce((select sum(s.amount_raw) from sweeps s\n                       where s.deposit_address = u.privy_address\n                         and s.asset = d.asset and s.status = 'confirmed'), 0)\n            >= (select coalesce(sum(x.qty), 0) from deposits x\n                 where x.user_id = d.user_id and x.asset = d.asset and x.source = 'onchain'\n                   and (x.created_at, x.id) <= (d.created_at, d.id))";
if (!s.includes(oldB)) { fs.copyFileSync(f + '.bak', f); console.error('MISSING releaseSwept predicate'); process.exit(1); }
s = s.replace(oldB, newB);
fs.writeFileSync(f, s);
try {
  cp.execSync('npx --no-install tsc --noEmit -p .', { stdio: 'inherit' });
} catch {
  fs.copyFileSync(f + '.bak', f);
  console.error('ROLLED BACK: tsc failed');
  process.exit(1);
}
fs.unlinkSync(f + '.bak');
console.log('patched release.ts - fifo watermark');
