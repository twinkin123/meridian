const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8');

const dup = `          '<td class="num">' + money(u.funded) + '</td>' +
          '<td class="num">' + money(u.funded) + '</td>' +`;
const one = `          '<td class="num">' + money(u.funded) + '</td>' +`;
if (!h.includes(dup)) { console.error('MISSING duplicate funded'); process.exit(1); }
h = h.replace(dup, one);

const wd = `          '<td class="num">' + money(u.wd_usd) + '<span class="sub">' + u.wd_n + ' wd</span></td>' +`;
if (!h.includes(wd)) { console.error('MISSING wd cell'); process.exit(1); }
h = h.replace(wd, `          '<td class="num">' + money(u.dep_usd) + '<span class="sub">' + u.dep_n + ' staked</span></td>' +
` + wd);

fs.writeFileSync(f, h);
console.log('patched');
