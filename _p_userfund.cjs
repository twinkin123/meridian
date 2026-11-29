const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const vest = `          '<td class="num">' + money(u.vesting) + '</td>' +`;
if (!h.includes(vest)) { console.error('MISSING vesting cell'); process.exit(1); }
h = h.replace(vest, `          '<td class="num">' + money(u.funded) + '</td>' +
` + vest);
fs.writeFileSync(f, h);
console.log('patched');
