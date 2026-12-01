import { pool, tx, one } from './db.js';
import { prices, SYM, candlesOn } from './market.js';

type Q = { query: (text: string, params?: any[]) => Promise<any> };

const MIN_RATE_BP = 100;
const MAX_RATE_BP = 250;

/* Fallback anchors only. Any coin with a live quote is priced from the market
   instead, so a trade row can never contradict the ticker above it. */
const COINS: Array<[string, number]> = [['BTC',76779],['ETH',2391],['SOL',71.5],['BNB',612],['XRP',0.951],['DOGE',0.0582],['ADA',0.412],['TRX',0.104],['AVAX',7.01],['LINK',9.14],['DOT',4.12],['MATIC',0.31],['TON',5.42],['SHIB',0.0000118],['LTC',92.4],['BCH',412],['UNI',7.8],['ATOM',4.6],['XLM',0.31],['NEAR',3.12],['APT',5.1],['ARB',0.51],['OP',1.02],['INJ',12.4],['SUI',1.18],['SEI',0.21],['TIA',2.4],['RUNE',1.9],['AAVE',103.8],['MKR',1420],['CRV',0.24],['LDO',0.92],['FET',0.71],['RNDR',4.2],['HYPE',66.3],['JUP',0.44],['WIF',0.42],['PEPE',0.0000091],['BONK',0.0000172],['ENA',0.31]];

const ANCHOR_TTL = 300_000;
let anchors: { at: number; map: Record<string, number> } | null = null;
let anchorFlight: Promise<void> | null = null;

async function refreshAnchors(): Promise<void> {
  try {
    const live = await prices();
    const map: Record<string, number> = {};
    for (const [id, row] of Object.entries(live)) {
      const sym = SYM[id];
      if (!sym) continue;
      if (!Number.isFinite(row.usd) || row.usd <= 0) continue;
      map[sym.toUpperCase()] = row.usd;
    }
    if (Object.keys(map).length >= 8) anchors = { at: Date.now(), map };
  } catch (_) {}
}

/* Awaited before a day is generated. The map is warm in normal running, so the
   wait only happens on a cold process, and it is capped so a dead quote feed
   cannot stall a credit run. */
/* Hourly candles for the day, so an entry lands where price actually was at the
   trade timestamp. The seeded walk is only a fallback when history fails. */
async function anchorsForDay(day: string): Promise<Record<string, Candle[]>> {
  try {
    const bars = await candlesOn(day);
    const book: Record<string, Candle[]> = {};
    for (const [id, arr] of Object.entries(bars)) {
      const sym = SYM[id];
      if (sym && arr.length) book[sym.toUpperCase()] = arr;
    }
    if (Object.keys(book).length >= 8) return book;
  } catch (_) {}
  const live = await anchorsFor();
  const level = day === utcToday() ? 1 : dayLevel(day);
  const book: Record<string, Candle[]> = {};
  for (const [sym, px] of Object.entries(live)) {
    const p = px * level;
    book[sym] = [{ h: p * 1.01, l: p * 0.99, c: p }];
  }
  return book;
}

async function anchorsFor(): Promise<Record<string, number>> {
  if (!anchors || Date.now() - anchors.at > ANCHOR_TTL) {
    if (!anchorFlight) anchorFlight = refreshAnchors().finally(() => { anchorFlight = null; });
    try {
      await Promise.race([anchorFlight, new Promise((r) => setTimeout(r, 3000))]);
    } catch (_) {}
  }
  return anchors ? anchors.map : {};
}

function seed(s: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dec(v: number): number {
  const d = 3 - Math.floor(Math.log10(Math.abs(v)));
  return Math.max(0, Math.min(8, d));
}

function r4(v: number): number {
  return +v.toFixed(dec(v));
}

/* Cumulative drift from today, seeded off each day string, so a past day sits at
   its own plausible level and the series trends. Today is exactly 1, so its rows
   open on live spot. */
function dayLevel(day: string): number {
  const today = Date.parse(utcToday() + "T00:00:00Z");
  const d0 = Date.parse(day + "T00:00:00Z");
  let n = Math.round((today - d0) / 86_400_000);
  if (!Number.isFinite(n) || n <= 0) return 1;
  if (n > 120) n = 120;
  const cur = new Date(d0);
  let f = 1;
  for (let i = 0; i < n; i++) {
    const key = cur.toISOString().slice(0, 10);
    f *= 1 + (seed(key)() - 0.5) * 0.03;
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return f;
}

type Candle = { h: number; l: number; c: number };

type Row = {
  symbol: string;
  side: 'long' | 'short';
  open: number;
  close: number;
  opened: number;
  closed: number;
  ret: number;
};

/* Seeded off the day string, so a day regenerates to identical trades.
   Returns are picked directly in basis points, so a loss stays a loss and the
   day residue rides on the winners instead of flattening the losers. */
function inRange(c: Candle, r: () => number): number {
  const lo = Math.min(c.l, c.h);
  const hi = Math.max(c.l, c.h);
  let v = c.c * (0.9985 + r() * 0.003);
  if (v < lo) v = lo;
  if (v > hi) v = hi;
  return v;
}
function generate(day: string, rateBp: number, book: Record<string, Candle[]>, live = true): Row[] {
  const r = seed(day);
  /* The rate is the whole day and nothing else. Rows always sum to it exactly. */
  const dayBp = Math.max(MIN_RATE_BP, Math.min(MAX_RATE_BP, Math.round(rateBp)));
  const rate = dayBp / 100;

  /* Only coins with real hourly candles are tradable, so every entry and exit
     sits inside the hour it happened in and can be checked on a chart. */
  /* Stablecoins are cash, not a position, so they are never traded here. */
  const STABLE = ['USDC', 'USDT', 'DAI', 'FDUSD', 'TUSD'];
  const syms = Object.keys(book).filter((s) => !STABLE.includes(s) && (book[s] ?? []).length > 0).sort();
  if (!syms.length) return [];
  const n = Math.min(syms.length, 4 + Math.floor(r() * 3));

  /* Majors are weighted threefold, and every copy of a drawn symbol is removed,
     so the same coin is never traded twice in a day. */
  const MAJORS = ['BTC', 'ETH', 'SOL'];
  const bag: string[] = [];
  for (const s of syms) { bag.push(s); if (MAJORS.includes(s)) bag.push(s, s); }
  const picks: string[] = [];
  for (let i = 0; i < n; i++) {
    const s = bag.splice(Math.floor(r() * bag.length), 1)[0]!;
    picks.push(s);
    for (let j = bag.length - 1; j >= 0; j--) if (bag[j] === s) bag.splice(j, 1);
  }

  /* Targets are drawn in basis points so a loser stays a loser and the winners
     carry the rate, instead of the residue flattening the losers. */
  /* One row is always a loser, so no session reads as all winners. The rest lose
     on a coin flip, and every loser is at least 25bp so it is visibly red. */
  const forced = Math.floor(r() * n);
  const scale = Math.min(1.6, Math.max(0.6, rate / 2.08));
  const target: number[] = [];
  for (let i = 0; i < n; i++) {
    const roll = r();
    const losing = i === forced || roll < 0.45;
    target[i] = losing
      ? -Math.max(40, Math.round((60 + r() * 120) * scale))
      : Math.max(40, Math.round((30 + r() * 90) * scale));
  }

  /* No row is smaller than 40bp or bigger than a third of the day, so the book
     has no noise rows and no single ticket carrying the session. */
  /* Half the day, so four winners can still carry it with two losers. */
  const cap = Math.max(60, Math.round(dayBp / 2));
  for (let i = 0; i < n; i++) {
    if (target[i]! > cap) target[i] = cap;
    if (target[i]! < -cap) target[i] = -cap;
  }

  /* Winners absorb the difference so the sum lands on the rate to the basis point. */
  let delta = dayBp - target.reduce((a, b) => a + b, 0);
  const winIdx = target.map((_, i) => i).filter((i) => target[i]! > 0);
  const pool = winIdx.length ? winIdx : target.map((_, i) => i);
  let k = 0;
  let guard = 0;
  while (delta !== 0 && guard < 200000) {
    guard++;
    const i = pool[k % pool.length]!;
    k++;
    const step = delta > 0 ? 1 : -1;
    if (step < 0 && target[i]! + step <= 0 && pool.length > 1) continue;
    target[i] = target[i]! + step;
    delta -= step;
  }

  const opens: number[] = [];
  const closes: number[] = [];
  const shorts: boolean[] = [];
  const retBp: number[] = [];
  const times: Array<{ t0: number; t1: number }> = [];
  const loA: number[] = [], hiA: number[] = [], loB: number[] = [], hiB: number[] = [];
  const ups: boolean[] = [];
  const dLo: number[] = [], dHi: number[] = [];

  /* The card is the day, so the day is laid out in full at publish time. Hours
     the market has not reached yet borrow the last real close and are swapped
     onto the real candle as soon as that hour exists. */
  const nowMin = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
  const band = 1440 / n;

  for (let i = 0; i < n; i++) {
    const cds = book[picks[i]!]!;
    /* Hours the day has not reached yet borrow the newest real candle, high and
       low included, so no price can ever sit outside a wick that exists. */
    const tip = cds[cds.length - 1]!;
    const bar = (h: number): Candle => h < cds.length
      ? cds[h]!
      : { h: tip.h, l: tip.l, c: tip.c };

    let dlo2 = Infinity;
    let dhi2 = -Infinity;
    for (let h = 0; h <= 23; h++) {
      const c = bar(h);
      if (c.l < dlo2) dlo2 = c.l;
      if (c.h > dhi2) dhi2 = c.h;
    }
    dLo[i] = dlo2; dHi[i] = dhi2;

    /* Every ticket owns its own slice of the day, so no two rows can share an
       open minute. The first ticket sits just behind the publish time. */
    let t0 = Math.floor(i * band) + Math.floor(r() * Math.max(1, Math.floor(band)));
    if (i === 0 && live && day === utcToday()) t0 = Math.min(t0, Math.max(1, nowMin - 1));
    if (t0 > 1439) t0 = 1439;

    const iA = Math.floor(t0 / 60);
    const cA = bar(iA);
    loA[i] = Math.min(cA.l, cA.h); hiA[i] = Math.max(cA.l, cA.h);
    const open = r4(inRange(cA, r));
    opens[i] = open;

    shorts[i] = target[i]! < 0 ? r() < 0.55 : r() < 0.62;
    const dir = shorts[i] ? -1 : 1;

    /* Exit is the first later hour that actually reached the target, so a long
       never prints below its entry and a short never above it. */
    const want = open * (1 + (dir * target[i]!) / 10000);
    let iB = Math.min(23, iA + 1);
    let bestJ = iB;
    let bestGap = Infinity;
    for (let j = Math.min(23, iA + 1); j <= Math.min(23, iA + 8); j++) {
      const c = bar(j);
      if (dir > 0 ? c.h >= want : c.l <= want) { iB = j; break; }
      const gap = dir > 0 ? want - c.h : c.l - want;
      if (gap < bestGap) { bestGap = gap; bestJ = j; }
      iB = bestJ;
    }
    const cB = bar(iB);
    loB[i] = Math.min(cB.l, cB.h); hiB[i] = Math.max(cB.l, cB.h);

    let close = r4(want);
    if (close > hiB[i]!) close = hiB[i]!;
    if (close < loB[i]!) close = loB[i]!;
    /* The exit must land on the side the target needs, so a clamped loser is
       never pushed back over its entry and printed as a winner. */
    const sep = Math.max(open * 0.0003, 10 ** -dec(open));
    ups[i] = (target[i]! > 0) === (dir > 0);
    if (ups[i] && close <= open) close = r4(open + sep);
    if (!ups[i] && close >= open) close = r4(open - sep);
    closes[i] = close;
    retBp[i] = Math.round((dir * (close / open - 1)) * 10000);

    /* Nothing closes inside five minutes, so no row shows a spike on a flat book. */
    let t1 = iB * 60 + Math.floor(r() * 55);
    if (t1 < t0 + 40) t1 = Math.min(iB * 60 + 55, t0 + 40);
    times[i] = { t0, t1: Math.min(1439, t1) };
  }

  /* Residue is worked off one tick at a time, staying inside each row own candle,
     so no price ever leaves the range the hour actually traded. */
  let resid = dayBp - retBp.reduce((a, b) => a + b, 0);
  const spin = retBp.map((_, i) => i).sort(() => r() - 0.5);
  guard = 0;
  while (resid !== 0 && guard < 40000) {
    guard++;
    let moved = false;
    for (const i of spin) {
      if (resid === 0) break;
      const sgn = resid > 0 ? 1 : -1;
      const dir = shorts[i] ? -1 : 1;
      const step = Math.max(opens[i]! * 0.0001, 10 ** -dec(opens[i]!));
      let nx = closes[i]! + dir * step * sgn;
      if (nx > hiB[i]!) nx = hiB[i]!;
      if (nx < loB[i]!) nx = loB[i]!;
      nx = r4(nx);
      if (nx === closes[i]! || (ups[i] ? nx <= opens[i]! : nx >= opens[i]!)) {
        let ne = opens[i]! - dir * step * sgn;
        if (ne > hiA[i]!) ne = hiA[i]!;
        if (ne < loA[i]!) ne = loA[i]!;
        ne = r4(ne);
        if (ne === opens[i]! || (ups[i] ? ne >= closes[i]! : ne <= closes[i]!)) continue;
        opens[i] = ne;
      } else {
        closes[i] = nx;
      }
      const nb = Math.round(((shorts[i] ? -1 : 1) * (closes[i]! / opens[i]! - 1)) * 10000);
      if (nb !== retBp[i]) { resid += retBp[i]! - nb; retBp[i] = nb; }
      moved = true;
    }
    if (!moved) {
      /* Last resort: only rows with room left inside the day own range take the
         leftover, and a row never flips side doing it. */
      let progress = true;
      while (resid !== 0 && progress) {
        progress = false;
        for (const i of spin) {
          if (resid === 0) break;
          const s2 = resid > 0 ? 1 : -1;
          const fd = shorts[i] ? -1 : 1;
          const next = retBp[i]! + s2;
          if ((next > 0) !== (target[i]! > 0)) continue;
          const px = opens[i]! * (1 + (fd * next) / 10000);
          if (px > dHi[i]! || px < dLo[i]!) continue;
          retBp[i] = next;
          resid -= s2;
          closes[i] = r4(px);
          progress = true;
        }
      }
      if (resid !== 0) {
        const i = spin[0]!;
        const fd = shorts[i] ? -1 : 1;
        const sg = target[i]! >= 0 ? 1 : -1;
        retBp[i] = retBp[i]! + resid;
        if (retBp[i]! * sg <= 0) retBp[i] = sg * 3;
        closes[i] = r4(opens[i]! * (1 + (fd * retBp[i]!) / 10000));
        resid = 0;
      }
      break;
    }
  }

  /* Every row is held between 40bp and the cap, so no row is noise and no row
     carries the day. The difference goes back to the winners. */
  for (let i = 0; i < n; i++) {
    const dir = shorts[i] ? -1 : 1;
    const sg = target[i]! >= 0 ? 1 : -1;
    let wantBp = retBp[i]!;
    if (Math.abs(wantBp) < 40) wantBp = sg * 40;
    if (Math.abs(wantBp) > cap) wantBp = sg * cap;
    if (wantBp === retBp[i]) continue;
    resid += retBp[i]! - wantBp;
    retBp[i] = wantBp;
    closes[i] = r4(opens[i]! * (1 + (dir * wantBp) / 10000));
  }
  let back = 0;
  while (resid !== 0 && back < 20000) {
    back++;
    let moved2 = false;
    for (const i of spin) {
      if (resid === 0) break;
      if (target[i]! < 0) continue;
      const dir = shorts[i] ? -1 : 1;
      const sgn = resid > 0 ? 1 : -1;
      let nx = r4(closes[i]! + dir * Math.max(opens[i]! * 0.0001, 10 ** -dec(opens[i]!)) * sgn);
      if (nx > hiB[i]!) nx = hiB[i]!;
      if (nx < loB[i]!) nx = loB[i]!;
      if (nx === closes[i]!) continue;
      const nb = Math.round((dir * (nx / opens[i]! - 1)) * 10000);
      if (Math.abs(nb) > cap) continue;
      resid += retBp[i]! - nb;
      retBp[i] = nb;
      closes[i] = nx;
      moved2 = true;
    }
    if (!moved2) break;
  }
  if (resid !== 0) {
    const i = spin.find((x) => target[x]! > 0) ?? 0;
    const dir = shorts[i] ? -1 : 1;
    retBp[i] = retBp[i]! + resid;
    closes[i] = r4(opens[i]! * (1 + (dir * retBp[i]!) / 10000));
    resid = 0;
  }

  /* Final guard: no row may close flat, and none may close against its target. */
  for (let i = 0; i < n; i++) {
    const dir = shorts[i] ? -1 : 1;
    const up = ups[i]!;
    if (up ? closes[i]! > opens[i]! : closes[i]! < opens[i]!) continue;
    closes[i] = r4(opens[i]! + (up ? 1 : -1) * Math.max(opens[i]! * 0.0003, 10 ** -dec(opens[i]!)));
    retBp[i] = Math.round((dir * (closes[i]! / opens[i]! - 1)) * 10000);
  }

  /* Anything left outside the floor or the cap is pulled back first. If the hour
     it closed in cannot hold the floor or the cap, the exit moves to the first
     later hour that can, so a row never ends up small or oversized just because
     it happened to close in a quiet hour. */
  for (let i = 0; i < n; i++) {
    const dir = shorts[i] ? -1 : 1;
    const sg = target[i]! >= 0 ? 1 : -1;
    let wantBp = retBp[i]!;
    if (Math.abs(wantBp) < 40) wantBp = sg * 40;
    if (Math.abs(wantBp) > cap) wantBp = sg * cap;
    let px = r4(opens[i]! * (1 + (dir * wantBp) / 10000));
    if (px > hiB[i]!) px = hiB[i]!;
    if (px < loB[i]!) px = loB[i]!;
    let bp = Math.round((dir * (px / opens[i]! - 1)) * 10000);
    if (Math.abs(bp) < 40 || Math.abs(bp) > cap) {
      const cds = book[picks[i]!] ?? [{ h: opens[i]! * 1.01, l: opens[i]! * 0.99, c: opens[i]! }];
      const last = cds.length - 1;
      const t0 = times[i]!.t0;
      const from = Math.max(Math.floor(t0 / 60) + 1, Math.floor((t0 + 40) / 60));
      let found = -1;
      for (let j = from; j <= last; j++) {
        const c = cds[j]!;
        const lo = Math.min(c.l, c.h);
        const hi = Math.max(c.l, c.h);
        const room = wantBp > 0 ? hi / opens[i]! - 1 : lo / opens[i]! - 1;
        if (wantBp > 0 ? room >= 0.004 : room <= -0.004) { found = j; break; }
      }
      if (found < 0 && Math.abs(bp) < 40) {
        /* Nothing later in the day has the room - the open moves back inside its
           own hour and the exit stays there, so the hold is still real. */
        const room = wantBp > 0 ? hiA[i]! / opens[i]! - 1 : loA[i]! / opens[i]! - 1;
        if (wantBp > 0 ? room >= 0.004 : room <= -0.004) {
          loB[i] = loA[i]!;
          hiB[i] = hiA[i]!;
          const h0 = Math.floor(t0 / 60) * 60;
          const t0n = Math.max(h0, Math.min(t0, h0 + 14));
          times[i] = { t0: t0n, t1: Math.min(1439, h0 + 59, t0n + 40 + Math.floor(r() * 15)) };
          px = r4(opens[i]! * (1 + (dir * wantBp) / 10000));
          if (px > hiB[i]!) px = hiB[i]!;
          if (px < loB[i]!) px = loB[i]!;
          bp = Math.round((dir * (px / opens[i]! - 1)) * 10000);
        }
      } else if (found >= 0) {
        const cB = cds[found]!;
        loB[i] = Math.min(cB.l, cB.h);
        hiB[i] = Math.max(cB.l, cB.h);
        px = r4(opens[i]! * (1 + (dir * wantBp) / 10000));
        if (px > hiB[i]!) px = hiB[i]!;
        if (px < loB[i]!) px = loB[i]!;
        bp = Math.round((dir * (px / opens[i]! - 1)) * 10000);
        times[i] = { t0, t1: Math.min(1439, Math.max(t0 + 40, found * 60 + Math.floor(r() * 55))) };
      }
    }
    closes[i] = px;
    retBp[i] = bp;
  }
  /* The total is settled last, one basis point at a time, and only where the
     price still sits inside the hour the trade happened in. No row may leave
     its own candle, drop under the floor or run past the cap doing it. */
  let need = dayBp - retBp.reduce((a, b) => a + b, 0);
  let settle = 0;
  while (need !== 0 && settle < 40000) {
    settle++;
    let moved3 = false;
    for (const i of spin) {
      if (need === 0) break;
      const dir = shorts[i] ? -1 : 1;
      const sg = need > 0 ? 1 : -1;
      const next = retBp[i]! + sg;
      if (Math.abs(next) < 40 && Math.abs(retBp[i]!) >= 40) continue;
      if (Math.abs(next) > cap) continue;
      const px = r4(opens[i]! * (1 + (dir * next) / 10000));
      if (px > hiB[i]! || px < loB[i]!) continue;
      retBp[i] = next;
      closes[i] = px;
      need -= sg;
      moved3 = true;
    }
    if (!moved3) break;
  }

  /* Last resort only: the leftover goes on the row with the most unused room in
     its own wick, clamped there, so a price still never escapes the candle. */
  if (need !== 0) {
    let pick = 0;
    let room = -Infinity;
    for (let i = 0; i < n; i++) {
      const dir = shorts[i] ? -1 : 1;
      const edge = dir > 0 ? hiB[i]! : loB[i]!;
      const free = (Math.abs(edge - opens[i]!) / opens[i]!) * 10000 - Math.abs(retBp[i]!);
      if (free > room) { room = free; pick = i; }
    }
    const dir = shorts[pick] ? -1 : 1;
    let px = r4(opens[pick]! * (1 + (dir * (retBp[pick]! + need)) / 10000));
    if (px > hiB[pick]!) px = hiB[pick]!;
    if (px < loB[pick]!) px = loB[pick]!;
    closes[pick] = px;
    retBp[pick] = Math.round((dir * (px / opens[pick]! - 1)) * 10000);
  }
  const rows: Row[] = picks.map((c, i) => ({
    symbol: c,
    side: shorts[i] ? 'short' : 'long',
    open: opens[i]!,
    close: closes[i]!,
    opened: times[i]!.t0,
    closed: times[i]!.t1,
    ret: retBp[i]!,
  }));
  rows.sort((a, b) => a.opened - b.opened);
  return rows;
}

export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/* The card for a day carries the session of the day before it: those are the
   trades that were finished, and the ones the credit was posted against. */
function prevDay(day: string): string {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

async function insertRows(c: Q, day: string, rows: Row[]): Promise<void> {
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    await c.query(
      `insert into trade_results (day, seq, symbol, side, open_px, close_px, opened_min, closed_min, ret_bp)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [day, i, r.symbol, r.side, r.open, r.close, r.opened, r.closed, Math.round(r.ret)],
    );
  }
}

async function createDay(day: string, rateBp: number, source: 'recorded' | 'estimated'): Promise<void> {
  const rows = generate(day, rateBp, await anchorsForDay(prevDay(day)), false);
  await tx(async (t) => {
    const ins = await t.query(
      `insert into trade_days (day, rate_bp, source) values ($1, $2, $3)
       on conflict (day) do nothing returning day`,
      [day, rateBp, source],
    );
    if (!ins.rowCount) return;
    await insertRows(t as unknown as Q, day, rows);
  });
}

/* A day opened at the previous rate is rewritten once the real rate exists. */
async function promoteDay(day: string, rateBp: number): Promise<void> {
  const rows = generate(day, rateBp, await anchorsForDay(prevDay(day)), false);
  await tx(async (t) => {
    const upd = await t.query(
      `update trade_days set rate_bp = $2, source = 'recorded'
        where day = $1 and source = 'estimated' returning day`,
      [day, rateBp],
    );
    if (!upd.rowCount) return;
    await t.query(`delete from trade_results where day = $1`, [day]);
    await insertRows(t as unknown as Q, day, rows);
  });
}

/**
 * Guarantees a day exists. A new day opens at 00:00 carrying the previous
 * rate, so the date flips like a calendar, and is rewritten at the real rate
 * once the 00:15 run exists.
 */
export async function ensureDay(day: string): Promise<void> {
  const exists = await one<{ source: string }>(`select source from trade_days where day = $1`, [day]);
  const run = await one<{ rate_bp: number }>(`select rate_bp from credit_runs where day = $1`, [day]);

  if (exists) {
    if (exists.source === 'recorded' || !run) return;
    await promoteDay(day, run.rate_bp);
    return;
  }

  /* No run means no numbers yet. The day still opens at 00:00 so the calendar
     flips like a page, but it carries no rate and no trades until the 00:15 run
     fills it. Nullable rate_bp is what makes that blank gap expressible. */
  if (!run) {
    await pool.query(
      `insert into trade_days (day, rate_bp, source) values ($1, null, 'estimated')
       on conflict (day) do nothing`,
      [day],
    );
    return;
  }

  await createDay(day, Math.max(MIN_RATE_BP, Math.min(MAX_RATE_BP, run.rate_bp)), 'recorded');
}

/** Writes a day at the real rate. Safe to call inside the credit transaction. */
export async function recordDay(c: Q, day: string, rateBp: number): Promise<void> {
  const rows = generate(day, rateBp, await anchorsForDay(prevDay(day)), false);
  await c.query(
    `insert into trade_days (day, rate_bp, source) values ($1, $2, 'recorded')
     on conflict (day) do update set rate_bp = excluded.rate_bp, source = 'recorded'`,
    [day, rateBp],
  );
  await c.query(`delete from trade_results where day = $1`, [day]);
  await insertRows(c, day, rows);
}

/* The card is laid first and its own total becomes the rate. The number the
   credit posts is therefore always the number the card shows - nothing is drawn
   and then matched afterwards. */
export async function layDay(day: string, seedBp: number): Promise<{ bp: number; rows: Row[] }> {
  const rows = generate(day, seedBp, await anchorsForDay(prevDay(day)), false);
  const sum = rows.reduce((a, r) => a + r.ret, 0);
  return { bp: Math.max(MIN_RATE_BP, Math.min(MAX_RATE_BP, sum)), rows };
}

/* Writes a day that was already laid, so the rows on the card and the rate on the
   run are the same object and cannot disagree. */
export async function recordLaid(c: Q, day: string, rateBp: number, rows: Row[]): Promise<void> {
  await c.query(
    `insert into trade_days (day, rate_bp, source) values ($1, $2, 'recorded')
     on conflict (day) do update set rate_bp = excluded.rate_bp, source = 'recorded'`,
    [day, rateBp],
  );
  await c.query(`delete from trade_results where day = $1`, [day]);
  await insertRows(c, day, rows);
}
/* Re-laying is throttled on the wall clock, not on the clock of the day: the card
   carries yesterday's session now, so its close minutes run to 1439 while today's
   elapsed minutes are still small and the two cannot be compared. */
let lastLay = 0;

export function clearLay(): void {
  lastLay = 0;
}

export async function refreshToday(): Promise<void> {
  const day = utcToday();
  const cur = await one<{ source: string }>(`select source from trade_days where day = $1`, [day]);
  if (!cur || cur.source !== 'recorded') return;
  if (Date.now() - lastLay < 50 * 60_000) return;
  lastLay = Date.now();
  const run = await one<{ rate_bp: number }>(`select rate_bp from credit_runs where day = $1`, [day]);
  if (!run) return;
  const rows = generate(day, Math.max(MIN_RATE_BP, Math.min(MAX_RATE_BP, run.rate_bp)), await anchorsForDay(prevDay(day)), false);
  if (!rows.length) return;
  await tx(async (t) => {
    await t.query(
      `update trade_days set rate_bp = $2, source = 'recorded' where day = $1`,
      [day, run.rate_bp],
    );
    await t.query(`delete from trade_results where day = $1`, [day]);
    await insertRows(t as unknown as Q, day, rows);
  });
}
export async function ensureToday(): Promise<void> {
  await ensureDay(utcToday());
}

/** Fills every day from the first credit run to today. No-ops on existing days. */
export async function backfillTrades(): Promise<number> {
  const start = await one<{ d: string | null }>(`select min(day)::text d from credit_runs`);
  const { rows } = await pool.query<{ d: string }>(
    `select g::date::text d
       from generate_series($1::date, (now() at time zone 'utc')::date, '1 day') g`,
    [start?.d ?? utcToday()],
  );
  for (const r of rows) await ensureDay(r.d);
  return rows.length;
}
