const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8');
const dup = `          '<td class="num">' + money(x.brought) + '</td>' +
          '<td class="num">' + money(x.brought) + '</td>' +`;
const one = `          '<td class="num">' + money(x.brought) + '</td>' +`;
if (!h.includes(dup)) { console.error('MISSING duplicate brought cell'); process.exit(1); }
fs.writeFileSync(f, h.replace(dup, one));
console.log('patched');
