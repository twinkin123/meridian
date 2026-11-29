const fs = require('fs');

let a = fs.readFileSync('src/admin.ts', 'utf8').replace(/\r\n/g, '\n');
const wd = `from withdrawals group by user_id`;
const wd2 = `from withdrawals where status = 'sent' group by user_id`;
const n = a.split(wd).length - 1;
if (n < 2) { console.error('MISSING withdrawal subqueries'); process.exit(1); }
a = a.split(wd).join(wd2);
fs.writeFileSync('src/admin.ts', a);

let h = fs.readFileSync('public/admin.html', 'utf8').replace(/\r\n/g, '\n');
const th = /\n[ \t]*<th><button data-sort="referred"[^>]*>Referred<\/button><\/th>/;
if (!th.test(h)) { console.error('MISSING referred header'); process.exit(1); }
h = h.replace(th, '');

const cell = `          '<td class="num">' + money(u.ref_usd) + '<span class="sub">' + u.ref_n + ' referred</span></td>' +\n`;
if (!h.includes(cell)) { console.error('MISSING referred cell'); process.exit(1); }
h = h.replace(cell, '');
fs.writeFileSync('public/admin.html', h);

console.log('patched', n, 'withdrawal subqueries');
