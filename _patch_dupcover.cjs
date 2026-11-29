const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const needle = `'<tr><td>Cover</td><td class="num"' + (Number(j.cover) < 0 ? ' style="color:#e5484d"' : '') + '>' + (j.cover == null ? '-' : money(j.cover)) + '</td></tr>' +`;
const first = h.indexOf(needle);
const last = h.lastIndexOf(needle);
if (first < 0 || last === first) { console.error('need two cover rows'); process.exit(1); }
const lineStart = h.lastIndexOf('\n', last) + 1;
const lineEnd = h.indexOf('\n', last);
h = h.slice(0, lineStart) + h.slice(lineEnd + 1);
fs.writeFileSync(f, h);
console.log('removed duplicate');
