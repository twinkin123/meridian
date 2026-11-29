const fs = require('fs');
let h = fs.readFileSync('public/admin.html', 'utf8').replace(/\r\n/g, '\n');

// 1. stake count goes under Locked
const locked = `money(u.locked) + '</td>'`;
if (!h.includes(locked)) { console.error('MISSING locked cell'); process.exit(1); }
h = h.replace(locked, `money(u.locked) + '<span class="sub">' + u.stake_n + ' stakes</span></td>'`);

// 2. drop the Staked cell
const cell = `          '<td class="num">' + money(u.staked_usd) + '<span class="sub">' + u.stake_n + ' stakes</span></td>' +\n`;
if (!h.includes(cell)) { console.error('MISSING staked cell'); process.exit(1); }
h = h.replace(cell, '');

// 3. drop the Staked header
const hi = h.indexOf('<th>Staked');
if (hi < 0) { console.error('MISSING staked header'); process.exit(1); }
const he = h.indexOf('</th>', hi);
h = h.slice(0, hi) + h.slice(he + 5);

fs.writeFileSync('public/admin.html', h);
console.log('patched');
