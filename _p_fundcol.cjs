const fs = require('fs');

let a = fs.readFileSync('src/admin.ts', 'utf8').replace(/\r\n/g, '\n');
function sub(s, from, to, tag) {
  if (!s.includes(from)) { console.error('MISSING ' + tag); process.exit(1); }
  return s.split(from).join(to);
}

a = sub(a, `         coalesce(b.rewards, 0) rewards,`,
           `         coalesce(b.rewards, 0) rewards, coalesce(fd.funded, 0) funded,`, 'funded select');
a = sub(a, `    ) b on b.user_id = p.id`,
`    ) b on b.user_id = p.id
    left join (
      select split_part(t.external_ref, ':', 2)::uuid uid, -sum(p.amount) funded
        from transactions t join postings p on p.tx_id = t.id join accounts a on a.id = p.account_id
       where t.kind like 'AdminFund%' and a.code = '2000' group by 1
    ) fd on fd.uid = p.id`, 'funded join');
fs.writeFileSync('src/admin.ts', a);

let h = fs.readFileSync('public/admin.html', 'utf8').replace(/\r\n/g, '\n');
const locked = `          '<td class="num">' + money(x.locked) + '</td>' +`;
if (!h.includes(locked)) { console.error('MISSING locked cell'); process.exit(1); }
h = h.replace(locked, locked + `
          '<td class="num">' + money(x.funded) + '</td>' +`);
fs.writeFileSync('public/admin.html', h);

console.log('patched');
