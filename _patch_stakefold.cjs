const fs = require('fs');

// --- admin.ts: stake_n / staked_usd ---
let s = fs.readFileSync('src/admin.ts', 'utf8').replace(/\r\n/g, '\n');
function sub(from, to, tag) {
  if (!s.includes(from)) { console.error('MISSING ' + tag); process.exit(1); }
  s = s.split(from).join(to);
}
sub("coalesce(rf.ref_n, 0) ref_n, coalesce(rf.ref_usd, 0) ref_usd, coalesce(fd.funded, 0) funded,",
    "coalesce(rf.ref_n, 0) ref_n, coalesce(rf.ref_usd, 0) ref_usd, coalesce(fd.funded, 0) funded, coalesce(st.stake_n, 0) stake_n,", 'stake col');
sub(`    ) fd on fd.uid = u.id`,
    `    ) fd on fd.uid = u.id
    left join (
      select user_id, count(*)::int stake_n
        from deposits where source = 'stake' and released_at is null group by user_id
    ) st on st.user_id = u.id`, 'stake join');
fs.writeFileSync('src/admin.ts', s);

// --- admin.html: count under Locked, drop the Staked column ---
let h = fs.readFileSync('public/admin.html', 'utf8').replace(/\r\n/g, '\n');
const locked = `money(u.locked) + '</td>'`;
if (!h.includes(locked)) { console.error('MISSING locked cell'); process.exit(1); }
h = h.replace(locked, `money(u.locked) + '<span class="sub">' + u.stake_n + ' stakes</span></td>'`);

const cell = `          '<td class="num">' + money(u.locked) + '<span class="sub">' + u.dep_n + ' staked</span></td>' +\n`;
if (!h.includes(cell)) { console.error('MISSING staked cell'); process.exit(1); }
h = h.replace(cell, '');

const hi = h.indexOf('<th>Staked');
if (hi < 0) { console.error('MISSING staked header'); process.exit(1); }
h = h.slice(0, hi) + h.slice(h.indexOf('</th>', hi) + 5);

fs.writeFileSync('public/admin.html', h);
console.log('patched');
