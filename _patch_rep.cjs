const fs = require('fs');
let s = fs.readFileSync('src/admin.ts', 'utf8').replace(/\r\n/g, '\n');
function sub(from, to, tag) {
  if (!s.includes(from)) { console.error('MISSING ' + tag); process.exit(1); }
  s = s.split(from).join(to);
}

sub(`      { code: '2000', owner: req.params.id, amount: -usd },
      { code: '1000', amount: usd },`,
    `      { code: '2000', owner: req.params.id, amount: -usd },
      { code: '1020', amount: usd },`, 'fund legs');

sub("from deposits where created_at >= $1 and created_at < $2",
    "from deposits where source = 'onchain' and created_at >= $1 and created_at < $2", 'flow range');
sub("(select count(*) from deposits)::text life_dep_n",
    "(select count(*) from deposits where source = 'onchain')::text life_dep_n", 'life n');
sub("(select coalesce(sum(usd_at_det), 0) from deposits)::text life_dep_usd",
    "(select coalesce(sum(usd_at_det), 0) from deposits where source = 'onchain')::text life_dep_usd", 'life usd');

sub(`select user_id, count(*)::int dep_n, coalesce(sum(usd_at_det), 0) dep_usd
        from deposits group by user_id`,
    `select user_id, count(*)::int dep_n, coalesce(sum(usd_at_det), 0) dep_usd
        from deposits where source = 'onchain' group by user_id`, 'users dep');
sub(`select user_id, coalesce(sum(usd_at_det), 0) dep_usd
         from deposits group by user_id`,
    `select user_id, coalesce(sum(usd_at_det), 0) dep_usd
         from deposits where source = 'onchain' group by user_id`, 'promoter dep');
sub("where r.referred_by = p.id and d.status = 'locked') brought,",
    "where r.referred_by = p.id and d.status = 'locked' and d.source = 'onchain') brought,", 'brought');
sub("deposits: await q('select count(*)::int n from deposits'),",
    "deposits: await q(\"select count(*)::int n from deposits where source = 'onchain'\"),", 'stats');

sub(`    assets: assets.toString(),
    liabilities: liabilities.toString(),
    margin: (assets - liabilities).toString(),`,
    `    assets: assets.toString(),
    paper: (await pool.query<{ p: string }>(\`select total_paper_assets()::text p\`)).rows[0].p,
    chainUsd: (usdc + solUsd).toString(),
    liabilities: liabilities.toString(),
    margin: (assets - liabilities).toString(),
    cover: (usdc + solUsd - liabilities).toString(),`, 'treasury fields');

sub(`    left join (
      select user_id, count(*)::int dep_n, coalesce(sum(usd_at_det), 0) dep_usd`,
    `    left join (
      select split_part(t.external_ref, ':', 2)::uuid uid, -sum(p.amount) funded
        from transactions t join postings p on p.tx_id = t.id join accounts a on a.id = p.account_id
       where t.kind like 'AdminFund%' and a.code = '2000' group by 1
    ) fd on fd.uid = u.id
    left join (
      select user_id, count(*)::int dep_n, coalesce(sum(usd_at_det), 0) dep_usd`, 'funded join');

sub("coalesce(rf.ref_n, 0) ref_n, coalesce(rf.ref_usd, 0) ref_usd,",
    "coalesce(rf.ref_n, 0) ref_n, coalesce(rf.ref_usd, 0) ref_usd, coalesce(fd.funded, 0) funded,", 'funded col');

fs.writeFileSync('src/admin.ts', s);

let r = fs.readFileSync('src/recon.ts', 'utf8');
const from = 'select * from recon_runs order by id desc limit $1';
if (!r.includes(from)) { console.error('MISSING recon'); process.exit(1); }
fs.writeFileSync('src/recon.ts', r.replace(from,
  'select *, (chain_usd::bigint - liabilities::bigint)::text as cover from recon_runs order by id desc limit $1'));
console.log('patched');
