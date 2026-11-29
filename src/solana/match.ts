export const USDC_MINT = process.env.USDC_MINT ?? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const LAMPORTS = 1_000_000_000n;
/** SOL deltas at or below this are float and fee noise, not a deposit.
    Expressed in dollars and converted at the call-time price so the cutoff
    does not tighten as SOL appreciates. The floor stays well above the
    ~5,000 lamport network fee. */
const NOISE = BigInt(process.env.SOL_DEPOSIT_NOISE_LAMPORTS ?? '4000000');
const NOISE_USD_MICRO = 300_000n;
const NOISE_FLOOR = 100_000n;

function noiseLamports(priceMicro?: bigint): bigint {
  if (!priceMicro || priceMicro <= 0n) return NOISE;
  const v = (NOISE_USD_MICRO * LAMPORTS) / priceMicro;
  return v < NOISE_FLOOR ? NOISE_FLOOR : v;
}

export type Match = { asset: 'USDC' | 'SOL'; qty: bigint };

export function matchDeposit(tx: any, depositAddr: string, priceMicro?: bigint): Match | null {
  const meta = tx?.meta;
  if (!meta || meta.err) return null;

  /* Sum every token account the owner holds for the mint. A transfer can land in
     any of them, and the balance lists are ordered by account rather than by
     which one moved, so pairing them by index mis-credits a multi-account owner. */
  const usdcDelta = ownerTokenDelta(meta, depositAddr, USDC_MINT);
  if (usdcDelta > 0n) return { asset: 'USDC', qty: usdcDelta };

  const keys: string[] = (tx.transaction?.message?.accountKeys ?? []).map((k: any) =>
    typeof k === 'string' ? k : k.pubkey,
  );
  const idx = keys.indexOf(depositAddr);
  if (idx >= 0) {
    const delta = BigInt(meta.postBalances[idx]) - BigInt(meta.preBalances[idx]);
    if (delta > noiseLamports(priceMicro)) return { asset: 'SOL', qty: delta };
  }

  return null;
}

// priceMicro is dollars scaled by 1e6, so lamports * priceMicro / 1e9 is micro-dollars
export function usdMicro(asset: 'USDC' | 'SOL', qty: bigint, priceMicro: bigint): bigint {
  return asset === 'USDC' ? qty : (qty * priceMicro) / LAMPORTS;
}

/** Net change in every token account `owner` holds for `mint`. An SPL transfer
    moves the token account, so the owner itself never appears in the keys. */
export function ownerTokenDelta(meta: any, owner: string, mint: string): bigint {
  const sum = (list: any[]): bigint =>
    list
      .filter((b) => b.owner === owner && b.mint === mint)
      .reduce((acc, b) => acc + BigInt(b.uiTokenAmount?.amount ?? '0'), 0n);
  return sum(meta?.postTokenBalances ?? []) - sum(meta?.preTokenBalances ?? []);
}
