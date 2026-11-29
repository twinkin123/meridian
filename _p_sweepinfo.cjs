const fs = require('fs');
const f = 'public/admin.html';
let h = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

const fn = `  function sweepQty(a, raw){
    var d = a === 'SOL' ? 9 : 6;
    return (Number(raw || 0) / Math.pow(10, d)).toFixed(d === 9 ? 6 : 2);
  }

  async function loadSweeps(){`;
if (!h.includes('  async function loadSweeps(){')) { console.error('MISSING loadSweeps'); process.exit(1); }
h = h.replace('  async function loadSweeps(){', fn);

const from = `            return '<li><div>' + s.deposit_address + '<span class="sub">' + s.asset + ' ' + s.amount_raw + '</span></div><span class="pill">' + s.status + '</span></li>';`;
const to = `            return '<li><div>' + esc(s.deposit_address.slice(0, 4) + '...' + s.deposit_address.slice(-4)) +
              '<span class="sub">' + esc(s.asset) + ' ' + sweepQty(s.asset, s.amount_raw) + ' - ' + ago(s.created_at) +
              (Number(s.attempts) > 1 ? ' - ' + s.attempts + ' attempts' : '') + '</span>' +
              (s.error ? '<span class="sub" style="color:#e5484d">' + esc(s.error) + '</span>' : '') +
              '</div><span class="pill' + (s.status === 'failed' ? ' bad' : '') + '">' + esc(s.status) + '</span></li>';`;
if (!h.includes(from)) { console.error('MISSING sweep row'); process.exit(1); }
h = h.replace(from, to);

fs.writeFileSync(f, h);
console.log('patched');
