const fs = require('fs');
const f = 'public/withdraw.js';
let s = fs.readFileSync(f, 'utf8');
function sub(from, to) {
  if (!s.includes(from)) { console.error('MISSING: ' + from.slice(0, 70)); process.exit(1); }
  s = s.replace(from, to);
}

sub("var overlay = null, balEl = null, bal = '0', lockY = 0;",
    "var overlay = null, balEl = null, bal = '0', lockY = 0, mode = 'available';");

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
        if (cap && mode === 'rewards') cap.textContent = '';`);

sub(`      body: JSON.stringify({ asset: asset, address: address, usd: String(Math.round(Number(usd) * 1e6)) })`,
    `      body: JSON.stringify({ asset: asset, address: address, usd: String(Math.round(Number(usd) * 1e6)), source: mode })`);

sub(`'<p class="hint">$10 minimum. Anything under $10 stays until it reaches $10. New addresses are capped.</p>'`,
    `'<p class="hint" id="minLine">$10 minimum. Anything under $10 stays until it reaches $10. New addresses are capped.</p>'`);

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
    fetch('/wallet/balance', { credentials: 'same-origin' })`);

sub(`  function open() {
    if (overlay) return;`, `  function open() {
    if (overlay) return;
    mode = 'available';`);

sub(`    overlay = null; balEl = null;`, `    overlay = null; balEl = null; mode = 'available';`);

fs.writeFileSync(f, s);
console.log('patched');
