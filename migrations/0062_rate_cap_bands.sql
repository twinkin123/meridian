-- 0062: the card band moved to 3-4.1% on 5 Dec and the credit became its own
-- 1.8-2.2% draw. Both checks still pinned the old coupled 100-250 band, so the
-- first 300bp+ day was rejected and settlement aborted before the credit ran.
alter table trade_days drop constraint if exists trade_days_rate_cap;
alter table trade_days add constraint trade_days_rate_cap
  check ((rate_bp >= 300 and rate_bp <= 410) or day < '2026-12-05');

alter table credit_runs drop constraint if exists credit_runs_rate_cap;
alter table credit_runs add constraint credit_runs_rate_cap
  check ((rate_bp >= 180 and rate_bp <= 220) or day < '2026-12-05');