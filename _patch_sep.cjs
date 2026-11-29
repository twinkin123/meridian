const fs = require('fs');
function load(f) { return fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'); }
function sub(s, from, to, tag) {
  if (!s.includes(from)) { console.error('MISSING ' + tag); process.exit(1); }
  return s.split(from).join(to);
}
let t = load('src/http/routes/wallet.ts');
t = sub(t, '    balance: (BigInt(r.b) + BigInt(r.rw)).toString(),', '    balance: r.b,', 'balance');
t = sub(t, `    \`select coalesce(sum(balance) filter (where code in ('2000','2080')),0) b from v_balance where user_id=$1\`,`,
           `    \`select coalesce(balance,0) b from v_balance where user_id=$1 and code='2000'\`,`, 'cap');
fs.writeFileSync('src/http/routes/wallet.ts', t);
console.log('patched');
