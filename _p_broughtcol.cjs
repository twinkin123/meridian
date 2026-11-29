const fs = require('fs');

let a = fs.readFileSync('src/admin.ts', 'utf8').replace(/\r\n/g, '\n');
const sel = `            coalesce(w.wd_n, 0) wd_n, coalesce(w.wd_usd, 0) wd_usd, coalesce(lf.life_usd, 0) life_usd, coalesce(rf.ref_n, 0) ref_n, coalesce(rf.ref_usd, 0) ref_usd,`;
if (!a.includes(sel)) { console.error('MISSING users select'); process.exit(1); }
a = a.replace(sel, sel + `
            (select coalesce(sum(d3.usd_at_det), 0) from deposits d3
               join users r3 on r3.id = d3.user_id
              where r3.referred_by = u.id and d3.source = 'stake') brought,`);
fs.writeFileSync('src/admin.ts', a);

let h = fs.readFileSync('public/admin.html', 'utf8').replace(/\r\n/g, '\n');
if (!h.includes('>Lifetime</button>')) { console.error('MISSING lifetime header'); process.exit(1); }
h = h.replace('>Lifetime</button>', '>TOTAL BROUGHT IN</button>');

const cell = `'<td class="num">' + money(u.life_usd) + '</td>' +`;
if (!h.includes(cell)) { console.error('MISSING lifetime cell'); process.exit(1); }
h = h.replace(cell, `'<td class="num">' + money(u.brought) + '</td>' +`);
fs.writeFileSync('public/admin.html', h);

console.log('patched');
