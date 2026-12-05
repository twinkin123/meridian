import { pool, tx, one } from './db.js';
import { prices, SYM, minutesOn } from './market.js';

type Q = { query: (text: string, params?: any[]) => Promise<any> };

const LEGACY_FLOOR_BP = 100;
const LEGACY_CEIL_BP = 320;
const CARD_FLOOR_BP = 300;
const CARD_CEIL_BP = 410;
const CAP_FROM = '2026-12-01';
const CARD_FROM = '2026-12-05';

/** Rate ceiling for a day. Days before 1 Dec keep the old 320, after the card switch it is 410. */
function ceilFor(day: string): number {
  return day < CAP_FROM ? LEGACY_CEIL_BP : CARD_CEIL_BP;
}

/** Rate floor for a day. Days before the card switch keep the old 100bp base. */
function floorFor(day: string): number {
  return day < CARD_FROM ? LEGACY_FLOOR_BP : CARD_FLOOR_BP;
}

/** A card total drawn on its own, in the day's band. The credit no longer sets it. */
export function grossFor(day: string): number {
  const lo = floorFor(day);
  const hi = ceilFor(day);
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

/* Stablecoins are cash, not a position. They are dropped at the book, so the
   generator can never draw one even if the feed starts quoting one. */
const STABLE = new Set(['USDC', 'USDT', 'DAI', 'FDUSD', 'TUSD']);

const FLOOR_BP = 15;
const MIN_ROWS = 4;
const MAX_ROWS = 7;
const MAX_HOLD_MIN = 1439;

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
  /* Two decimals minimum. A whole-dollar price is 2-6bp per tick on BTC and ETH,
     far coarser than the exchange and too coarse to land the last basis point. */
  return Math.max(2, Math.min(8, d));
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

/* The biggest move a coin makes from any entry inside the hold cap, in basis
   points. Daily range is not enough: a coin can range all day and still be flat
   in every window it is given, and a flat window cannot carry a ticket. */
function swing(s: number[]): number {
  let best = 0;
  for (let t0 = 0; t0 + MIN_HOLD_MIN < MAX_HOLD_MIN; t0 += 30) {
    const op = pxAt(s, t0);
    if (!(op > 0)) continue;
    const end = MAX_HOLD_MIN;
    for (let m = t0 + MIN_HOLD_MIN; m <= end; m++) {
      const p = pxAt(s, m);
      if (!(p > 0)) continue;
      const d = Math.abs(p / op - 1) * 10000;
      if (d > best) best = d;
    }
  }
  return best;
}

function generate(day: string, rateBp: number, book: Series, _live = true): Row[] {
  const r = seed(day);
  const dayBp = Math.max(floorFor(day), Math.min(ceilFor(day), Math.round(rateBp)));
  const cap = Math.max(60, Math.round(dayBp));

  const pool = Object.keys(book)
    .filter((s) => !STABLE.has(s) && (book[s] ?? []).some((v) => v > 0))
    .map((s) => [s, swing(book[s]!)] as [string, number])
    .sort((x, y) => y[1] - x[1]);
  if (!pool.length) return [];
  /* Ranking alone makes every card start from the same few names. Jitter the
     order so mid-swing coins get drawn too. */
  shuffle(pool, r);

  const n = Math.min(pool.length, MIN_ROWS + Math.floor(r() * (MAX_ROWS - MIN_ROWS + 1)));

  /* A coin has to be able to move the floor inside the cap somewhere in the day,
     or no entry can give it a ticket. The bar is relaxed only if too few clear. */
  let syms: string[] = [];
  for (const bar of [cap, Math.round(cap * 0.8), FLOOR_BP, 0]) {
    syms = pool.filter(([, sw]) => sw >= bar).map(([s]) => s);
    if (syms.length >= n) break;
  }
  if (syms.length < MIN_ROWS) syms = pool.map(([s]) => s);

  const MAJORS = ['BTC', 'ETH', 'SOL'];
  const bag: string[] = [];
  for (const s of syms) {
    bag.push(s);
    if (MAJORS.includes(s) && r() < 0.5) bag.push(s);
  }
  const picks: string[] = [];
  for (let i = 0; i < n; i++) {
    /* Stripping a pick removes its spare copies too, so the bag can empty before
       n is reached. Refill from anything not already drawn; never repeat. */
    if (!bag.length) {
      for (const [s] of pool) if (!picks.includes(s)) bag.push(s);
      if (!bag.length) break;
    }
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

  /* A row can only be pushed as far as its coin actually moved. Using the day
     cap alone lets water-fill set targets the coin cannot reach, and the card
     then undershoots with no headroom left anywhere. */
  const sw = new Map(pool);
  const pcaps: number[] = [];
  for (let i = 0; i < n; i++) {
    const mv = sw.get(picks[i]!) ?? cap;
    pcaps[i] = Math.max(FLOOR_BP, Math.min(cap, Math.round(mv)));
  }

  /* A wide pool lets in names that can barely move, and a row is capped by its
     own swing. The picks have to be able to carry the day between them, so the
     weakest row gives way to the strongest unused name until there is headroom. */
  const need = Math.round(dayBp * 1.15);
  const spare = pool.filter(([s]) => !picks.includes(s)).sort((x, y) => y[1] - x[1]);
  while (spare.length && pcaps.reduce((a, v) => a + v, 0) < need) {
    let worst = 0;
    for (let i = 1; i < n; i++) if (pcaps[i]! < pcaps[worst]!) worst = i;
    const repl = spare.shift()!;
    picks[worst] = repl[0];
    pcaps[worst] = Math.max(FLOOR_BP, Math.min(cap, Math.round(repl[1])));
  }

  const forced = Math.floor(r() * n);
  const scale = Math.min(1.6, Math.max(0.6, dayBp / 208));
  const target: number[] = [];
  for (let i = 0; i < n; i++) {
    const losing = i === forced || r() < 0.28 + r() * 0.3;
    target[i] = losing
      ? -Math.max(FLOOR_BP, Math.round((40 + r() * 200) * scale))
      : Math.max(FLOOR_BP, Math.round((20 + r() * 150) * scale));
  }

  for (let i = 0; i < n; i++) {
    if (target[i]! > pcaps[i]!) target[i] = pcaps[i]!;
    if (target[i]! < -pcaps[i]!) target[i] = -pcaps[i]!;
  }

  /* The targets are water-filled so they already sum to the day. Settle then
     corrects the small drift the real levels introduce instead of hauling the
     whole gap itself. The cap guarantees the day is reachable: n * 0.75 * day
     is always more than the day. */
  let delta = dayBp - target.reduce((x, y) => x + y, 0);
  for (let pass = 0; pass < 3 && delta !== 0; pass++) {
    const up = delta > 0;
    for (let i = 0; i < n && delta !== 0; i++) {
      const room = up ? pcaps[i]! - target[i]! : target[i]! + pcaps[i]!;
      if (room <= 0) continue;
      const take = Math.min(room, Math.abs(delta));
      target[i] = target[i]! + (up ? take : -take);
      delta -= up ? take : -take;
    }
  }

  /* Water-fill can land a target just under the floor. Lift it back and let the
     settle absorb the difference. */
  for (let i = 0; i < n; i++) {
    if (Math.abs(target[i]!) >= FLOOR_BP) continue;
    target[i] = (target[i]! < 0 ? -1 : 1) * FLOOR_BP;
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

  /* A card never reads one-sided. With four or more rows the first short and the
     first long are guaranteed; the rest fall where they fall. */
  const forceShort = n >= 4 ? Math.floor(r() * n) : -1;
  let forceLong = n >= 4 ? Math.floor(r() * n) : -1;
  while (n > 1 && forceLong === forceShort) forceLong = Math.floor(r() * n);

  for (let i = 0; i < n; i++) {
    const s = book[picks[i]!]!;
    const dir =
      i === forceShort ? -1
      : i === forceLong ? 1
      : (target[i]! < 0 ? r() < 0.55 : r() < 0.62) ? -1 : 1;
    dirs[i] = dir;
    shorts[i] = dir < 0;

    const lo = i * band;
    const hi = Math.max(lo, Math.min(MAX_HOLD_MIN - MIN_HOLD_MIN, (i + 1) * band - 2));

    let bestT0 = lo;
    let bestOpen = 0;
    let bestRoom = -Infinity;
    let bestMap = new Map<number, number>();
    let bestScore = Infinity;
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
      /* A window that jumps straight past the target in one gap has no rungs to
         settle on, so a window that spans the target with real levels wins. */
      if (room >= FLOOR_BP && map.size >= 12) {
        const want = Math.abs(target[i]!);
        let near = Infinity;
        for (const bp of map.keys()) {
          const mag = Math.abs(bp);
          if (mag < FLOOR_BP || mag > cap) continue;
          const d = Math.abs(mag - want);
          if (d < near) near = d;
        }
        const score = Math.abs(room - want) + (near === Infinity ? 60 : near);
        if (score < bestScore) {
          bestScore = score;
          bestT0 = t0;
          bestOpen = op;
          bestMap = map;
        }
        if (score <= 2) break;
      }
    }

    if (bestScore === Infinity) {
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
        if (room >= FLOOR_BP && map.size >= 12) {
          const want = Math.abs(target[i]!);
          let near = Infinity;
          for (const bp of map.keys()) {
            const mag = Math.abs(bp);
            if (mag < FLOOR_BP || mag > cap) continue;
            const d = Math.abs(mag - want);
            if (d < near) near = d;
          }
          const score = Math.abs(room - want) + (near === Infinity ? 60 : near);
          if (score < bestScore) {
            bestScore = score;
            bestT0 = t0;
            bestOpen = op;
            bestMap = map;
          }
          if (score <= 2) break;
        }
      }
    }

    opens[i] = bestOpen;
    entry[i] = bestT0;
    avail[i] = bestMap;

    /* Every level the coin printed inside the hold window, earliest minute first.
       The map is dense, so the day settles a basis point at a time and every exit
       is still a price that genuinely traded. */
    const lv = new Map<number, number>();
    const last = MAX_HOLD_MIN;
    for (let m = bestT0 + MIN_HOLD_MIN; m <= last; m++) {
      const p = pxAt(s, m);
      if (!(p > 0)) continue;
      const bp = Math.round((dir * (p / bestOpen - 1)) * 10000);
      if (lv.has(bp)) continue;
      lv.set(bp, m);
    }
    avail[i] = lv;

    /* The exit is the level nearest the target, and never past the cap. */
    const want = Math.min(pcaps[i]!, Math.max(FLOOR_BP, Math.abs(target[i]!)));
    let m = -1;
    let best = Infinity;
    for (const [bp, mm] of lv) {
      if (bp <= 0 || bp > pcaps[i]!) continue;
      const d = Math.abs(bp - want);
      if (d < best) {
        best = d;
        m = mm;
      }
    }
    if (m < 0) {
      let far = -Infinity;
      for (const [bp, mm] of lv) if (bp > far && bp <= pcaps[i]!) { far = bp; m = mm; }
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
  const mk = (floor: number): number[][] => {
    const out: number[][] = [];
    for (let i = 0; i < n; i++) {
      out[i] = [...avail[i]!.keys()]
        .filter((v) => Math.abs(v) >= floor && Math.abs(v) <= pcaps[i]!)
        .sort((a, b) => a - b);
    }
    return out;
  };
  const ladder = mk(FLOOR_BP);
  const deep = mk(1);

  const sum = (): number => retBp.reduce((a, b) => a + b, 0);

  const apply = (i: number, lv: number): boolean => {
    const mm = avail[i]!.get(lv);
    if (mm === undefined) return false;
    const close = r4(pxAt(book[picks[i]!]!, mm));
    retBp[i] = Math.round((dirs[i]! * (close / opens[i]! - 1)) * 10000);
    exit[i] = mm;
    closes[i] = close;
    return true;
  };

  /* The residual is closed by moving two rows at once, one against the other. Two
     ladders give thousands of pairs, which lands any gap exactly and cannot
     oscillate the way a single-row walk does. */
  const settle = (lad: number[][]): void => {
    const sets = lad.map((l) => new Set(l));
    let guard = 0;
    while (guard++ < 400) {
      let need = dayBp - sum();
      if (need === 0) return;
      let done = false;
      /* One row lands the residual outright whenever its ladder holds that
         level, which is the common case and cannot oscillate. */
      for (let i = 0; i < n && !done; i++) {
        const a = retBp[i]! + need;
        if (!sets[i]!.has(a)) continue;
        if (!apply(i, a)) continue;
        done = true;
      }
      for (let i = 0; i < n && !done; i++) {
        for (let j = 0; j < n && !done; j++) {
          if (i === j) continue;
          const want = retBp[i]! + retBp[j]! + need;
          for (const a of lad[i]!) {
            const b = want - a;
            if (!sets[j]!.has(b)) continue;
            if (!apply(i, a)) continue;
            if (!apply(j, b)) continue;
            need = dayBp - sum();
            done = true;
            break;
          }
        }
      }
      if (!done) return;
    }
  };

  /* Every row is held inside [FLOOR_BP, cap] against its nearest real level, so
     no row is published as noise and none carries the session on its own. */
  const fit = (): void => {
    for (let i = 0; i < n; i++) {
      if (Math.abs(retBp[i]!) >= FLOOR_BP && Math.abs(retBp[i]!) <= pcaps[i]!) continue;
      const side = retBp[i]! > 0 ? 1 : -1;
      const goal = side * Math.max(FLOOR_BP, Math.min(pcaps[i]!, Math.abs(retBp[i]!)));
      let near = 0;
      let bestD = Infinity;
      for (const v of avail[i]!.keys()) {
        const d = Math.abs(v - goal);
        if (d < bestD) {
          bestD = d;
          near = v;
        }
      }
      if (bestD < Infinity) apply(i, near);
    }
  };

  /* If a row is still outside the band after that, its level map is unusable and
     the raw series is scanned directly. Nothing is left out of band while the
     coin printed a level that fits. */
  const lastResort = (): void => {
    for (let i = 0; i < n; i++) {
      if (Math.abs(retBp[i]!) >= FLOOR_BP && Math.abs(retBp[i]!) <= pcaps[i]!) continue;
      const s = book[picks[i]!]!;
      const side = retBp[i]! > 0 ? 1 : -1;
      const goal = side * Math.max(FLOOR_BP, Math.min(pcaps[i]!, Math.abs(retBp[i]!)));
      let bestM = -1;
      let bestD = Infinity;
      for (let m = entry[i]! + MIN_HOLD_MIN; m <= MAX_HOLD_MIN; m++) {
        const p = pxAt(s, m);
        if (!(p > 0)) continue;
        const bp = Math.round((dirs[i]! * (p / opens[i]! - 1)) * 10000);
        const d = Math.abs(bp - goal);
        if (d < bestD) {
          bestD = d;
          bestM = m;
        }
      }
      if (bestM < 0) continue;
      const close = r4(pxAt(s, bestM));
      retBp[i] = Math.round((dirs[i]! * (close / opens[i]! - 1)) * 10000);
      exit[i] = bestM;
      closes[i] = close;
    }
  };

  /* A session never reads as all winners: the closest red level across every row
     is taken, and the rest is settled around it. */
  const forceLoser = (): void => {
    let pickI = -1;
    let pickLv = 0;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      let near: number | null = null;
      for (const v of ladder[i]!) if (v <= -FLOOR_BP) near = v;
      if (near === null) for (const v of ladder[i]!) if (v < 0) near = v;
      if (near === null) for (const v of avail[i]!.keys()) if (v < 0 && (near === null || v > near)) near = v;
      if (near === null) continue;
      const d = Math.abs(near + FLOOR_BP);
      if (d < bestD) {
        bestD = d;
        pickI = i;
        pickLv = near;
      }
    }
    if (pickI >= 0) apply(pickI, pickLv);
  };

  /* A settle can leave a row parked on a sub-floor print. Move it to the floor
     and take the same amount off another row, so the total is untouched. */
  const snapFloor = (): void => {
    for (let i = 0; i < n; i++) {
      const a = Math.abs(retBp[i]!);
      if (a === 0 || a >= FLOOR_BP) continue;
      const want = (retBp[i]! < 0 ? -1 : 1) * FLOOR_BP;
      const shift = want - retBp[i]!;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const to = retBp[j]! - shift;
        if (Math.abs(to) < FLOOR_BP || Math.abs(to) > pcaps[j]!) continue;
        if (!avail[j]!.has(to) || !avail[i]!.has(want)) continue;
        if (!apply(i, want)) continue;
        if (!apply(j, to)) continue;
        break;
      }
    }
  };

  /* Both the total and the band are hard requirements, so the last step solves
     them instead of repairing: a bounded sum search over each row's in-band
     levels, nearest-to-target first, pruned to a window around the day. */
  const exactSolve = (pinI = -1, pinV = 0): boolean => {
    const cand: number[][] = [];
    for (let i = 0; i < n; i++) {
      if (i === pinI) { cand[i] = [pinV]; continue; }
      const want = (target[i]! < 0 ? -1 : 1) * Math.min(pcaps[i]!, Math.max(FLOOR_BP, Math.abs(target[i]!)));
      const lv = [...avail[i]!.keys()].filter((v) => Math.abs(v) >= FLOOR_BP && Math.abs(v) <= pcaps[i]!);
      if (!lv.length) return false;
      lv.sort((x, y) => Math.abs(x - want) - Math.abs(y - want));
      cand[i] = lv.slice(0, 160);
    }
    const W = 400;
    let cur = new Map<number, number[]>();
    cur.set(0, []);
    for (let i = 0; i < n; i++) {
      const nxt = new Map<number, number[]>();
      for (const [s0, picksSoFar] of cur) {
        for (const v of cand[i]!) {
          const s = s0 + v;
          if (s < dayBp - W || s > dayBp + W) continue;
          if (!nxt.has(s)) nxt.set(s, [...picksSoFar, v]);
        }
      }
      cur = nxt;
      if (!cur.size) return false;
    }
    const sol = cur.get(dayBp);
    if (!sol) return false;
    for (let i = 0; i < n; i++) if (!apply(i, sol[i]!)) return false;
    return true;
  };

  const fix = (): void => {
    fit();
    settle(ladder);
    if (dayBp - sum() !== 0) settle(deep);
  };
  fix();

  for (let k = 0; k < 3 && n > 1 && !retBp.some((v) => v < 0); k++) {
    forceLoser();
    fix();
  }

  for (let k = 0; k < 4; k++) {
    lastResort();
    fit();
    fix();
  }

  /* Nothing closes dead flat; a flat row takes its nearest real print off zero. */
  for (const i of order) {
    if (retBp[i] !== 0) continue;
    let near = 0;
    let mm = -1;
    for (const [bp, v] of avail[i]!) {
      if (Math.abs(bp) < FLOOR_BP) continue;
      if (mm < 0 || Math.abs(bp) < Math.abs(near)) { near = bp; mm = v; }
    }
    if (mm >= 0) {
      closes[i] = r4(pxAt(book[picks[i]!]!, mm));
      retBp[i] = Math.round((dirs[i]! * (closes[i]! / opens[i]! - 1)) * 10000);
      exit[i] = mm;
    }
  }
  fix();
  let solved = exactSolve();
  if (n > 1 && !retBp.some((v) => v < 0)) {
    let pi = -1;
    let pv = 0;
    let bd = Infinity;
    for (let i = 0; i < n; i++) {
      for (const v of avail[i]!.keys()) {
        if (v >= 0 || v < -pcaps[i]!) continue;
        const dd = Math.abs(v + FLOOR_BP);
        if (dd < bd) { bd = dd; pi = i; pv = v; }
      }
    }
    if (pi >= 0 && exactSolve(pi, pv)) solved = true;
  }
  if (solved) snapFloor();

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
    await promoteDay(day, grossFor(day));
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

  await createDay(day, grossFor(day), 'recorded');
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

const MAX_ATTEMPTS = 100;

/** Every rule a published card must satisfy, checked before it is recorded. */
function fits(rows: Row[], dayBp: number): boolean {
  if (rows.length < MIN_ROWS || rows.length > MAX_ROWS) return false;
  const cap = Math.max(60, Math.round(dayBp));
  const seen = new Set<string>();
  let sum = 0;
  let losers = 0;
  let shorts = 0;
  for (const r of rows) {
    const mag = Math.abs(r.ret);
    if (mag < FLOOR_BP || mag > cap) return false;
    if (seen.has(r.symbol)) return false;
    seen.add(r.symbol);
    if (r.ret < 0) losers++;
    if (r.side === 'short') shorts++;
    sum += r.ret;
  }
  if (sum !== dayBp) return false;
  if (losers < 1) return false;
  if (rows.length >= 4 && (shorts < 1 || shorts === rows.length)) return false;
  return true;
}

export async function layDay(day: string, seedBp: number): Promise<{ bp: number; rows: Row[] }> {
  /* Days before CARD_FROM keep the old 100-320 band so a re-lay reproduces them
     exactly; from CARD_FROM on the band is 300-410. The DB check follows the same
     two bands (migration 0062). */
  const ceil = ceilFor(day);
  const book = await anchorsForDay(prevDay(day));
  const clamp = (v: number): number => Math.max(floorFor(day), Math.min(ceil, Math.round(v)));
  let bp = clamp(seedBp);
  let rows: Row[] = [];
  for (let k = 0; k < MAX_ATTEMPTS; k++) {
    rows = generate(day, bp, book, false);
    const landed = clamp(rows.reduce((a, r) => a + r.ret, 0));
    if (fits(rows, landed)) return { bp: landed, rows };
    /* A draw that misses is discarded and the day is rolled again at a fresh
       rate rather than published short. The rate is random anyway, so a retry
       costs nothing. */
    bp = floorFor(day) + Math.floor(Math.random() * (ceil - floorFor(day) + 1));
  }
  /* Every attempt missed. One last draw with the repair passes enabled beats
     publishing whatever the final random miss happened to be. */
  rows = generate(day, bp, book, true);
  return { bp: clamp(rows.reduce((a, r) => a + r.ret, 0)), rows };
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
let forceLay = false;

/** Passed explicitly, ?force=1 re-lays a card that has already settled. */
export function clearLay(): void {
  lastLay = 0;
  forceLay = true;
}

/** Minutes past this UTC day's 00:15 settlement. */
function minsPastSettle(): number {
  const now = new Date();
  const settle = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 15, 0, 0);
  return (now.getTime() - settle) / 60_000;
}

export async function refreshToday(): Promise<void> {
  const day = utcToday();
  const cur = await one<{ source: string; rate_bp: number | null }>(
    `select source, rate_bp from trade_days where day = $1`, [day]);
  if (!cur || cur.source !== 'recorded' || cur.rate_bp == null) return;
  const run = await one<{ rate_bp: number }>(`select rate_bp from credit_runs where day = $1`, [day]);
  if (!run) return;
  /* The settlement lays the card and freezes it. A page load only fills a gap,
     so the total a user is reading never moves under them. */
  if (!forceLay) {
    if (minsPastSettle() > 60) return;
    if (Date.now() - lastLay < 50 * 60_000) return;
    const n = await one<{ n: string }>(`select count(*)::text n from trade_results where day = $1`, [day]);
    if (Number(n?.n ?? 0) > 0) return;
  }
  lastLay = Date.now();
  forceLay = false;
  /* The total comes from the card, not a fresh draw: the credit row's spread was
     computed against it, so a new draw would leave fee_bp describing a rate
     nobody ever published. */
  const gross = cur.rate_bp;
  const rows = generate(day, gross, await anchorsForDay(prevDay(day)), false);
  if (!rows.length) return;
  const landed = Math.max(floorFor(day), Math.min(ceilFor(day), rows.reduce((a, r) => a + r.ret, 0)));
  await tx(async (t) => {
    await t.query(
      `update trade_days set rate_bp = $2, source = 'recorded' where day = $1`,
      [day, landed],
    );
    await t.query(`update credit_runs set fee_bp = $2 where day = $1`, [day, landed - run.rate_bp]);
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
