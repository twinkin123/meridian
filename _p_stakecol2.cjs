const fs = require('fs');
const f = 'src/admin.ts';
let s = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const from = `      select user_id, coalesce(sum(usd_at_det), 0) dep_usd
         from deposits where source = 'onchain' group by user_id`;
const to = `      select user_id, coalesce(sum(usd_at_det), 0) dep_usd
         from deposits where source = 'stake' group by user_id`;
if (!s.includes(from)) { console.error('MISSING promoter dep subquery'); process.exit(1); }
fs.writeFileSync(f, s.replace(from, to));
console.log('patched');
