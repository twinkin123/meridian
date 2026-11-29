const fs = require('fs');
const f = 'public/withdraw.js';
let s = fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

if (s.includes("mode = 'available'") && s.includes('in referral rewards')) {
  console.log('withdraw.js already patched, nothing to do');
  process.exit(0);
}

function sub(from, to, tag) {
  if (!s.includes(from)) { console.error('MISSING: ' + tag); process.exit(1); }
  s = s.replace(from, to);
}

sub("var overlay = null, balEl = null, bal = '0', lockY = 0;",
    "var overlay = null, balEl = null, bal = '0', lockY = 0, mode = 'available';", 'state');

sub(`        bal = j.balance || '0';
        var n = Number(bal) / 1e6;
        if (balEl) balEl.textContent = n > 0 ? money(bal) + ' available to withdraw' : 'No available balance right now';
        var all = document.getElementById('wAll');
        if (all) all.disabled = !(n >= 10);`,
`        bal = (mode === 'rewards' ? (j.rewards || '0') : (j.balance || '0'));
        var n = Number(bal) / 1e6;
        if (balEl) balEl.textContent = n > 0
          ? money(bal) + (mode === 'rewards' ? ' in referral rewards' : ' available to withdraw')
          : (mode === 'rewards' ? 'No referral rewards yet' : 'No available balance right now');
        var all = document.getElementById('wAll');
        if (all) all.disabled = mode === 'rewards' ? !(n > 0) : !(n >= 10);
        var min = document.getElementById('minLine');
        if (min) min.textContent = mode === 'rewards'
          ? 'No minimum on referral rewards.'
          : '$10 minimum. Anything under $10 stays until it reaches $10. New addresses are capped.';
        var cap = document.getElementById('capLine');
        if (cap && mode === 'rewards') cap.textContent = '';`, 'balance display');

sub(`      body: JSON.stringify({ asset: asset, address: address, usd: String(Math.round(Number(usd) * 1e6)) })`,
    `      body: JSON.stringify({ asset: asset, address: address, usd: String(Math.round(Number(usd) * 1e6)), source: mode })`, 'submit body');

sub(`'<p class="hint">$10 minimum. Anything under $10 stays until it reaches $10. New addresses are capped.</p>'`,
    `'<p class="hint" id="minLine">$10 minimum. Anything under $10 stays until it reaches $10. New addresses are capped.</p>'`, 'min line');

sub(`  function rewards() {
    var addr = document.getElementById('wAddr');
    var mine = (addr && addr.value.trim()) || '';
    if (!mine) { open(); return; }
    fetch('/wallet/balance', { credentials: 'same-origin' })`,
`  function rewards() {
    mode = 'rewards';
    if (!overlay) { open(); return; }
    loadBal();
  }

  function rewardsLegacy() {
    var addr = document.getElementById('wAddr');
    var mine = (addr && addr.value.trim()) || '';
    if (!mine) { open(); return; }
    fetch('/wallet/balance', { credentials: 'same-origin' })`, 'rewards entry');

sub(`  function open() {
    if (overlay) return;`,
`  function open() {
    if (overlay) return;
    mode = 'available';`, 'open reset');

sub(`    overlay = null; balEl = null;`, `    overlay = null; balEl = null; mode = 'available';`, 'close reset');

fs.writeFileSync(f, s);
console.log('patched');
