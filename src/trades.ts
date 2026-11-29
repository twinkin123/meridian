import { pool, tx, one } from './db.js';
import { prices, SYM } from './market.js';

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
   Moves are sized 0.15-0.7% and then scaled to hit the day rate, which keeps a
   single position inside a plausible band instead of swallowing the whole day. */
function generate(day: string, rateBp: number, live: Record<string, number>): Row[] {
  const r = seed(day);
  const rate = rateBp / 100;
  const n = 4 + Math.floor(r() * 3);
  const level = dayLevel(day);

  const priced = COINS.filter((c) => live[c[0]] != null);
  const bag = (priced.length >= 8 ? priced : COINS).slice();
  const picks: Array<[string, number]> = [];
  for (let i = 0; i < n; i++) {
    const p = bag.splice(Math.floor(r() * bag.length), 1)[0]!;
    picks.push([p[0], (live[p[0]] ?? p[1]) * level]);
  }

  const mags: number[] = [];
  const signs: number[] = [];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const losing = r() < 0.42;
    const m = losing ? 0.15 + r() * 1.05 : 0.15 + r() * 0.55;
    mags[i] = m;
    signs[i] = losing ? -1 : 1;
    sum += m;
  }

  let k = rate / sum;
  if (k > 1.9) k = 1.9;
  if (k < 0.25) k = 0.25;

  /* Whole basis points, so the rows sum to rateBp exactly. Residue is spread
     one bp at a time, largest move first, instead of landing on a single row. */
  const bps: number[] = [];
  for (let i = 0; i < n; i++) bps[i] = Math.round(mags[i]! * k * signs[i]! * 100);
  let delta = rateBp - bps.reduce((a, b) => a + b, 0);
  const order = bps.map((_, i) => i).sort((a, b) => Math.abs(bps[b]!) - Math.abs(bps[a]!));
  let oi = 0;
  while (delta !== 0) {
    const i = order[oi % order.length]!;
    bps[i] = bps[i]! + (delta > 0 ? 1 : -1);
    delta += delta > 0 ? -1 : 1;
    oi++;
  }
  const actuals: number[] = bps.map((b) => b / 100);

  const opens: number[] = [];
  const closes: number[] = [];
  const shorts: boolean[] = [];
  const times: Array<{ t0: number; t1: number }> = [];
  for (let i = 0; i < n; i++) {
    opens[i] = r4(picks[i]![1] * (0.997 + r() * 0.006));
    shorts[i] = signs[i]! < 0 || r() < 0.22;
    closes[i] = r4(shorts[i] ? opens[i]! * (1 - actuals[i]! / 100) : opens[i]! * (1 + actuals[i]! / 100));
    const t0 = Math.floor(r() * 1300);
    times[i] = { t0, t1: Math.min(1439, t0 + 10 + Math.floor(r() * 70)) };
  }

  const rows: Row[] = picks.map((c, i) => ({
    symbol: c[0],
    side: shorts[i] ? 'short' : 'long',
    open: opens[i]!,
    close: closes[i]!,
    opened: times[i]!.t0,
    closed: times[i]!.t1,
    ret: actuals[i]!,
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
      [day, i, r.symbol, r.side, r.open, r.close, r.opened, r.closed, Math.round(r.ret * 100)],
    );
  }
}

async function createDay(day: string, rateBp: number, source: 'recorded' | 'estimated'): Promise<void> {
  const rows = generate(day, rateBp, await anchorsFor());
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
  const rows = generate(day, rateBp, await anchorsFor());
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
  const rows = generate(day, rateBp, await anchorsFor());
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
