-- Workbook purchases. One row per paid Checkout Session.
-- Apply this in the D1 console for the database already bound to Pages as DB.
-- Do not run it against production from a deploy, a script, or CI.
-- It only creates a new table. plan_requests and stripe_payments are not changed.
--
-- session_id is the Stripe Checkout Session (cs_...). The download page and the
-- delivery email both use it. Reloading the page reads this row instead of
-- creating a second promotion code.
-- promotion_code is the single-use code for $24 off a Detailed or Multi-Day plan.
-- expires_at is the unix time Stripe was given (60 days from the checkout session).
-- emailed_at is set only by the delivery that sent the buyer and owner mail.

CREATE TABLE IF NOT EXISTS workbook_orders (
  session_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  email TEXT,
  amount_total INTEGER,
  currency TEXT,
  payment_intent TEXT,
  promotion_code TEXT,
  promotion_code_id TEXT,
  expires_at INTEGER,
  emailed_at TEXT
);
