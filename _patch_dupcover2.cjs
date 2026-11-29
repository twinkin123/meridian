const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const needle = `'<tr><td>Cover</td><td class="num">' + money(j.cover) + '</td></tr>';`;
const i = h.indexOf(needle);
if (i < 0) { console.error('missing original cover row'); process.exit(1); }
const lineStart = h.lastIndexOf('\n', i) + 1;
const lineEnd = h.indexOf('\n', i);
h = h.slice(0, lineStart) + h.slice(lineEnd + 1);
fs.writeFileSync(f, h);
console.log('removed');
