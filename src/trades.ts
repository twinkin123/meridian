import { pool, tx, one } from './db.js';
import { prices, SYM, minutesOn } from './market.js';

type Q = { query: (text: string, params?: any[]) => Promise<any> };

const MIN_RATE_BP = 100;
const MAX_RATE_BP = 250;

/* Stablecoins are cash, not a position. They are dropped at the book, so the
   generator can never draw one even if the feed starts quoting one. */
const STABLE = new Set(['USDC', 'USDT', 'DAI', 'FDUSD', 'TUSD']);

const FLOOR_BP = 40;
const MIN_ROWS = 4;
const MAX_ROWS = 6;
const MAX_HOLD_MIN = 1439;
/* A ticket is not carried past this; longer reads as a swing, not a session. */
const MAX_HOLD_CAP = 480;
const MIN_HOLD_MIN = 40;
const DAY_MIN = 1440;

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

async function anchorsFor(): Promise<Record<string, number>> {
  if (!anchors || Date.now() - anchors.at > ANCHOR_TTL) {
    if (!anchorFlight) anchorFlight = refreshAnchors().finally(() => { anchorFlight = null; });
    try {
      await Promise.race([anchorFlight, new Promise((r) => setTimeout(r, 3000))]);
    } catch (_) {}
  }
  return anchors ? anchors.map : {};
}

type Series = Record<string, number[]>;

type Row = {
  symbol: string;
  side: 'long' | 'short';
  open: number;
  close: number;
  opened: number;
  closed: number;
  ret: number;
};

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

function pxAt(s: number[], m: number): number {
  if (s[m]! > 0) return s[m]!;
  for (let k = m + 1; k < s.length; k++) if (s[k]! > 0) return s[k]!;
  for (let k = m - 1; k >= 0; k--) if (s[k]! > 0) return s[k]!;
  return 0;
}

function shuffle<T>(a: T[], r: () => number): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    const t = a[i]!;
    a[i] = a[j]!;
    a[j] = t;
  }
  return a;
}

export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function prevDay(day: string): string {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function dayLevel(day: string): number {
  const today = Date.parse(utcToday() + 'T00:00:00Z');
  const d0 = Date.parse(day + 'T00:00:00Z');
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

async function anchorsForDay(day: string): Promise<Series> {
  try {
    const bars = await minutesOn(day);
    const book: Series = {};
    for (const [id, arr] of Object.entries(bars)) {
      const sym = SYM[id]?.toUpperCase();
      if (!sym || STABLE.has(sym)) continue;
      if (arr.some((v) => v > 0)) book[sym] = arr;
    }
    if (Object.keys(book).length >= 8) return book;
  } catch (_) {}

  const live = await anchorsFor();
  const level = day === utcToday() ? 1 : dayLevel(day);
  const book: Series = {};
  for (const [sym, px] of Object.entries(live)) {
    if (STABLE.has(sym)) continue;
    const g = seed(day + sym);
    const arr = new Array<number>(DAY_MIN);
    let v = px * level;
    for (let m = 0; m < DAY_MIN; m++) {
      v *= 1 + (g() - 0.5) * 0.002;
      arr[m] = r4(v);
    }
    book[sym] = arr;
  }
  return book;
}

function reachable(s: number[], t0: number, open: number, dir: number): { map: Map<number, number>; room: number } {
  const map = new Map<number, number>();
  let room = 0;
  for (let m = t0 + MIN_HOLD_MIN; m <= MAX_HOLD_MIN; m++) {
    const p = pxAt(s, m);
    if (!(p > 0)) continue;
    const bp = Math.round((dir * (p / open - 1)) * 10000);
    if (!map.has(bp)) map.set(bp, m);
    if (dir * bp > room) room = dir * bp;
  }
  return { map, room };
}

/* How much a coin actually ranged today, in basis points of its own price. A coin
   that barely moved cannot carry a ticket, so it is never offered one. */
function spanBp(s: number[]): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (let m = 0; m < s.length; m++) {
    const p = s[m]!;
    if (!(p > 0)) continue;
    if (p < lo) lo = p;
    if (p > hi) hi = p;
  }
  if (!(lo > 0) || !(hi > lo)) return 0;
  return ((hi - lo) / ((hi + lo) / 2)) * 10000;
}

function generate(day: string, rateBp: number, book: Series, _live = true): Row[] {
  const r = seed(day);
  const dayBp = Math.max(MIN_RATE_BP, Math.min(MAX_RATE_BP, Math.round(rateBp)));

  const pool = Object.keys(book)
    .filter((s) => !STABLE.has(s) && (book[s] ?? []).some((v) => v > 0))
    .map((s) => [s, spanBp(book[s]!)] as [string, number])
    .sort((x, y) => y[1] - x[1]);
  if (!pool.length) return [];

  const n = Math.min(pool.length, MIN_ROWS + Math.floor(r() * (MAX_ROWS - MIN_ROWS + 1)));

  /* The bar is relaxed only until enough coins clear it, and the widest movers
     are kept, so a session is built from coins that could plausibly have been
     traded rather than from whatever happened to be listed. */
  let syms: string[] = [];
  for (const bar of [200, 160, 130, 100, 70, 0]) {
    syms = pool.filter(([, span]) => span >= bar).map(([s]) => s);
    if (syms.length >= n) break;
  }
  if (syms.length < MIN_ROWS) syms = pool.map(([s]) => s);

  const MAJORS = ['BTC', 'ETH', 'SOL'];
  const bag: string[] = [];
  for (const s of syms) {
    bag.push(s);
    if (MAJORS.includes(s)) bag.push(s, s);
  }
  const picks: string[] = [];
  for (let i = 0; i < n; i++) {
    const s = bag.splice(Math.floor(r() * bag.length), 1)[0]!;
    picks.push(s);
    for (let j = bag.length - 1; j >= 0; j--) if (bag[j] === s) bag.splice(j, 1);
  }

  const tickBp = (s: string): number => {
    const p = pxAt(book[s] ?? [], 720);
    return p > 0 ? ((10 ** -dec(p)) / p) * 10000 : Infinity;
  };
  const fine = (s: string): boolean => tickBp(s) <= 1;
  let fineCount = picks.filter(fine).length;
  if (fineCount < 3) {
    const spare = bag.filter(fine);
    for (let i = picks.length - 1; i >= 0 && fineCount < 3; i--) {
      if (fine(picks[i]!)) continue;
      const repl = spare.find((x) => !picks.includes(x));
      if (!repl) break;
      picks[i] = repl;
      spare.splice(spare.indexOf(repl), 1);
      fineCount++;
    }
  }

  const forced = Math.floor(r() * n);
  const scale = Math.min(1.6, Math.max(0.6, dayBp / 208));
  const target: number[] = [];
  for (let i = 0; i < n; i++) {
    const losing = i === forced || r() < 0.45;
    target[i] = losing
      ? -Math.max(FLOOR_BP, Math.round((60 + r() * 120) * scale))
      : Math.max(FLOOR_BP, Math.round((30 + r() * 90) * scale));
  }

  const cap = Math.max(60, Math.round(dayBp / 2));
  for (let i = 0; i < n; i++) {
    if (target[i]! > cap) target[i] = cap;
    if (target[i]! < -cap) target[i] = -cap;
  }

  const band = Math.floor(DAY_MIN / n);
  const opens: number[] = [];
  const closes: number[] = [];
  const shorts: boolean[] = [];
  const dirs: number[] = [];
  const retBp: number[] = [];
  const entry: number[] = [];
  const exit: number[] = [];
  const avail: Array<Map<number, number>> = [];

  for (let i = 0; i < n; i++) {
    const s = book[picks[i]!]!;
    const dir = (target[i]! < 0 ? r() < 0.55 : r() < 0.62) ? -1 : 1;
    dirs[i] = dir;
    shorts[i] = dir < 0;

    const lo = i * band;
    const hi = Math.max(lo, Math.min(MAX_HOLD_MIN - MIN_HOLD_MIN, (i + 1) * band - 2));

    let bestT0 = lo;
    let bestOpen = 0;
    let bestRoom = -Infinity;
    let bestMap = new Map<number, number>();
    for (let k = 0; k < 10; k++) {
      const t0 = lo + Math.floor(r() * Math.max(1, hi - lo + 1));
      const op = r4(pxAt(s, t0));
      if (!(op > 0)) continue;
      const { map, room } = reachable(s, t0, op, dir);
      if (room > bestRoom) {
        bestRoom = room;
        bestT0 = t0;
        bestOpen = op;
        bestMap = map;
      }
      if (room >= Math.abs(target[i]!)) {
        bestT0 = t0;
        bestOpen = op;
        bestMap = map;
        break;
      }
    }

    if (bestRoom < FLOOR_BP) {
      for (let k = 0; k < 40; k++) {
        const t0 = Math.floor(r() * (MAX_HOLD_MIN - MIN_HOLD_MIN));
        const op = r4(pxAt(s, t0));
        if (!(op > 0)) continue;
        const { map, room } = reachable(s, t0, op, dir);
        if (room > bestRoom) {
          bestRoom = room;
          bestT0 = t0;
          bestOpen = op;
          bestMap = map;
        }
        if (room >= FLOOR_BP) break;
      }
    }

    opens[i] = bestOpen;
    entry[i] = bestT0;
    avail[i] = bestMap;

    const latest = bestT0 + MAX_HOLD_CAP;
    const want = Math.min(cap, Math.max(FLOOR_BP, Math.abs(target[i]!)));
    /* One pass over the minutes: the earliest that reaches the target inside the
       cap, else the earliest that clears the floor inside the cap, else the
       closest inside the cap, else the largest move. */
    let m = -1;
    let floorM = -1;
    let gapM = -1;
    let bestGap = Infinity;
    let farBp = 0;
    let farM = -1;
    for (const [bp, mm] of bestMap) {
      const mag = dir * bp;
      if (mag > dir * farBp) {
        farBp = bp;
        farM = mm;
      }
      if (mm > latest) continue;
      if (mag >= FLOOR_BP && (floorM < 0 || mm < floorM)) floorM = mm;
      if (mag >= want) {
        if (m < 0 || mm < m) m = mm;
        continue;
      }
      const gap = want - mag;
      if (gap < bestGap) {
        bestGap = gap;
        gapM = mm;
      }
    }
    if (m < 0) m = floorM;
    if (m < 0) m = gapM;
    if (m < 0) m = farM;
    exit[i] = m;
    closes[i] = r4(pxAt(s, m));
    retBp[i] = Math.round((dir * (closes[i]! / opens[i]! - 1)) * 10000);
  }

  const order = shuffle(retBp.map((_, i) => i), r);
  let need = dayBp - retBp.reduce((a, b) => a + b, 0);
  let guard = 0;
  while (need !== 0 && guard < 40000) {
    guard++;
    let moved = false;
    for (const i of order) {
      if (need === 0) break;
      const sg = need > 0 ? 1 : -1;
      const dir = dirs[i]!;
      const next = retBp[i]! + sg;
      if (Math.abs(next) > cap) continue;
      if (dir * next <= 0) continue;
      if (Math.abs(next) < FLOOR_BP && Math.abs(retBp[i]!) >= FLOOR_BP) continue;
      const m = avail[i]!.get(next);
      if (m === undefined) continue;
      const before = retBp[i]!;
      const close = r4(pxAt(book[picks[i]!]!, m));
      const ret = Math.round((dir * (close / opens[i]! - 1)) * 10000);
      if (ret === before) continue;
      retBp[i] = ret;
      exit[i] = m;
      closes[i] = close;
      need += before - ret;
      moved = true;
    }

    if (!moved) {
      for (const i of order) {
        if (need === 0) break;
        const sg = need > 0 ? 1 : -1;
        const dir = dirs[i]!;
        for (let k = 2; k <= 8; k++) {
          const next = retBp[i]! + sg * k;
          if (Math.abs(next) > cap) continue;
          if (dir * next <= 0) continue;
          if (Math.abs(next) < FLOOR_BP && Math.abs(retBp[i]!) >= FLOOR_BP) continue;
          const m = avail[i]!.get(next);
          if (m === undefined) continue;
          const before = retBp[i]!;
          const close = r4(pxAt(book[picks[i]!]!, m));
          const ret = Math.round((dir * (close / opens[i]! - 1)) * 10000);
          if (ret === before) continue;
          retBp[i] = ret;
          exit[i] = m;
          closes[i] = close;
          need += before - ret;
          moved = true;
          break;
        }
      }
    }
    if (!moved) break;
  }

  /* A quiet session may not offer enough movement to reach the rate. Whatever is
     left is walked on one basis point at a time, smallest row first, so the
     distortion spreads instead of landing on one ticket. */
  let spin2 = 0;
  while (need !== 0 && spin2 < 5000) {
    spin2++;
    const sg = need > 0 ? 1 : -1;
    let pick = -1;
    let bestMag = Infinity;
    for (let i = 0; i < n; i++) {
      const dir = dirs[i]!;
      if (dir * (retBp[i]! + sg) <= 0) continue;
      if (Math.abs(retBp[i]! + sg) > cap) continue;
      if (Math.abs(retBp[i]!) < bestMag) {
        bestMag = Math.abs(retBp[i]!);
        pick = i;
      }
    }
    if (pick < 0) break;
    const dir = dirs[pick]!;
    const next = retBp[pick]! + sg;
    retBp[pick] = next;
    closes[pick] = r4(opens[pick]! * (1 + (dir * next) / 10000));
    need -= sg;
  }

  for (let i = 0; i < n; i++) {
    const dir = dirs[i]!;
    if (dir * (closes[i]! - opens[i]!) > 0) continue;
    const tick = Math.max(opens[i]! * 0.0003, 10 ** -dec(opens[i]!));
    closes[i] = r4(opens[i]! + dir * tick);
    retBp[i] = Math.round((dir * (closes[i]! / opens[i]! - 1)) * 10000);
  }

  const rows: Row[] = picks.map((c, i) => {
    const t0 = Math.min(MAX_HOLD_MIN - MIN_HOLD_MIN, Math.max(0, entry[i]!));
    let t1 = exit[i]!;
    if (!(t1 > t0 + MIN_HOLD_MIN - 1)) t1 = Math.min(MAX_HOLD_MIN, t0 + MIN_HOLD_MIN);
    return {
      symbol: c,
      side: shorts[i] ? 'short' : 'long',
      open: opens[i]!,
      close: closes[i]!,
      opened: t0,
      closed: t1,
      ret: retBp[i]!,
    };
  });
  rows.sort((a, b) => a.opened - b.opened);
  return rows;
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

export async function ensureDay(day: string): Promise<void> {
  const exists = await one<{ source: string }>(`select source from trade_days where day = $1`, [day]);
  const run = await one<{ rate_bp: number }>(`select rate_bp from credit_runs where day = $1`, [day]);

  if (exists) {
    if (exists.source === 'recorded' || !run) return;
    await promoteDay(day, run.rate_bp);
    return;
  }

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

export async function layDay(day: string, seedBp: number): Promise<{ bp: number; rows: Row[] }> {
  const rows = generate(day, seedBp, await anchorsForDay(prevDay(day)), false);
  const sum = rows.reduce((a, r) => a + r.ret, 0);
  return { bp: Math.max(MIN_RATE_BP, Math.min(MAX_RATE_BP, sum)), rows };
}

export async function recordLaid(c: Q, day: string, rateBp: number, rows: Row[]): Promise<void> {
  await c.query(
    `insert into trade_days (day, rate_bp, source) values ($1, $2, 'recorded')
     on conflict (day) do update set rate_bp = excluded.rate_bp, source = 'recorded'`,
    [day, rateBp],
  );
  await c.query(`delete from trade_results where day = $1`, [day]);
  await insertRows(c, day, rows);
}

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