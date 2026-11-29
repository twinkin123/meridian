import { pool, tx, one } from './db.js';
import { prices, SYM, candlesOn } from './market.js';

type Q = { query: (text: string, params?: any[]) => Promise<any> };

const MIN_RATE_BP = 100;
const MAX_RATE_BP = 350;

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
function generate(day: string, rateBp: number, book: Record<string, Candle[]>): Row[] {
  const r = seed(day);
  const rate = rateBp / 100;
  const n = 4 + Math.floor(r() * 3);

  const price: Record<string, number> = {};
  for (const [sym, arr] of Object.entries(book)) price[sym] = arr[arr.length - 1]!.c;
  for (const c of COINS) if (price[c[0]] == null) price[c[0]] = c[1];

  /* Majors are weighted threefold so the book looks like a real one. */
  const MAJORS = ["BTC", "ETH", "SOL"];
  const bag: string[] = [];
  for (const sym of Object.keys(price)) {
    bag.push(sym);
    if (MAJORS.includes(sym)) bag.push(sym, sym);
  }
  const picks: string[] = [];
  for (let i = 0; i < n; i++) picks.push(bag.splice(Math.floor(r() * bag.length), 1)[0]!);

  /* Targets are drawn in basis points so a loser stays a genuine loser. */
  const scale = Math.min(1.6, Math.max(0.6, rate / 2.08));
  const target: number[] = [];
  for (let i = 0; i < n; i++) {
    const losing = r() < 0.45;
    target[i] = losing ? -Math.round((60 + r() * 120) * scale) : Math.round((30 + r() * 90) * scale);
  }

  /* Targets already sum to rateBp, so the winners carry the day and the price
     loop below only has clamp error left to fix. */
  let delta = rateBp - target.reduce((a, b) => a + b, 0);
  const winIdx = target.map((_, i) => i).filter((i) => target[i]! > 0);
  const pool = winIdx.length ? winIdx : target.map((_, i) => i);
  let k = 0;
  while (delta !== 0) {
    const i = pool[k % pool.length]!;
    target[i] = target[i]! + (delta > 0 ? 1 : -1);
    delta += delta > 0 ? -1 : 1;
    k++;
  }

  const opens: number[] = [];
  const closes: number[] = [];
  const shorts: boolean[] = [];
  const retBp: number[] = [];
  const loA: number[] = [];
  const hiA: number[] = [];
  const loB: number[] = [];
  const hiB: number[] = [];
  const dLo: number[] = [];
  const dHi: number[] = [];
  const times: Array<{ t0: number; t1: number }> = [];
  /* Today cannot hold a trade later than the clock, so its times stop at now. */
  const nowMin = day === utcToday()
    ? Math.max(40, new Date().getUTCHours() * 60 + new Date().getUTCMinutes())
    : 1439;
  for (let i = 0; i < n; i++) {
    const px = price[picks[i]!]!;
    const cds = book[picks[i]!] ?? [{ h: px * 1.01, l: px * 0.99, c: px }];
    const last = cds.length - 1;
    let dlo2 = Infinity;
    let dhi2 = -Infinity;
    for (const c of cds) { if (c.l < dlo2) dlo2 = c.l; if (c.h > dhi2) dhi2 = c.h; }
    dLo[i] = dlo2; dHi[i] = dhi2;
    const span = Math.max(1, nowMin - 40);
    const t0 = 5 + Math.floor(r() * span);
    const iA = Math.min(last, Math.floor((t0 / 1440) * cds.length));
    const cA = cds[iA]!;
    loA[i] = Math.min(cA.l, cA.h); hiA[i] = Math.max(cA.l, cA.h);
    opens[i] = r4(inRange(cA, r));
    shorts[i] = target[i]! < 0 ? r() < 0.55 : r() < 0.62;
    const dir = shorts[i] ? -1 : 1;
    const want = opens[i]! * (1 + (dir * target[i]!) / 10000);
    /* The exit hour is the first one whose range actually holds the target, so a
       position is held until price gets there instead of closing inside a minute. */
    let iB = Math.min(last, iA + 1);
    for (let j = iA + 1; j <= last; j++) {
      const c = cds[j]!;
      if (want >= Math.min(c.l, c.h) && want <= Math.max(c.l, c.h)) { iB = j; break; }
    }
    const cB = cds[iB]!;
    loB[i] = Math.min(cB.l, cB.h); hiB[i] = Math.max(cB.l, cB.h);
    let e = want;
    if (e < loB[i]!) e = loB[i]!;
    if (e > hiB[i]!) e = hiB[i]!;
    closes[i] = r4(e);
    retBp[i] = Math.round(((shorts[i] ? -1 : 1) * (closes[i]! / opens[i]! - 1)) * 10000);
    const t1 = Math.min(nowMin, Math.max(t0 + 10, iB * 60 + Math.floor(r() * 55)));
    times[i] = { t0, t1 };
  }
  /* Residue is worked off by sliding a price one tick at a time, staying inside
     its own candle, so no value ever leaves the real range. */
  let resid = rateBp - retBp.reduce((a, b) => a + b, 0);
  const spin = retBp.map((_, i) => i).sort(() => r() - 0.5);
  let guard = 0;
  while (resid !== 0 && guard < 40000) {
    guard++;
    let moved = false;
    for (const i of spin) {
      if (resid === 0) break;
      const sgn = resid > 0 ? 1 : -1;
      const dir = shorts[i] ? -1 : 1;
      const step = Math.max(opens[i]! * 0.0001, 1e-9);
      let nx = closes[i]! + dir * step * sgn;
      if (nx > hiB[i]!) nx = hiB[i]!;
      if (nx < loB[i]!) nx = loB[i]!;
      nx = r4(nx);
      if (nx === closes[i]) {
        let ne = opens[i]! - dir * step * sgn;
        if (ne > hiA[i]!) ne = hiA[i]!;
        if (ne < loA[i]!) ne = loA[i]!;
        ne = r4(ne);
        if (ne === opens[i]) continue;
        opens[i] = ne;
      } else {
        closes[i] = nx;
      }
      const nb = Math.round(((shorts[i] ? -1 : 1) * (closes[i]! / opens[i]! - 1)) * 10000);
      if (nb !== retBp[i]) { resid += retBp[i]! - nb; retBp[i] = nb; }
      moved = true;
    }
    if (!moved) {
      /* Only rows with room left inside the day own range take the leftover, so a
         forced close never leaves the range the day actually traded. */
      let progress = true;
      while (resid !== 0 && progress) {
        progress = false;
        for (const i of spin) {
          if (resid === 0) break;
          const s2 = resid > 0 ? 1 : -1;
          const fd = shorts[i] ? -1 : 1;
          const next = retBp[i]! + s2;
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
        retBp[i] = retBp[i]! + resid;
        const fd = shorts[i] ? -1 : 1;
        closes[i] = r4(opens[i]! * (1 + (fd * retBp[i]!) / 10000));
        resid = 0;
      }
      break;
    }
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
  const rows = generate(day, rateBp, await anchorsForDay(day));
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
  const rows = generate(day, rateBp, await anchorsForDay(day));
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
  const rows = generate(day, rateBp, await anchorsForDay(day));
  await c.query(
    `insert into trade_days (day, rate_bp, source) values ($1, $2, 'recorded')
     on conflict (day) do update set rate_bp = excluded.rate_bp, source = 'recorded'`,
    [day, rateBp],
  );
  await c.query(`delete from trade_results where day = $1`, [day]);
  await insertRows(c, day, rows);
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
