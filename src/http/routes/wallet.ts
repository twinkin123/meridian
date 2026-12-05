import { Router } from 'express';
import { requireUser } from '../mw/session.js';
import { one, pool, tx } from '../../db.js';
import { freezeLevel } from '../../recon.js';
import { requestClaim, cancelClaim } from '../../locks.js';
import { stake, MIN_STAKE } from '../../stakes.js';
import {
  requestWithdrawal, cancelWithdrawal, payoutWithdrawal, computeCap, MIN_WITHDRAW, NEW_ADDR_CAP,
} from '../../withdrawals.js'; import { post } from '../../ledger/post.js';

export const wallet = Router();

wallet.get('/balance', requireUser, async (req, res) => {
  const uid = req.userId!;
  const r = await one<{ em: string; b: string; h: string; f: string; p: string; nx: string | null; l: string; rw: string; life: string; ac: boolean }>(
    `select
       (select email from users where id=$1) em,
       coalesce((select balance from v_balance where user_id=$1 and code='2000'),0) b,
       (select auto_compound from users where id=$1) ac,
       coalesce((select balance from v_balance where user_id=$1 and code='2050'),0) h, coalesce((select balance from v_balance where user_id=$1 and code='2060'),0) f, coalesce((select balance from v_balance where user_id=$1 and code='2070'),0) l, (coalesce((select sum(commission_usd) from referral_ledger where referrer_id=$1),0) - coalesce((select sum(from_rewards) from withdrawals where user_id=$1 and status::text not in ('failed','rejected','cancelled')),0)) rw, coalesce((select sum(amount) from vesting where user_id=$1 and released_at is null),0) p, (select min(due_at) from vesting where user_id=$1 and released_at is null) nx, ((select coalesce(sum(amount),0) from vesting where user_id=$1) + (select coalesce(sum(commission_usd),0) from referral_ledger where referrer_id=$1))::text life`,
    [uid],
  );
  const cr = await one<{ r: number | null; d: string }>(`select rate_bp r, day::text d from credit_runs where day <= (now() at time zone 'utc')::date order by day desc limit 1`);
  const creditPct = cr && cr.d >= '2026-12-05' && cr.r != null ? (cr.r / 100).toFixed(2) : null;
  res.json({
    userId: uid,
    email: r.em,
    balance: r.b,
    referralCode: (await one<{ c: string | null }>(`select referral_code c from users where id=$1`, [uid]))?.c ?? null,
    invited: Number((await one<{ n: string }>(`select count(*)::text n from users where referred_by=$1`, [uid]))?.n ?? 0),
    referralEarned: (await one<{ e: string }>(`select coalesce(sum(commission_usd),0)::text e from referral_ledger where referrer_id=$1`, [uid]))?.e ?? '0', lastRateBp: cr?.r ?? null, creditPct,
    referrals: (await pool.query<{ id: string; email: string; created_at: string; invested: string; same_ip: boolean }>(
      `select u.id, u.email, u.created_at,
              coalesce(sum(case when d.status='credited' then d.usd_at_det else 0 end),0)::text invested,
              exists(select 1 from referral_ledger rl join deposits dd on rl.period in ('stake:' || dd.id::text, 'restake:' || dd.id::text) where dd.user_id = u.id and rl.same_ip) same_ip
         from users u
         left join deposits d on d.user_id = u.id
        where u.referred_by = $1
        group by u.id, u.email, u.created_at
        order by u.created_at desc
        limit 50`,
      [uid],
    )).rows,
    pending: r.p, locked: r.l, rewards: r.rw,
    nextRelease: r.nx,
    held: r.h, fund: r.f, lifetimeEarned: r.life,
    autoCompound: r.ac,
    minWithdraw: MIN_WITHDRAW.toString(),
    newAddressCap: NEW_ADDR_CAP.toString(),
    freeze: await freezeLevel(),
  });
});

wallet.post('/compound', requireUser, async (req, res) => {
  const on = req.body?.on !== false;
  await pool.query('update users set auto_compound = $2 where id = $1', [req.userId!, on]);
  res.json({ ok: true, autoCompound: on });
});
wallet.get('/withdrawals', requireUser, async (req, res) => {
  const { rows } = await pool.query(
    `select id, asset, address, usd_amount, fee, status, sig as tx_sig, error, created_at, sent_at
       from withdrawals where user_id=$1 order by created_at desc limit 50`,
    [req.userId!],
  );
  res.json({ withdrawals: rows });
});

wallet.get('/settlements', requireUser, async (req, res) => {
  const { rows } = await pool.query(
    `select id, day, amount, due_at, released_at from vesting where user_id=$1 order by (released_at is null) desc, case when released_at is null then due_at end asc, released_at desc limit 50`,
    [req.userId!],
  );
  res.json({ settlements: rows });
});

wallet.get('/deposits', requireUser, async (req, res) => {
  const { rows } = await pool.query(
    `select id, asset, usd_at_det, status, unlock_at, claim_requested_at, released_at, created_at
       from deposits where user_id=$1 order by created_at desc limit 50`,
    [req.userId!],
  );
  res.json({ deposits: rows });
});

wallet.post('/stakes', requireUser, async (req, res) => {
  const { usd } = req.body ?? {};
  if (!/^\d+$/.test(String(usd))) return res.status(400).json({ error: 'bad_amount' });

  const out = await stake(req.userId!, BigInt(usd));
  if (!out.ok) return res.status(400).json({ error: out.error, min: MIN_STAKE.toString() });
  res.json({ id: out.id });
});

wallet.post('/deposits/:id/claim', requireUser, async (req, res) => {
  const out = await requestClaim(req.userId!, req.params.id);
  if (out !== 'requested' && out !== 'approved') return res.status(409).json({ error: out });
  res.json({ ok: true, status: out });
});

  wallet.post('/deposits/:id/claim/cancel', requireUser, async (req, res) => {
    const ok = await cancelClaim(req.userId!, req.params.id);
    if (!ok) return res.status(409).json({ error: 'not_pending' });
    res.json({ ok: true });
  });

  wallet.get('/notifications', requireUser, async (req, res) => {
    const { rows } = await pool.query(
      `select id, kind, body, created_at, read_at from notifications
        where user_id = $1 order by created_at desc limit 20`,
      [req.userId!],
    );
    res.json({ notifications: rows });
  });

  wallet.post('/notifications/read', requireUser, async (req, res) => {
    await pool.query(`update notifications set read_at = now() where user_id = $1 and read_at is null`, [req.userId!]);
    res.json({ ok: true });
  });


wallet.post('/withdraw', requireUser, async (req, res) => {
  const uid = req.userId!;
  if ((await freezeLevel()) >= 2 && req.body?.source !== 'rewards') {
    return res.status(503).json({ error: 'frozen' });
  }

  const { asset, address, usd } = req.body ?? {};
  if (asset !== 'SOL' && asset !== 'USDC') return res.status(400).json({ error: 'bad_asset' });
  if (typeof address !== 'string') return res.status(400).json({ error: 'bad_address' });
  if (!/^\d+$/.test(String(usd))) return res.status(400).json({ error: 'bad_amount' });

  const out = await requestWithdrawal(uid, asset, address, BigInt(usd), req.body?.source === 'rewards' ? 'rewards' : 'available');
  if (!out.ok) return res.status(400).json({ error: out.error, cap: out.cap });
  res.json({ id: out.id, status: out.status, cap: out.cap });

  /* approved goes out immediately; payApproved retries if this drops */
  if (out.status === 'approved') {
    void payoutWithdrawal(out.id).catch((e) => console.error('payout', e instanceof Error ? e.message : e));
  }
});

wallet.post('/withdraw/:id/cancel', requireUser, async (req, res) => {
  const ok = await cancelWithdrawal(req.params.id, req.userId!);
  if (!ok) return res.status(409).json({ error: 'not_cancellable' });
  res.json({ ok: true });
});

wallet.get('/cap', requireUser, async (req, res) => {
  const uid = req.userId!;
  const r = await one<{ b: string }>(
    `select coalesce(balance,0) b from v_balance where user_id=$1 and code='2000'`,
    [uid],
  );
  const addr = req.query.address as string | undefined;
  if (!addr) return res.json({ cap: computeCap(false, 0, BigInt(r.b)).toString() });

  const seen = await one<{ first_seen: string }>(
    'select first_seen from withdrawal_addresses where user_id=$1 and address=$2',
    [uid, addr],
  );
  const known = Boolean(seen);
  const age = known ? Date.now() - new Date(seen.first_seen).getTime() : 0;
  res.json({ cap: computeCap(known, age, BigInt(r.b)).toString() });
});















wallet.get('/bal', requireUser, async (req, res) => {
  const { rows } = await pool.query<{ code: string; balance: string }>(
    `select code, balance::text from v_balance where user_id=$1 and code in ('2000','2050','2060','2070')`,
    [req.userId!],
  );
  const g = (c: string) => Number(rows.find((r) => r.code === c)?.balance ?? 0) / 1e6;
  res.set('cache-control', 'no-store');
  /* 2060 is the escrow the pending vesting sits in; it is not added separately. */
  const pend = await one<{ p: string }>(`select coalesce(sum(amount),0)::text p from vesting where user_id=$1 and released_at is null`, [req.userId!]);
  res.json({ a: g('2000'), h: g('2050'), p: Number(pend?.p ?? 0) / 1e6, s: g('2070') });
});
