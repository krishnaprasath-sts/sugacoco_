/** Money summary for Accounts and MD/Admin: received today / this month, waiting for verification, still to collect. */
import { Router } from 'express';
import type { RowDataPacket } from 'mysql2';
import { pool } from '../db/pool.js';
import { CURRENCIES } from '../lib/money.js';
import { requireAuth, requirePermission, requirePricing } from '../middleware/auth.js';

export const summaryRouter = Router();
// Every figure here is money: "Overview" alone does not give it, the person must also be allowed to see prices.
summaryRouter.use(requireAuth, requirePermission('payments.verify', 'orders.close', 'credits.manage', 'overview.view'), requirePricing);

const IST_OFFSET_MS = 5.5 * 3600_000;
const sql = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');

/** Start of today and of this month in India, as UTC DATETIME strings (the DB stores UTC). */
function istRanges(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const day = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS;
  const month = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS;
  return { today: sql(new Date(day)), month: sql(new Date(month)) };
}

const FIGURES = ['receivedToday', 'receivedMonth', 'pendingAdvance', 'pendingBalance', 'outstanding', 'balanceDue'] as const;
type Figures = Record<(typeof FIGURES)[number], { amount: number; count: number }>;

/**
 * One set of figures per currency: rupees, dollars and euros are never added together.
 * Only currencies that have something to show are sent (the default currency when there is nothing at all).
 */
summaryRouter.get('/money', async (_req, res) => {
  const { today, month } = istRanges();
  const byCurrency = new Map<string, Figures>();
  const at = (currency: string) => {
    let f = byCurrency.get(currency);
    if (!f) {
      f = Object.fromEntries(FIGURES.map((k) => [k, { amount: 0, count: 0 }])) as Figures;
      byCurrency.set(currency, f);
    }
    return f;
  };
  const set = (currency: unknown, key: (typeof FIGURES)[number], amount: unknown, count: unknown) => {
    at(String(currency))[key] = { amount: Number(amount ?? 0), count: Number(count ?? 0) };
  };

  // Received = bank amount Accounts confirmed on approval (falls back to the reported amount).
  const [received] = await pool.query<RowDataPacket[]>(
    `SELECT o.currency,
       COALESCE(SUM(CASE WHEN v.verified_at >= ? THEN COALESCE(v.amount_received, p.amount) END), 0) AS today,
       COUNT(CASE WHEN v.verified_at >= ? THEN 1 END) AS todayCount,
       COALESCE(SUM(CASE WHEN v.verified_at >= ? THEN COALESCE(v.amount_received, p.amount) END), 0) AS month,
       COUNT(CASE WHEN v.verified_at >= ? THEN 1 END) AS monthCount
     FROM payments p
     JOIN orders o ON o.id = p.order_id
     JOIN payment_verifications v ON v.payment_id = p.id AND v.decision = 'APPROVED'
     WHERE p.status = 'APPROVED' AND o.status <> 'CANCELLED' AND v.verified_at >= ?
     GROUP BY o.currency`,
    [today, today, month, month, month < today ? month : today],
  );
  for (const r of received) {
    set(r.currency, 'receivedToday', r.today, r.todayCount);
    set(r.currency, 'receivedMonth', r.month, r.monthCount);
  }

  const [pending] = await pool.query<RowDataPacket[]>(
    `SELECT o.currency, p.payment_type AS type, COUNT(*) AS n, COALESCE(SUM(p.amount), 0) AS amount
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE p.status = 'PENDING' AND o.status <> 'CANCELLED' GROUP BY o.currency, p.payment_type`,
  );
  for (const r of pending) set(r.currency, r.type === 'ADVANCE' ? 'pendingAdvance' : 'pendingBalance', r.amount, r.n);

  // Still to collect on open orders = total − credit used − received. Split by where the order is.
  const [due] = await pool.query<RowDataPacket[]>(
    `SELECT o.currency,
       COALESCE(SUM(GREATEST(o.total_value - o.credit_applied_amount - o.received_amount, 0)), 0) AS outstanding,
       COUNT(CASE WHEN o.total_value - o.credit_applied_amount - o.received_amount > 0.005 THEN 1 END) AS outstandingOrders,
       COALESCE(SUM(CASE WHEN o.status IN ('DOCUMENTATION_IN_PROGRESS','AWAITING_BALANCE_VERIFICATION','BALANCE_REJECTED')
                         THEN GREATEST(o.total_value - o.credit_applied_amount - o.received_amount, 0) END), 0) AS balanceDue,
       COUNT(CASE WHEN o.status IN ('DOCUMENTATION_IN_PROGRESS','AWAITING_BALANCE_VERIFICATION','BALANCE_REJECTED')
                   AND o.total_value - o.credit_applied_amount - o.received_amount > 0.005 THEN 1 END) AS balanceDueOrders
     FROM orders o
     WHERE o.status NOT IN ('CANCELLED','CLOSED')
     GROUP BY o.currency`,
  );
  for (const r of due) {
    set(r.currency, 'outstanding', r.outstanding, r.outstandingOrders);
    set(r.currency, 'balanceDue', r.balanceDue, r.balanceDueOrders);
  }

  // Drop currencies where every figure is zero; keep the list in the usual order (INR, USD, EUR).
  const order = (c: string) => {
    const i = (CURRENCIES as readonly string[]).indexOf(c);
    return i < 0 ? CURRENCIES.length : i;
  };
  const used = [...byCurrency.entries()]
    .filter(([, f]) => FIGURES.some((k) => f[k].count > 0 || f[k].amount > 0))
    .sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b));
  if (!used.length) used.push([CURRENCIES[0], at(CURRENCIES[0])]);

  res.json({
    byCurrency: used.map(([currency, f]) => ({
      currency,
      ...Object.fromEntries(FIGURES.map((k) => [k, { amount: f[k].amount.toFixed(2), count: f[k].count }])),
    })),
  });
});
