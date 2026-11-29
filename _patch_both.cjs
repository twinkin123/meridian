const fs = require('fs');
function load(f) { return fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'); }
function save(f, s) { fs.writeFileSync(f, s); }
function sub(s, from, to, tag) {
  if (!s.includes(from)) { console.error('MISSING ' + tag); process.exit(1); }
  return s.split(from).join(to);
}

// ---- withdrawals.ts ----
let w = load('src/withdrawals.ts');

w = sub(w, `    const bal = await c.query<{ b: string }>(
      \`select coalesce(balance, 0) b from v_balance where user_id = $1 and code = $2\`,
      [userId, code],
    );
    const balance = BigInt(bal.rows[0]?.b ?? 0);

    if (usd > balance) return { ok: false, error: 'insufficient' };`,
`    const both = await c.query<{ code: string; b: string }>(
      \`select code, coalesce(balance, 0)::text b from v_balance
         where user_id = $1 and code in ('2000','2080')\`,
      [userId],
    );
    const rwBal = BigInt(both.rows.find((x) => x.code === '2080')?.b ?? '0');
    const avBal = BigInt(both.rows.find((x) => x.code === '2000')?.b ?? '0');
    /* Referral rewards are spendable: they show in available and are drawn first. */
    const balance = source === 'rewards' ? rwBal : rwBal + avBal;
    const fromRw = source === 'rewards' ? usd : (usd < rwBal ? usd : rwBal);
    const fromAv = usd - fromRw;

    if (usd > balance) return { ok: false, error: 'insufficient' };`, 'balance read');

w = sub(w, `      \`insert into withdrawals (user_id, asset, address, usd_amount, fee, status, requested_by, approved_by, source)
       values ($1, $2, $3, $4, $5, $6, $1, $7, $8)
       returning id\`,
      [userId, asset, address, net.toString(), fee.toString(), status, autoOk ? 'auto' : null, source],`,
`      \`insert into withdrawals (user_id, asset, address, usd_amount, fee, status, requested_by, approved_by, source, from_rewards)
       values ($1, $2, $3, $4, $5, $6, $1, $7, $8, $9)
       returning id\`,
      [userId, asset, address, net.toString(), fee.toString(), status, autoOk ? 'auto' : null, source, fromRw.toString()],`, 'insert');

w = sub(w, `    await post(c, 'WithdrawalRequested', id, [
      { code, owner: userId, amount: usd },
      { code: '2010', owner: userId, amount: -net },
      { code: '4000', amount: -fee },
    ]);`,
`    const legs: { code: string; owner?: string; amount: bigint }[] = [];
    if (fromRw > 0n) legs.push({ code: '2080', owner: userId, amount: fromRw });
    if (fromAv > 0n) legs.push({ code: '2000', owner: userId, amount: fromAv });
    legs.push({ code: '2010', owner: userId, amount: -net });
    legs.push({ code: '4000', amount: -fee });
    await post(c, 'WithdrawalRequested', id, legs);`, 'request legs');

w = sub(w, `      user_id: string; usd_amount: string; fee: string; source: string; status: string;
      privy_action_id: string | null;
    }>(\`select user_id, usd_amount, fee, source, status, privy_action_id from withdrawals where id = $1 for update\`, [id]);`,
`      user_id: string; usd_amount: string; fee: string; source: string; status: string;
      privy_action_id: string | null; from_rewards: string;
    }>(\`select user_id, usd_amount, fee, source, status, privy_action_id, from_rewards from withdrawals where id = $1 for update\`, [id]);`, 'refund select');

w = sub(w, `    const back = w.source === 'rewards' ? '2080' : '2000';
    const where = w.source === 'rewards' ? 'your referral rewards' : 'your available balance';`,
`    const backRw = BigInt(w.from_rewards ?? '0');
    const backAv = gross - backRw;
    const where = 'your available balance';`, 'refund split');

w = sub(w, `    await post(c, 'WithdrawalFailed', \`\${id}#f\${Date.now()}\`, [
      { code: '2010', owner: w.user_id, amount: net },
      { code: back, owner: w.user_id, amount: -gross },
      { code: '4000', amount: fee },
    ]);`,
`    const rl: { code: string; owner?: string; amount: bigint }[] = [];
    rl.push({ code: '2010', owner: w.user_id, amount: net });
    if (backRw > 0n) rl.push({ code: '2080', owner: w.user_id, amount: -backRw });
    if (backAv > 0n) rl.push({ code: '2000', owner: w.user_id, amount: -backAv });
    rl.push({ code: '4000', amount: fee });
    await post(c, 'WithdrawalFailed', \`\${id}#f\${Date.now()}\`, rl);`, 'refund legs');

save('src/withdrawals.ts', w);

// ---- wallet.ts: available includes rewards ----
let t = load('src/http/routes/wallet.ts');
t = sub(t, '    balance: r.b,', '    balance: (BigInt(r.b) + BigInt(r.rw)).toString(),', 'balance field');
t = sub(t, `    \`select coalesce(balance,0) b from v_balance where user_id=$1 and code='2000'\`,`,
`    \`select coalesce(sum(balance) filter (where code in ('2000','2080')),0) b from v_balance where user_id=$1\`,`, 'cap query');
save('src/http/routes/wallet.ts', t);

console.log('patched');
