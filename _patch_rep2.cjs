const fs = require('fs');
let s = fs.readFileSync('public/admin.html', 'utf8').replace(/\r\n/g, '\n');
function sub(from, to, tag) {
  if (!s.includes(from)) { console.error('MISSING ' + tag); process.exit(1); }
  s = s.split(from).join(to);
}
sub("<th>Reserve</th><th>Locked</th><th>Vesting</th>", "<th>Reserve</th><th>Locked</th><th>Funded</th><th>Vesting</th>", 'header');
sub(`          '<td class="num">' + money(u.locked) + '</td>' +`,
    `          '<td class="num">' + money(u.locked) + '</td>' +
          '<td class="num">' + money(u.funded) + '</td>' +`, 'funded cell');
sub("money(u.dep_usd)", "money(u.locked)", 'staked cell');
sub("['Cover', money(j.cover)]", "['Cover', j.cover == null ? '-' : money(j.cover)]", 'recon cover');
sub(`'<tr><td>Ledger assets</td><td class="num">' + money(j.assets) + '</td></tr>' +`,
    `'<tr><td>Paper</td><td class="num">' + money(j.paper || 0) + '</td></tr>' +
        '<tr><td>Ledger assets</td><td class="num">' + money(j.assets) + '</td></tr>' +
        '<tr><td>Cover</td><td class="num"' + (Number(j.cover) < 0 ? ' style="color:#e5484d"' : '') + '>' + (j.cover == null ? '-' : money(j.cover)) + '</td></tr>' +`, 'paper+cover');
fs.writeFileSync('public/admin.html', s);
console.log('patched');
