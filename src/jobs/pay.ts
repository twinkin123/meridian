import { pool } from '../db.js';
import { payoutWithdrawal } from '../withdrawals.js';
import { runPool } from '../util/pool.js';

/** Rows younger than this are probably already being paid by the request handler. */
const SETTLE_SECONDS = 30;

/** How many payouts may be mid-send at once. */
export const PAYOUT_CONCURRENCY = Number(process.env.PAYOUT_CONCURRENCY ?? 8);

export type PayResult = { found: number; ok: number; failed: number };

/**
 * Pays withdrawals left in 'approved'. Covers a restart, a Privy blip, or the
 * fire-and-forget call in the withdraw route dying with the response.
 *
 * Rows are claimed individually (canClaim + for update inside payoutWithdrawal),
 * so running them side by side cannot double-send a row. One slow Privy action
 * no longer holds up the batch behind it.
 */
export async function payApproved(limit = PAYOUT_CONCURRENCY * 5): Promise<PayResult> {
  const { rows } = await pool.query<{ id: string }>(
    `select id from withdrawals
      where status = 'approved' and created_at < now() - make_interval(secs => $2)
      order by created_at limit $1`,
    [limit, SETTLE_SECONDS],
  );

  let ok = 0;
  let failed = 0;

  await runPool(rows, PAYOUT_CONCURRENCY, async (r) => {
    const out = await payoutWithdrawal(r.id).catch((e) => ({
      ok: false,
      error: e instanceof Error ? e.message : 'pay_failed',
    }));
    if (out.ok) ok += 1;
    else failed += 1;
  });

  return { found: rows.length, ok, failed };
}
