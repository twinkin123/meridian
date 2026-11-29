const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const from = `'<span class="sub">drift ' + money(x.drift) + '</span></div>`;
const to = `'<span class="sub">' + (x.verdict === 'insolvent' ? 'cover ' + (x.cover == null ? '-' : money(x.cover)) : 'drift ' + money(x.drift)) + '</span></div>`;
if (!h.includes(from)) { console.error('missing run sub'); process.exit(1); }
fs.writeFileSync(f, h.replace(from, to));
console.log('patched');
