const fs=require('fs');
const f='public/admin.html';
let h=fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const from = `        '<tr><td>Margin</td><td class="num">' + money(j.margin) + '</td></tr>' +\n    } catch (_) {`;
const to   = `        '<tr><td>Margin</td><td class="num">' + money(j.margin) + '</td></tr>';\n    } catch (_) {`;
if (!h.includes(from)) { console.error('missing margin tail'); process.exit(1); }
fs.writeFileSync(f, h.replace(from, to));
console.log('patched');
