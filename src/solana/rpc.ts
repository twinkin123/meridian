import { env } from '../env.js';

// One shared serialized queue: poll, recon and sweeps all go through it, so they
// cannot burst past the provider rate limit at the same instant.
/** Spacing between request starts, and the ceiling on requests in flight. A single
    serialized chain capped the whole system at ~4.5 calls/sec, so polling and
    sweeping could never both make progress. */
const MIN_GAP_MS = Number(process.env.RPC_MIN_GAP_MS ?? 40);
const MAX_INFLIGHT = Number(process.env.RPC_MAX_INFLIGHT ?? 8);
/** Hard ceiling on one request, so a dead socket cannot pin the shared queue. */
const REQUEST_TIMEOUT_MS = 15_000;
let lastCall = 0;
let inflight = 0;
const waiting: Array<() => void> = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function slot(): Promise<void> {
  if (inflight < MAX_INFLIGHT) inflight++;
  else await new Promise<void>((resolve) => waiting.push(() => { inflight++; resolve(); }));
  const wait = lastCall + MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
}

function unslot(): void {
  inflight--;
  const next = waiting.shift();
  if (next) next();
}

function throttled<T>(fn: () => Promise<T>): Promise<T> {
  return (async () => {
    await slot();
    try {
      return await fn();
    } finally {
      unslot();
    }
  })();
}

async function call(method: string, params: unknown[]): Promise<any> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await throttled(() =>
      fetch(env.rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );

    const text = await r.text();

    // Helius answers 429 with a plain-text body, which is not JSON.
    if (r.status === 429 || text.trimStart().startsWith('Too Many Requests')) {
      lastErr = new Error(`rpc ${method}: 429`);
      await sleep(500 * 2 ** attempt);
      continue;
    }
    if (!r.ok) {
      lastErr = new Error(`rpc ${method}: ${r.status} ${text.slice(0, 120)}`);
      await sleep(300 * 2 ** attempt);
      continue;
    }
    try {
      const j: any = JSON.parse(text);
      if (j?.error) {
        lastErr = new Error(`rpc ${method}: ${j.error?.message ?? 'error'}`);
        await sleep(300 * 2 ** attempt);
        continue;
      }
      return j?.result ?? null;
    } catch {
      lastErr = new Error(`rpc ${method}: unparseable body`);
      await sleep(300 * 2 ** attempt);
    }
  }
  throw lastErr ?? new Error(`rpc ${method}: failed`);
}

export async function getTx(sig: string): Promise<any | null> {
  return call('getTransaction', [
    sig,
    { commitment: 'confirmed', maxSupportedTransactionVersion: 0, encoding: 'jsonParsed' },
  ]);
}

export async function getSigs(
  address: string,
  limit = 20,
  until?: string | null,
): Promise<string[]> {
  const r = await call('getSignaturesForAddress', [
    address,
    { limit, ...(until ? { until } : {}) },
  ]);
  return (r ?? []).map((x: any) => x.signature).filter(Boolean);
}
export async function getSolLamports(address: string): Promise<bigint> {
  const r = await call('getBalance', [address, { commitment: 'confirmed' }]);
  return BigInt(r?.value ?? 0);
}

export async function getSplAmount(address: string, mint: string): Promise<bigint> {
  if (!mint) return 0n;
  const r = await call('getTokenAccountsByOwner', [
    address,
    { mint },
    { commitment: 'confirmed', encoding: 'jsonParsed' },
  ]);
  let total = 0n;
  for (const a of r?.value ?? []) {
    const amt = a?.account?.data?.parsed?.info?.tokenAmount?.amount;
    if (amt) total += BigInt(amt);
  }
  return total;
}