import { close } from '../src/db.js';
import { minutesOn, SYM } from '../src/market.js';
import { layDay } from '../src/trades.js';

const day = process.argv[2] ?? '2026-12-01';
const want = Number(process.argv[3] ?? 238);
const decOf = (v: number) => Math.max(0, Math.min(8, 3 - Math.floor(Math.log10(Math.abs(v)))));
const pxAt = (s: number[], m: number) => {
  if (s[m] > 0) return s[m];
  for (let k = m + 1; k < s.length; k++) if (s[k] > 0) return s[k];
  for (let k = m - 1; k >= 0; k--) if (s[k] > 0) return s[k];
  return 0;
};
const hhmm = (m: number) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

const pd = (() => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
const bars = await minutesOn(pd);
const book: Record<string, number[]> = {};
for (const [id, arr] of Object.entries(bars)) {
  const s = SYM[id]?.toUpperCase();
  if (s) book[s] = arr;
}
const loaded = Object.keys(book).filter((s) => book[s].some((v) => v > 0));
console.log(`session ${pd}: ${loaded.length} symbols loaded`);
if (loaded.length < 8) { console.log('under 8 symbols - generator would fall back'); await close(); process.exit(1); }

const laid = await layDay(day, want);
const sum = laid.rows.reduce((a, r) => a + r.ret, 0);
const cap = Math.max(60, Math.round(laid.bp));

console.log(`\nTrade results        ${day.toUpperCase()}`);
console.log(`Session: ${pd}                       +${(sum / 100).toFixed(2)}%`);
console.log('---------------------------------------------------------');
for (const r of laid.rows) {
  console.log(`  ${r.side === 'short' ? 'SHORT' : 'LONG '} ${r.symbol.padEnd(5)} ${r.open} -> ${r.close}   ${hhmm(r.opened)}-${hhmm(r.closed)}   ${r.ret > 0 ? '+' : ''}${r.ret}bp`);
}
console.log('---------------------------------------------------------');

const A: Array<[string, boolean, string]> = [];
A.push(['total is exactly ' + laid.bp, sum === laid.bp, sum + 'bp']);
A.push(['header reads ' + (laid.bp / 100).toFixed(2) + '%', (sum / 100).toFixed(2) === (laid.bp / 100).toFixed(2), (sum / 100).toFixed(2) + '%']);
const dev = (r: any, w: string) => { const p = pxAt(book[r.symbol], r[w]); return Math.abs(r[w === 'opened' ? 'open' : 'close'] - p) / (10 ** -decOf(p)); };
const worst = Math.max(...laid.rows.map((r) => Math.max(dev(r, 'opened'), dev(r, 'closed'))));
A.push(['every price is the real print', worst <= 0.5 + 1e-9, 'worst ' + worst.toFixed(3) + ' tick']);
A.push(['no stablecoin', laid.rows.every((r) => !['USDC','USDT','DAI'].includes(r.symbol)), '']);
A.push(['holds >= 40 min', laid.rows.every((r) => r.closed >= r.opened + 40), '']);
A.push(['holds <= 24h', laid.rows.every((r) => r.closed - r.opened <= 1439), '']);
A.push(['at least one loser', laid.rows.some((r) => r.ret < 0), String(laid.rows.filter((r) => r.ret < 0).length)]);
A.push(['4-7 rows', laid.rows.length >= 4 && laid.rows.length <= 7, laid.rows.length + ' rows']);
A.push(['both sides', new Set(laid.rows.map((r) => r.side)).size === 2 || laid.rows.length < 4, laid.rows.length + ' rows']);
A.push(['no repeated ticker', new Set(laid.rows.map((r) => r.symbol)).size === laid.rows.length, laid.rows.length + ' rows']);
A.push(['rows within 10..cap+10', laid.rows.every((r) => Math.abs(r.ret) >= 10 && Math.abs(r.ret) <= cap + 10), 'cap ' + cap]);
A.push(['deterministic', JSON.stringify((await layDay(day, laid.bp)).rows) === JSON.stringify(laid.rows), '']);

for (const [n, ok, note] of A) console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${n}${note ? '  [' + note + ']' : ''}`);
const bad = A.filter((a) => !a[1]).length;
console.log(bad ? `\n${bad} FAILED - nothing would be written` : `\nall ${A.length} checks passed`);
await close();
process.exit(bad ? 1 : 0);
