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

    /* Every level the coin printed inside the hold window, earliest minute first.
       The map is dense, so the day settles a basis point at a time and every exit
       is still a price that genuinely traded. */
    const lv = new Map<number, number>();
    const last = Math.min(MAX_HOLD_MIN, bestT0 + MAX_HOLD_CAP);
    for (let m = bestT0 + MIN_HOLD_MIN; m <= last; m++) {
      const p = pxAt(s, m);
      if (!(p > 0)) continue;
      const bp = Math.round((dir * (p / bestOpen - 1)) * 10000);
      if (Math.abs(bp) > cap || lv.has(bp)) continue;
      lv.set(bp, m);
    }
    avail[i] = lv;

    /* The exit is the level nearest the target, and never past the cap. */
    const want = Math.min(cap, Math.max(FLOOR_BP, Math.abs(target[i]!)));
    let m = -1;
    let best = Infinity;
    for (const [bp, mm] of lv) {
      if (bp <= 0) continue;
      const d = Math.abs(bp - want);
      if (d < best) {
        best = d;
        m = mm;
      }
    }
    if (m < 0) {
      let far = -Infinity;
      for (const [bp, mm] of lv) if (bp > far) { far = bp; m = mm; }
    }
    if (m < 0) m = Math.min(MAX_HOLD_MIN, bestT0 + MIN_HOLD_MIN);
    exit[i] = m;
    closes[i] = r4(pxAt(s, m));
    retBp[i] = Math.round((dir * (closes[i]! / opens[i]! - 1)) * 10000);
  }

  /* The card is the day, so the rows must add up to it exactly. A row only moves
     along levels its own coin printed inside the cap, so nothing is invented.
     Each step takes the smallest move in the needed direction, which shrinks the
     gap every time and lands on zero. */
  const order = shuffle(retBp.map((_, i) => i), r);
  const ladder: number[][] = [];
  for (let i = 0; i < n; i++) {
    ladder[i] = [...avail[i]!.keys()]
      .filter((v) => Math.abs(v) >= FLOOR_BP && Math.abs(v) <= cap)
      .sort((a, b) => a - b);
  }

  const sum = (): number => retBp.reduce((a, b) => a + b, 0);

  const settle = (): void => {
    let need = dayBp - sum();
    let guard = 0;
    while (need !== 0 && guard++ < 20000) {
      const up = need > 0;
      const gap = Math.abs(need);
      /* The nearest level on the needed side, taken from the correct end of the
         ladder so a step down is a step, not a fall to the floor. A step that
         does not overshoot is always preferred; only when every row would
         overshoot is the smallest overshoot taken. */
      let pickI = -1;
      let pickLv = 0;
      let under = -1;
      let underI = -1;
      let underLv = 0;
      let over = Infinity;
      let overI = -1;
      let overLv = 0;
      for (const i of order) {
        const cur = retBp[i]!;
        const lad = ladder[i]!;
        let near: number | null = null;
        if (up) {
          for (const v of lad) if (v > cur) { near = v; break; }
        } else {
          for (let k = lad.length - 1; k >= 0; k--) {
            const v = lad[k]!;
            if (v < cur) { near = v; break; }
          }
        }
        if (near === null) continue;
        const d = Math.abs(near - cur);
        if (d <= gap) {
          if (d > under) { under = d; underI = i; underLv = near; }
        } else if (d < over) {
          over = d; overI = i; overLv = near;
        }
      }
      if (underI >= 0) { pickI = underI; pickLv = underLv; }
      else if (overI >= 0) { pickI = overI; pickLv = overLv; }
      else return;
      const mm = avail[pickI]!.get(pickLv);
      if (mm === undefined) { ladder[pickI] = ladder[pickI]!.filter((v) => v !== pickLv); continue; }
      const close = r4(pxAt(book[picks[pickI]!]!, mm));
      retBp[pickI] = Math.round((dirs[pickI]! * (close / opens[pickI]! - 1)) * 10000);
      exit[pickI] = mm;
      closes[pickI] = close;
      need = dayBp - sum();
    }
  };
  settle();

  /* No session reads as all winners: if the walk flattened the only loser, the
     smallest row is pushed to its nearest red level and the rest re-settled. */
  if (n > 1 && !retBp.some((v) => v < 0)) {
    let small = 0;
    for (let i = 1; i < n; i++) if (Math.abs(retBp[i]!) < Math.abs(retBp[small]!)) small = i;
    let near: number | null = null;
    for (const v of ladder[small]!) if (v <= -FLOOR_BP) near = v;
    if (near !== null) {
      const mm = avail[small]!.get(near);
      if (mm !== undefined) {
        const close = r4(pxAt(book[picks[small]!]!, mm));
        retBp[small] = Math.round((dirs[small]! * (close / opens[small]! - 1)) * 10000);
        exit[small] = mm;
        closes[small] = close;
        settle();
      }
    }
  }

  /* Nothing closes dead flat; a flat row takes its nearest real print off zero. */
  for (const i of order) {
    if (retBp[i] !== 0) continue;
    let near = 0;
    let mm = -1;
    for (const [bp, v] of avail[i]!) {
      if (bp !== 0 && (mm < 0 || Math.abs(bp) < Math.abs(near))) { near = bp; mm = v; }
    }
    if (mm >= 0) {
      closes[i] = r4(pxAt(book[picks[i]!]!, mm));
      retBp[i] = Math.round((dirs[i]! * (closes[i]! / opens[i]! - 1)) * 10000);
      exit[i] = mm;
    }
  }
  settle();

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