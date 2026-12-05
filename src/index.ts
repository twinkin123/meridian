import rateLimit from 'express-rate-limit';
import { clientIp } from './http/mw/ip.js';
import 'express-async-errors';
import express from 'express';
import { jwks } from './jwks.js';
import cookieParser from 'cookie-parser';
import { join } from 'node:path';
import { health } from './http/health.js';
import { auth } from './http/routes/auth.js';
import { walletAuth } from './http/routes/wallet-auth.js';
import { webhooks } from './http/routes/webhooks.js';
import { wallet } from './http/routes/wallet.js';
import { deposit } from './http/routes/deposit.js';
import { ensureDepositAddress } from './deposits.js';
import { results } from './http/routes/results.js';
import { seo } from './http/routes/seo.js';
import { adminRouter } from './admin.js';
import { sqlRouter } from './admin-sql.js';
import { runRecon, reconDue } from './recon.js';
import { runSettlement, runSettlementIfDue } from './jobs/settle.js';
import { revalueSolDeposits } from './jobs/revalue.js';
import { resumeStuckWithdrawals } from './jobs/resume.js';
import { payApproved } from './jobs/pay.js';
import { releaseMatured } from './locks.js';
import { releaseSwept } from './release.js';
import { backfillTrades, ensureToday } from './trades.js';
import { releaseDue } from './vesting.js';
import { requireUser } from './http/mw/session.js';
import { pruneAuth } from './auth.js';
import { expireClaims } from './locks.js';
import { pollDeposits } from './poll.js';
import { watchDeposits } from './jobs/deposit-watch.js';
import { watchEvmDeposits } from './jobs/evm-watch.js';
import { refreshRoutes } from './deposit-routes.js';
import { runSweep, assertSweepDestination } from './sweeps.js';
import { watchSweepStalls } from './jobs/sweep-watch.js';
import { one, close } from './db.js';
import { market } from './market.js';
import { swap } from './http/routes/swap.js';
import { singleFlight } from './jobs/guard.js';

process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));

const port = Number(process.env.PORT ?? 3000);
const app = express();

app.set('trust proxy', 2);
app.use(express.json({ limit: '64kb' }));

/* Canonical host. The apex serves the same bytes as www, so every apex hit
   costs a duplicate. One permanent hop, query preserved. */
app.use((req, res, next) => {
  const host = (req.headers.host ?? '').split(':')[0];
  if (host === 'quvio.io') return res.redirect(301, `https://www.quvio.io${req.originalUrl}`);
  next();
});

/* Thin app shells. Kept out of the index so they cannot compete with /. */
const NOINDEX = [/^\/app(\.html)?$/, /^\/auth(\.html)?$/, /^\/admin(\.html)?$/, /^\/admin\//];
app.use((req, res, next) => {
  if (NOINDEX.some((re) => re.test(req.path))) res.setHeader('X-Robots-Tag', 'noindex, follow');
  next();
});
const HOSTS = new Set(['www.quvio.io', 'quvio.io', 'localhost', '127.0.0.1']);
app.use((req, res, next) => {
  if (req.path === '/health') return next();
  const host = (req.headers.host ?? '').split(':')[0];
  if (!HOSTS.has(host)) return res.status(403).json({ error: 'wrong_host' });
  next();
});
app.use(cookieParser());
app.use((_req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "img-src 'self' data: blob: https://cdn.jsdelivr.net https://content-api.changenow.io https://*.google-analytics.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "connect-src 'self' https://auth.privy.io https://*.privy.io https://cdn.jsdelivr.net https://api.coingecko.com https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com",
      "frame-src https://auth.privy.io https://*.privy.io",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'self'",
    ].join('; '),
  );
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

/* Cloudflare stamps every proxied request. Anything without the stamp came
   straight at the origin. /health stays open for the platform healthcheck. */
const ORIGIN_SECRET = process.env.ORIGIN_SECRET;
if (ORIGIN_SECRET) {
  app.use((req, res, next) => {
    if (req.path === '/health') return next();
    if (req.header('x-origin-secret') !== ORIGIN_SECRET) {
      return res.status(403).json({ error: 'wrong_host' });
    }
    next();
  });
}

app.use('/market', market);
app.use('/swap', swap);

app.use('/api/results', results);

app.get('/health', async (_req, res) => {
  const h = await health();
  res.status(h.ok ? 200 : 503).json(h);
});

app.get('/.well-known/jwks.json', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.type('application/jwk-set+json').send(jwks());
});

const authLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => clientIp(req),
});
/* Only the credential endpoints. Session reads and logout must not share this
   budget; the per-email and per-IP throttles in the handlers do the precise work. */
app.use(['/auth/signup', '/auth/login', '/auth/forgot', '/auth/reset'], authLimit);
app.use('/auth', auth);
app.use('/auth', walletAuth);
app.use('/webhooks', webhooks);
app.use('/wallet/deposits', requireUser, deposit);
// ---- support tickets ----
const supportHits = new Map<string, { n: number; t: number }>();
app.post('/support/ticket', async (req, res) => {
  const ip = clientIp(req);
  const now = Date.now();
  const prev = supportHits.get(ip);
  if (prev && now - prev.t > 600_000) supportHits.delete(ip);
  /* Bounded: prune expired entries, then drop oldest, so the map cannot grow
     without limit on a long-lived process. */
  if (supportHits.size > 5_000) {
    for (const [k, v] of supportHits) if (now - v.t > 600_000) supportHits.delete(k);
    while (supportHits.size > 5_000) {
      const oldest = supportHits.keys().next().value;
      if (oldest === undefined) break;
      supportHits.delete(oldest);
    }
  }
  const cur = supportHits.get(ip);
  if (cur && cur.n >= 4) { res.status(429).json({ error: 'rate_limited' }); return; }
  supportHits.set(ip, { n: (cur?.n ?? 0) + 1, t: cur?.t ?? now });
  const b = (req.body ?? {}) as Record<string, unknown>;
  const pick = (k: string, max: number) => String(b[k] ?? '').trim().slice(0, max);
  const topic = pick('topic', 60);
  const body = pick('body', 4000);
  if (!topic || topic === 'Select a topic') { res.status(400).json({ error: 'topic_required' }); return; }
  if (body.length < 5) { res.status(400).json({ error: 'body_required' }); return; }
  const u = (req as any).user as { id?: string; email?: string } | undefined;
  const amt = pick('amount', 40);
  const addr = pick('address', 140);
  const reply = pick('email', 140);
  const replyOk = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(reply);
  const lines = [
    `Topic: ${topic}`,
    `Network: ${pick('network', 40) || '-'}`,
    `Token: ${pick('token', 40) || '-'}`,
    `Amount: ${pick('amount', 40) || '-'}`,
    `Tx hash: ${pick('txHash', 140) || '-'}`,
    `Address: ${pick('address', 140) || '-'}`,
    `Reply to: ${u?.email ?? (replyOk ? reply : 'not supplied')}`,
    `User: ${u?.email ?? 'not signed in'}${u?.id ? ` (${u.id})` : ''}`,
    '',
    body,
  ];
  const { sendMail } = await import('./mail.js');
  const out = await sendMail({
    to: 'support@quvio.io',
    subject: `[Support] ${topic}${amt ? ` - ${amt}` : ''}${addr ? ` - ${addr.slice(0, 10)}` : ''}`,
    text: lines.join('\n'),
    tag: 'support',
    replyTo: u?.email || (replyOk ? reply : 'support@quvio.io'),
  });
  if (!out.sent) { res.json({ ok: false, error: 'send_failed' }); return; }
  res.json({ ok: true });
});
// ---- /support tickets ----
app.use('/wallet', wallet);
app.use('/admin/sql', sqlRouter);
app.use('/admin', adminRouter);
/* Client error probe. app.html and bal-guard both post here; without it every
   JS error on the dashboard is a 404 and nothing is ever recorded. */
app.get('/log', (req, res) => {
  console.log('[client]', String(req.query.m ?? '').slice(0, 500));
  res.json({ ok: true });
});

app.use(seo(join(process.cwd(), 'public')));

app.get('/me', requireUser, async (req, res) => {
  const u = await one<{ email: string }>(`select email from users where id = $1`, [req.userId]);
  let depositAddress: string | null = null;
  try {
    depositAddress = await ensureDepositAddress(req.userId!);
  } catch (err) {
    console.error('me: deposit address failed', err);
  }
  res.json({ email: u?.email ?? null, depositAddress });
});

const pub = join(process.cwd(), 'public');
app.use(express.static(pub, { extensions: ['html'], maxAge: '5m' }));

/* Real 404s. The old catch-all answered 200 with the homepage for every
   unknown path, so nothing ever registered as missing. */
app.use((req, res) => {
  res.status(404).sendFile(join(pub, '404.html'));
});

const timers: NodeJS.Timeout[] = [];

function every(ms: number, fn: () => Promise<unknown>, label: string): void {
  const tick = () => {
    void singleFlight(label, fn).catch((e) => console.error(label, e instanceof Error ? e.message : e));
  };
  timers.push(setInterval(tick, ms));
}

let dailyTimer: NodeJS.Timeout | null = null;

function scheduleDailyCredit(): void {
  if (dailyTimer) clearTimeout(dailyTimer);
  const now = new Date();
  const next = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    0, 15, 0, 0,
  ));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  dailyTimer = setTimeout(() => {
    void singleFlight('settle', runSettlement)
      .catch((e) => console.error('settle', e))
      .finally(() => scheduleDailyCredit());
  }, next.getTime() - now.getTime());
}

let dayTimer: NodeJS.Timeout | null = null;

/** Opens the UTC day at 00:00 carrying the previous rate. */
function scheduleDayOpen(): void {
  if (dayTimer) clearTimeout(dayTimer);
  const now = new Date();
  const next = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    0, 0, 0, 0,
  ));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  dayTimer = setTimeout(() => {
    void singleFlight('day-open', ensureToday)
      .catch((e) => console.error('day-open', e))
      .finally(() => scheduleDayOpen());
  }, next.getTime() - now.getTime());
}
if (process.env.NODE_ENV === 'production') {
  const bad: string[] = [];
  if (process.env.PRIVY_NETWORK !== 'mainnet') bad.push(`PRIVY_NETWORK=${process.env.PRIVY_NETWORK}`);
  if (process.env.WEBHOOK_SECRET === undefined || ['dev-webhook', 'devwebhook123456789012345678'].includes(process.env.WEBHOOK_SECRET)) bad.push('WEBHOOK_SECRET is default');
  if (process.env.SESSION_SECRET === undefined || process.env.SESSION_SECRET === 'dev-secret') bad.push('SESSION_SECRET is default');
  if (!process.env.USDC_MINT?.startsWith('EPjFWdd5')) bad.push('USDC_MINT not mainnet USDC');
  if (!process.env.RESEND_API_KEY) bad.push('RESEND_API_KEY missing');
  if (!process.env.MAIL_FROM) bad.push('MAIL_FROM missing');
  if (!process.env.PUBLIC_BASE_URL) bad.push('PUBLIC_BASE_URL missing');
  if (process.env.RPC_URL?.includes('devnet')) bad.push('RPC_URL is devnet');
  if (process.env.SOLANA_CLUSTER !== 'mainnet-beta') bad.push(`SOLANA_CLUSTER=${process.env.SOLANA_CLUSTER}`);
  if (bad.length) throw new Error(`refusing to boot: ${bad.join(', ')}`);
}
const server = app.listen(port, () => {
  console.log(`listening on ${port}`);

  void assertSweepDestination()
    .then(() => console.log('sweep destination verified'))
    .catch((e) => {
      console.error('sweep-destination', e instanceof Error ? e.message : e);
      process.exit(1);
    });

  every(5 * 60 * 1000, async () => {
    if (await reconDue()) await runRecon('cron');
  }, 'recon');
  every(60 * 60 * 1000, revalueSolDeposits, 'revalue');
  every(60 * 1000, releaseDue, 'vesting');
  every(60 * 1000, expireClaims, 'claims');
  every(60 * 1000, releaseMatured, 'release');
  every(60 * 1000, releaseSwept, 'release-swept');
  every(2 * 60 * 1000, pollDeposits, 'deposits');
  every(3 * 60 * 1000, () => runSweep({ dryRun: false, limit: 2000 }), 'sweep');
  every(10 * 60 * 1000, watchDeposits, 'deposit-watch');
  every(15 * 60 * 1000, watchSweepStalls, 'sweep-watch');
  every(15 * 60 * 1000, watchEvmDeposits, 'evm-watch');
  every(60 * 1000, resumeStuckWithdrawals, 'resume');
  every(10 * 1000, payApproved, 'payout');
  every(6 * 60 * 60 * 1000, pruneAuth, 'prune');
  every(6 * 60 * 60 * 1000, refreshRoutes, 'routes');
  void singleFlight('settle', runSettlementIfDue).catch((e) => console.error('settle', e));
  void singleFlight('trades', backfillTrades).catch((e) => console.error('trades', e));
  void singleFlight('day-open', ensureToday).catch((e) => console.error('day-open', e));
  void singleFlight('routes', refreshRoutes).catch((e) => console.error('routes', e));
  scheduleDayOpen();
  scheduleDailyCredit();
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    for (const t of timers) clearInterval(t);
    if (dayTimer) clearTimeout(dayTimer);
    if (dailyTimer) clearTimeout(dailyTimer);
    if (dayTimer) clearTimeout(dayTimer);
    if (dailyTimer) clearTimeout(dailyTimer);
    server.close();
    await close();
    process.exit(0);
  });
}

server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
server.keepAliveTimeout = 5_000;
