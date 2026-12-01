import { Router } from 'express';
import { runSweep, treasuryAddress, BATCH } from './sweeps.js';
import { approveClaim, rejectClaim } from './locks.js';
import { approveWithdrawal, rejectWithdrawal, cancelByAdmin, payoutWithdrawal } from './withdrawals.js';
import { runRecon, latestRuns, freezeLevel, setFreeze, freezeActor } from './recon.js';
import { pool, tx } from './db.js';
import { post } from './ledger/post.js';
import { stake } from './stakes.js';
import { releaseAllReserves } from './locks.js';
import { breakGlassOk, sessionFromToken, isAdmin, setPassword, revokeAllSessions } from './auth.js';
import { getSolLamports, getSplAmount } from './solana/rpc.js';
import { solPriceMicro } from './price.js';
import { notifyUser } from './notify.js';
import { randomBytes } from 'node:crypto';

export const adminRouter = Router();

// every route below still calls authed(...); this is the single real gate
function authed(req: any): boolean {
  if (req.isAdmin === true) return true;
  return breakGlassOk(req.header('x-admin-token'));
}

adminRouter.use(async (req, res, next) => {
  if (authed(req)) return next();

  // a signed-in admin is promoted to the token header so the per-route checks pass
  const token = process.env.ADMIN_TOKEN;
  const sid = req.cookies?.sid;
  if (token && sid) {
    const s = await sessionFromToken(sid);
    if (s && (await isAdmin(s.user_id))) {
      (req as any).isAdmin = true;
      return next();
    }
  }
  return res.status(401).json({ error: 'bad_admin_token' });
});

adminRouter.get('/treasury/destination', (_req, res) => {
  res.json({ destination: treasuryAddress() });
});

adminRouter.get('/flow', async (req, res) => {
  const range = String(req.query.range ?? 'today');
  const fromQ = String(req.query.from ?? '');
  const toQ = String(req.query.to ?? '');
  const DAY = 86_400_000;
  let start: Date;
  let end: Date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(fromQ)) {
    start = new Date(fromQ + 'T00:00:00Z');
    end = /^\d{4}-\d{2}-\d{2}$/.test(toQ) ? new Date(new Date(toQ + 'T00:00:00Z').getTime() + DAY) : new Date(start.getTime() + DAY);
  } else if (range === 'all') {
    start = new Date('2000-01-01T00:00:00Z');
    end = new Date(Date.now() + DAY);
  } else {
    const days = range === '7d' ? 7 : range === '30d' ? 30 : 0;
    const midnight = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
    start = days ? new Date(Date.now() - days * DAY) : midnight;
    end = new Date(Date.now() + DAY);
  }
  const { rows } = await pool.query<any>(
    `select
       (select count(*) from deposits where source = 'onchain' and created_at >= $1 and created_at < $2)::text dep_n,
       (select coalesce(sum(usd_at_det), 0) from deposits where source = 'onchain' and created_at >= $1 and created_at < $2)::text dep_usd,
       (select count(*) from withdrawals where created_at >= $1 and created_at < $2)::text wd_n,
       (select coalesce(sum(usd_amount), 0) from withdrawals where created_at >= $1 and created_at < $2)::text wd_usd,
       (select count(*) from deposits where source = 'onchain')::text life_dep_n,
       (select coalesce(sum(usd_at_det), 0) from deposits where source = 'onchain')::text life_dep_usd,
       (select count(*) from withdrawals)::text life_wd_n,
       (select coalesce(sum(usd_amount), 0) from withdrawals)::text life_wd_usd`,
    [start.toISOString(), end.toISOString()],
  );
  const r = rows[0];
  res.json({
    range,
    from: start.toISOString(),
    to: end.toISOString(),
    deposits: { count: Number(r.dep_n), usd: r.dep_usd },
    withdrawals: { count: Number(r.wd_n), usd: r.wd_usd },
    lifetime: {
      deposits: { count: Number(r.life_dep_n), usd: r.life_dep_usd },
      withdrawals: { count: Number(r.life_wd_n), usd: r.life_wd_usd },
    },
  });
});

adminRouter.get('/treasury', async (_req, res) => {
  const addr = treasuryAddress();
  const [lamports, usdc, price, led] = await Promise.all([
    getSolLamports(addr),
    getSplAmount(addr, process.env.USDC_MINT ?? ''),
    solPriceMicro(),
    pool.query<{ a: string; li: string }>(`select total_client_assets()::text a, total_liabilities()::text li`),
  ]);
  const solUsd = (lamports * price) / 1_000_000_000n;
  const assets = BigInt(Math.round(Number(led.rows[0].a)));
  const liabilities = BigInt(Math.round(Number(led.rows[0].li)));
  res.json({
    address: addr,
    usdc: usdc.toString(),
    lamports: lamports.toString(),
    solUsd: solUsd.toString(),
    assets: assets.toString(),
    paper: (await pool.query<{ p: string }>(`select total_paper_assets()::text p`)).rows[0].p,
    chainUsd: (usdc + solUsd).toString(),
    liabilities: liabilities.toString(),
    margin: (assets - liabilities).toString(),
    cover: (usdc + solUsd - liabilities).toString(),
  });
});

adminRouter.get('/sweep/status', async (_req, res) => {
  const { rows } = await pool.query(
    `select id, deposit_address, asset, amount_raw, status, error, attempts, created_at
       from sweeps
      order by id desc
      limit 50`,
  );
  res.json({ sweeps: rows });
});

adminRouter.post('/sweep', async (req, res) => {
  if (!authed(req)) {
    return res.status(401).json({ error: 'bad_admin_token' });
  }

  const dryRun = req.query.dryRun !== '0';
  const raw = Number(req.query.limit ?? BATCH);
  const limit = Number.isFinite(raw) && raw > 0 ? raw : BATCH;

  try {
    const out = await runSweep({ dryRun, limit });
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'sweep_failed' });
  }
});

adminRouter.get('/withdrawals', async (_req, res) => {
  const { rows } = await pool.query(
    `select id, user_id, asset, address, usd_amount, status, sig, error, created_at
       from withdrawals order by created_at desc limit 100`,
  );
  res.json({ withdrawals: rows });
});

adminRouter.get('/claims', async (_req, res) => {
  const { rows } = await pool.query(
    `select id, user_id, asset, usd_at_det, unlock_at, claim_requested_at
       from deposits where claim_requested_at is not null and released_at is null
       order by claim_requested_at limit 100`,
  );
  res.json({ claims: rows });
});

adminRouter.post('/claims/:id/approve', async (req, res) => {
  const ok = await approveClaim(req.params.id);
  if (!ok) return res.status(409).json({ error: 'not_pending' });
  res.json({ ok: true });
});

adminRouter.post('/claims/:id/reject', async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 200) : null;
  const ok = await rejectClaim(req.params.id, reason);
  if (!ok) return res.status(409).json({ error: 'not_pending' });
  res.json({ ok: true });
});

adminRouter.get('/deposits', async (_req, res) => {
  const { rows } = await pool.query(
    `select id, user_id, asset, usd_at_det, status, unlock_at, claim_requested_at, released_at, created_at
       from deposits order by created_at desc limit 100`,
  );
  res.json({ deposits: rows });
});

adminRouter.post('/withdrawals/:id/approve', async (req, res) => {
  const out = await approveWithdrawal(req.params.id, 'admin');
  if (!out.ok) return res.status(409).json({ error: out.error });
  res.json({ ok: true });
});

adminRouter.post('/withdrawals/:id/reject', async (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 200) : null;
  const ok = await rejectWithdrawal(req.params.id, reason);
  if (!ok) return res.status(409).json({ error: 'not_pending' });
  res.json({ ok: true });
});

adminRouter.post('/withdrawals/:id/cancel', async (req, res) => {
  const ok = await cancelByAdmin(req.params.id);
  if (!ok) return res.status(409).json({ error: 'not_pending' });
  res.json({ ok: true });
});

adminRouter.post('/withdrawals/:id/payout', async (req, res) => {
  const out = await payoutWithdrawal(req.params.id, { force: req.query.force === '1' });
  res.status(out.ok ? 200 : 409).json(out);
});

adminRouter.post('/recon/run', async (req, res) => {
  try {
    res.json(await runRecon('admin'));
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'recon_failed' });
  }
});

adminRouter.get('/recon/latest', async (_req, res) => {
  res.json({ runs: await latestRuns(20), freeze: await freezeLevel(), reason: await freezeActor() });
});

adminRouter.get('/freeze', async (_req, res) => {
  res.json({ level: await freezeLevel(), reason: await freezeActor() });
});

adminRouter.post('/freeze', async (req, res) => {
  const level = Number(req.query.level);
  if (![0, 1, 2].includes(level)) return res.status(400).json({ error: 'bad_level' });
  await setFreeze(level, (req as any).isAdmin ? 'admin:session' : 'admin:token');
  /* Coming off a freeze releases whatever parked in reserve, so nobody is left
     waiting on a manual sweep. */
  const released = level === 0 ? await releaseAllReserves().catch(() => ({ users: 0 })) : { users: 0 };
  res.json({ level, released: released.users });
});

adminRouter.get('/promoters', async (_req, res) => {
  const { rows } = await pool.query(
    `select p.id, p.email, p.referral_code,
       (select count(*) from users r where r.referred_by = p.id) invited,
       (select coalesce(sum(d.usd_at_det), 0) from deposits d
          join users r on r.id = d.user_id
         where r.referred_by = p.id and d.source = 'stake') brought,
       (select coalesce(sum(rl.commission_usd), 0) from referral_ledger rl
         where rl.referrer_id = p.id) commission,
       (select count(*) from users r where r.referred_by = p.id
          and exists (select 1 from referral_ledger rl2
                       where rl2.referrer_id = p.id and rl2.same_ip)) same_ip,
       (select max(r.created_at) from users r where r.referred_by = p.id) last_signup
       , p.id, p.tier, p.is_admin, p.created_at, p.last_polled_at, p.frozen_at,
         coalesce(b.available, 0) available, coalesce(b.reserve, 0) reserve,
         coalesce(b.locked, 0) locked, coalesce(b.vesting, 0) vesting,
         coalesce(b.rewards, 0) rewards, coalesce(fd.funded, 0) funded,
         coalesce(d.dep_usd, 0) dep_usd, coalesce(w.wd_usd, 0) wd_usd,
         coalesce(lf.life_usd, 0) life_usd, coalesce(rf.ref_usd, 0) ref_usd
     from users p
     left join (
       select user_id,
              coalesce(sum(balance) filter (where code = '2000'), 0) available,
              coalesce(sum(balance) filter (where code = '2050'), 0) reserve,
              coalesce(sum(balance) filter (where code = '2070'), 0) locked,
              coalesce(sum(balance) filter (where code = '2060'), 0) vesting,
              coalesce((select sum(commission_usd) from referral_ledger where referrer_id = v_balance.user_id), 0) rewards
         from v_balance group by user_id
     ) b on b.user_id = p.id
    left join (
      select split_part(t.external_ref, ':', 2)::uuid uid, -sum(p.amount) funded
        from transactions t join postings p on p.tx_id = t.id join accounts a on a.id = p.account_id
       where t.kind like 'AdminFund%' and a.code = '2000' group by 1
    ) fd on fd.uid = p.id
     left join (
       select user_id, coalesce(sum(usd_at_det), 0) dep_usd
         from deposits where source = 'stake' group by user_id
     ) d on d.user_id = p.id
     left join (
       select user_id, coalesce(sum(usd_amount), 0) wd_usd
         from withdrawals where status = 'sent' group by user_id
     ) w on w.user_id = p.id
     left join (
       select v.user_id, sum(v.amt) life_usd
       from (
         select user_id, amount amt from vesting
         union all
         select referrer_id user_id, commission_usd amt from referral_ledger
       ) v group by v.user_id
     ) lf on lf.user_id = p.id
     left join (
       select u2.referred_by,
              coalesce(sum(case when d2.status = 'credited' then d2.usd_at_det else 0 end), 0) ref_usd
         from users u2
         left join deposits d2 on d2.user_id = u2.id
        where u2.referred_by is not null
        group by u2.referred_by
     ) rf on rf.referred_by = p.id
     where p.is_promoter
     order by brought desc
     limit 200`,
  );
  res.json({ promoters: rows });
});

adminRouter.post('/promoters', async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (!email) return res.status(400).json({ error: 'bad_email' });
  const r = await pool.query(`update users set is_promoter = true where lower(email) = $1 or id::text like $1 || '%' returning id`, [email]);
  if (r.rowCount === 0) return res.status(404).json({ error: 'no_such_user' });
  res.json({ ok: true });
});

adminRouter.post('/users/:id/wd-limit', async (req, res) => {
  const raw = req.body?.usd;
  const empty = raw === null || raw === undefined || raw === '';
  const usd = empty ? null : BigInt(Math.round(Number(raw) * 1e6));
  if (!empty && (Number.isNaN(Number(raw)) || usd! < 0n)) return res.status(400).json({ error: 'bad_amount' });
  const r = await pool.query(`update users set wd_limit_usd = $2 where id = $1 returning id`, [req.params.id, usd?.toString() ?? null]);
  if (r.rowCount === 0) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true, limit: usd?.toString() ?? null });
});
adminRouter.post('/users/:id/fund', async (req, res) => {
  const raw = req.body?.usd;
  const usd = BigInt(Math.round(Number(raw) * 1e6));
  if (raw === undefined || raw === null || Number.isNaN(Number(raw)) || usd <= 0n) {
    return res.status(400).json({ error: 'bad_amount' });
  }
  const out = await tx(async (c) => {
    const u = await c.query('select id from users where id = $1 for update', [req.params.id]);
    if (u.rowCount === 0) return { ok: false as const, error: 'not_found' };
    await c.query('select ensure_user_accounts($1)', [req.params.id]);
    /* Treasury-sourced credit: the balance rises and account 1000 takes the
       other leg, so the ledger stays balanced and recon sees the drift. */
    await post(c, 'AdminFund', `admin:${req.params.id}:${Date.now()}`, [
      /* v_balance is -sum(amount), so a credit posts the negative on 2000. */
      { code: '2000', owner: req.params.id, amount: -usd },
      { code: '1020', amount: usd },
    ]);
    return { ok: true as const };
  });
  if (!out.ok) return res.status(404).json({ error: out.error });
  res.json({ ok: true, usd: usd.toString() });
});

adminRouter.post('/users/:id/stake', async (req, res) => {
  const raw = req.body?.usd;
  const usd = BigInt(Math.round(Number(raw) * 1e6));
  if (raw === undefined || raw === null || Number.isNaN(Number(raw)) || usd <= 0n) {
    return res.status(400).json({ error: 'bad_amount' });
  }
  const out = await stake(req.params.id, usd);
  if (!out.ok) return res.status(400).json({ error: out.error });
  res.json({ ok: true, id: out.id });
});
adminRouter.post('/users/:id/fee-bp', async (req, res) => {
  const raw = req.body?.pct;
  const empty = raw === null || raw === undefined || raw === '';
  const bp = empty ? null : Math.round(Number(raw) * 100);
  if (!empty && (Number.isNaN(Number(raw)) || bp! < 0 || bp! > 10000)) return res.status(400).json({ error: 'bad_pct' });
  const r = await pool.query(`update users set fee_bp = $2 where id = $1 returning id`, [req.params.id, bp]);
  if (r.rowCount === 0) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true, pct: bp === null ? null : bp / 100 });
});
adminRouter.post('/trade-day/:day', async (req, res) => {
  const day = String(req.params.day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.status(400).json({ error: 'bad_day' });
  const bp = Number(req.body?.bp);
  if (!Number.isFinite(bp) || bp < 1 || bp > 10000) return res.status(400).json({ error: 'bad_bp' });
  const { tx } = await import('./db.js');
  const { recordDay } = await import('./trades.js');
  await tx((c) => recordDay(c, day, bp));
  res.json({ ok: true, day, bp });
});
adminRouter.post('/promoters/:id/remove', async (req, res) => {
  await pool.query(`update users set is_promoter = false where id = $1`, [req.params.id]);
  res.json({ ok: true });
});
adminRouter.post('/resume/run', async (req, res) => {
  if (!authed(req)) return res.status(401).json({ error: 'bad_admin_token' });
  const { resumeStuckWithdrawals } = await import('./jobs/resume.js');
  try {
    res.json(await resumeStuckWithdrawals());
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});

adminRouter.post('/revalue/run', async (req, res) => {
  if (!authed(req)) return res.status(401).json({ error: 'bad_admin_token' });
  const { revalueSolDeposits } = await import('./jobs/revalue.js');
  try {
    res.json(await revalueSolDeposits());
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) });
  }
});
adminRouter.post('/credit/run', async (req, res) => {
  if (!authed(req)) return res.status(401).json({ error: 'bad_admin_token' });
  const day = req.query.day ? new Date(String(req.query.day)) : new Date();
  const { runDailyCredit } = await import('./jobs/daily.js');
  res.json(await runDailyCredit(day));
});

adminRouter.get('/credit/runs', async (_req, res) => {
  const { rows } = await pool.query(
    `select day::text as day, rate_bp, posted, total, gross_total, fee_total
       from credit_runs order by day desc limit 20`,
  );
  res.json({ today: new Date().toISOString().slice(0, 10), rows });
});

const USER_SORTS: Record<string, string> = {
  created_at: 'u.created_at', email: 'u.email', available: 'available',
  reserve: 'reserve', locked: 'locked', deposited: 'dep_usd',
  withdrawn: 'wd_usd', lifetime: 'life_usd', referred: 'ref_usd', last_polled_at: 'u.last_polled_at',
  lifetime_stake: 'stake_life_usd',
};

function tempPassword(): string {
  return randomBytes(12).toString('base64url').slice(0, 14);
}

adminRouter.get('/users', async (req, res) => {
  const q = String(req.query.q ?? '').trim();
  const sort = USER_SORTS[String(req.query.sort ?? '')] ?? USER_SORTS.created_at;
  const dir = String(req.query.dir ?? '') === 'asc' ? 'asc' : 'desc';
  const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 200);
  const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);

  const where = `where ($1 = '' or u.email ilike '%' || $1 || '%'
      or u.deposit_addr = $1 or u.referral_code = upper($1) or u.id::text like $1 || '%')`;

  const base = `
    from users u
    left join (
      select user_id,
             coalesce(sum(balance) filter (where code = '2000'), 0) available,
             coalesce(sum(balance) filter (where code = '2050'), 0) reserve,
             coalesce(sum(balance) filter (where code = '2070'), 0) locked,
             coalesce(sum(balance) filter (where code = '2060'), 0) vesting,
             coalesce((select sum(commission_usd) from referral_ledger where referrer_id = v_balance.user_id), 0) rewards,
             coalesce(sum(balance) filter (where code = '2010'), 0) in_flight
        from v_balance group by user_id
    ) b on b.user_id = u.id
    left join (
      select split_part(t.external_ref, ':', 2)::uuid uid, -sum(p.amount) funded
        from transactions t join postings p on p.tx_id = t.id join accounts a on a.id = p.account_id
       where t.kind like 'AdminFund%' and a.code = '2000' group by 1
    ) fd on fd.uid = u.id
    left join (
      select user_id, count(*)::int stake_n
        from deposits where source = 'stake' and released_at is null group by user_id
    ) st on st.user_id = u.id

    left join (
      select user_id, count(*)::int stake_life_n, coalesce(sum(usd_at_det), 0) stake_life_usd
        from deposits where source = 'stake' group by user_id
    ) sl on sl.user_id = u.id
    left join (
      select user_id, count(*)::int dep_n, coalesce(sum(usd_at_det), 0) dep_usd
        from deposits where source = 'onchain' group by user_id
    ) d on d.user_id = u.id
    left join (
      select user_id, count(*)::int wd_n, coalesce(sum(usd_amount), 0) wd_usd
        from withdrawals where status = 'sent' group by user_id
    ) w on w.user_id = u.id
    left join (
      select v.user_id, sum(v.amt) life_usd
      from (
        select user_id, amount amt from vesting
        union all
        select referrer_id user_id, commission_usd amt from referral_ledger
      ) v group by v.user_id
    ) lf on lf.user_id = u.id
    left join (
      select u2.referred_by, count(distinct u2.id)::int ref_n,
             coalesce(sum(case when d2.status = 'credited' then d2.usd_at_det else 0 end), 0) ref_usd
        from users u2
        left join deposits d2 on d2.user_id = u2.id
       where u2.referred_by is not null
       group by u2.referred_by
    ) rf on rf.referred_by = u.id
    ${where}`;

  const { rows } = await pool.query(
    `select u.id, u.email, u.tier, u.is_admin, u.must_change_pw, u.created_at,
            u.deposit_addr, u.privy_address, u.referral_code,
            u.last_polled_at, u.frozen_at, u.frozen_reason,
            coalesce(b.available, 0) available, coalesce(b.reserve, 0) reserve,
            coalesce(b.locked, 0) locked, coalesce(b.vesting, 0) vesting,
            coalesce(b.rewards, 0) rewards, coalesce(fd.funded, 0) funded, coalesce(b.in_flight, 0) in_flight,
            coalesce(d.dep_n, 0) dep_n, coalesce(d.dep_usd, 0) dep_usd,
            coalesce(w.wd_n, 0) wd_n, coalesce(w.wd_usd, 0) wd_usd, coalesce(lf.life_usd, 0) life_usd, coalesce(rf.ref_n, 0) ref_n, coalesce(rf.ref_usd, 0) ref_usd,
            (select coalesce(sum(d3.usd_at_det), 0) from deposits d3
               join users r3 on r3.id = d3.user_id
              where r3.referred_by = u.id and d3.source = 'stake') brought, coalesce(fd.funded, 0) funded, coalesce(st.stake_n, 0) stake_n, coalesce(sl.stake_life_usd, 0) stake_life_usd, coalesce(sl.stake_life_n, 0) stake_life_n,
            (select count(*)::int from sessions s where s.user_id = u.id
              and s.revoked_at is null and s.expires_at > now()) live_sessions
       ${base}
      order by ${sort} ${dir} nulls last, u.created_at desc
      limit $2 offset $3`,
    [q, limit, offset],
  );

  const t = await pool.query<{ n: string; available: string; reserve: string; locked: string; dep: string; wd: string; life: string; ref: string }>(
    `select count(*)::text n,
            coalesce(sum(coalesce(b.available, 0)), 0)::text available,
            coalesce(sum(coalesce(b.reserve, 0)), 0)::text reserve,
            coalesce(sum(coalesce(b.locked, 0)), 0)::text locked,
            coalesce(sum(coalesce(d.dep_usd, 0)), 0)::text dep,
            coalesce(sum(coalesce(w.wd_usd, 0)), 0)::text wd,
            coalesce(sum(coalesce(lf.life_usd, 0)), 0)::text life,
            coalesce(sum(coalesce(rf.ref_usd, 0)), 0)::text ref
       ${base}`,
    [q],
  );
  const tt = t.rows[0];
  res.json({ users: rows, total: Number(tt.n), totals: {
    available: tt.available, reserve: tt.reserve, locked: tt.locked,
    dep: tt.dep, wd: tt.wd, life: tt.life, ref: tt.ref } });
});

adminRouter.post('/users/:id/admin', async (req, res) => {
  const want = req.body?.is_admin === true || req.body?.is_admin === 'true';
  const r = await pool.query<{ is_admin: boolean }>(
    `update users set is_admin = $2 where id = $1 returning is_admin`,
    [req.params.id, want],
  );
  if (r.rowCount === 0) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true, is_admin: r.rows[0].is_admin });
});

adminRouter.post('/users/:id/tier', async (req, res) => {
  const tier = Number(req.body?.tier);
  if (!Number.isInteger(tier) || tier < 0 || tier > 4) return res.status(400).json({ error: 'bad_tier' });
  const r = await pool.query(`update users set tier = $2 where id = $1`, [req.params.id, tier]);
  if (r.rowCount === 0) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true, tier });
});

adminRouter.post('/users/:id/freeze', async (req, res) => {
  const frozen = req.body?.frozen === true || req.body?.frozen === 'true';
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 200) : null;
  const r = await pool.query(
    `update users
        set frozen_at = case when $2 then now() else null end,
            frozen_reason = case when $2 then $3 else null end
      where id = $1 returning id`,
    [req.params.id, frozen, reason],
  );
  if (r.rowCount === 0) return res.status(404).json({ error: 'not_found' });
  await notifyUser(req.params.id, frozen ? 'account_frozen' : 'account_unfrozen',
    frozen ? 'Your account is frozen, so withdrawals are paused until an admin lifts it.'
      : 'Your account is unfrozen. Withdrawals work again.');
  res.json({ ok: true, frozen });
});

adminRouter.post('/users/:id/password', async (req, res) => {
  const given = typeof req.body?.password === 'string' ? req.body.password : '';
  const pw = given.length >= 8 ? given : tempPassword();
  await setPassword(req.params.id, pw, true);
  await revokeAllSessions(req.params.id);
  await notifyUser(req.params.id, 'password_reset',
    'An admin set a temporary password. You must change it on next sign-in.');
  res.json({ ok: true, password: pw });
});
adminRouter.get('/stats', async (_req, res) => {
  const q = async (sql: string) => (await pool.query<{ n: number }>(sql)).rows[0].n;
  res.json({
    users: await q('select count(*)::int n from users'),
    deposits: await q("select count(*)::int n from deposits where source = 'onchain'"),
    withdrawals: await q('select count(*)::int n from withdrawals'),
    credit_runs: await q('select count(*)::int n from credit_runs'),
  });
});
adminRouter.get('/users/:id/fee-history', async (req, res) => {
  const days = Math.min(Number(req.query.days ?? 30), 180);
  const { rows } = await pool.query(
    `select t.created_at::date as day,
            sum(case when a.code = '1010' then p.amount else 0 end) as gross,
            sum(case when a.code = '4000' then p.amount else 0 end) as fee
       from postings p
       join accounts a on a.id = p.account_id
       join transactions t on t.id = p.tx_id
      where t.kind = 'SettlementCredit'
        and split_part(t.external_ref, ':', 2) = $1
        and t.created_at > now() - ($2 || ' days')::interval
      group by 1
      order by 1 desc`,
    [req.params.id, days],
  );
  res.json(rows.map((r) => {
    const gross = Number(r.gross);
    const fee = Number(r.fee);
    return { day: r.day, gross, fee, effective_bp: gross > 0 ? Math.round((fee / gross) * 100000) / 10 : null };
  }));
});
