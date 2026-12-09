/**
 * Refund on an order (client change S3 / A2, answer of 2026-12-08):
 * Sales enters the amount → Accounts approves (or rejects) → Accounts confirms the refund was made → Sales closes it.
 * One refund can be open per order at a time. While one is open the order cannot be completed.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { pool, withTransaction } from '../db/pool.js';
import { requireAuth, requirePermission, requirePricing } from '../middleware/auth.js';
import { HttpError } from '../middleware/error.js';
import { parse } from '../middleware/validate.js';
import { audit } from '../services/audit.js';
import { lockOrder } from '../services/workflow.js';
import { notifyTeam } from '../services/notify.js';
import { getOrderDetail } from '../services/orders.js';
import { assertOrderVisible, orderScope } from '../services/access.js';
import { OPEN_REFUND, REFUND_SELECT, type RefundStatus } from '../services/refunds.js';
import { toDecimal } from '../lib/money.js';
import { amount, optionalDate } from '../lib/validation.js';

export const refundsRouter = Router();

const SALES = ['orders.create', 'payments.record'] as const;
const FINANCE = ['credits.manage', 'payments.verify'] as const;
const idParam = z.coerce.number().int().positive();
const text = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

/** Sales asks for a refund on an order. */
refundsRouter.post('/orders/:id/refunds', requireAuth, requirePermission(...SALES), requirePricing, async (req, res) => {
  const orderId = parse(idParam, req.params.id);
  const body = parse(
    z.object({
      amount: amount('Enter the refund amount'),
      reason: z.string({ error: 'Give the reason for the refund' }).trim().min(3, 'Give the reason for the refund').max(2000),
    }),
    req.body,
  );
  await withTransaction(async (conn) => {
    await lockOrder(conn, orderId);
    const [[o]] = await conn.query<RowDataPacket[]>('SELECT currency, received_amount AS received FROM orders WHERE id = ?', [orderId]);
    const [[open]] = await conn.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM order_refunds WHERE order_id = ? AND status IN (?)', [orderId, OPEN_REFUND]);
    if (open.n > 0) throw new HttpError(409, 'A refund is already open on this order');
    const [[paid]] = await conn.query<RowDataPacket[]>(
      `SELECT COALESCE(SUM(amount), 0) AS n FROM order_refunds WHERE order_id = ? AND status IN ('REFUNDED', 'CLOSED')`,
      [orderId],
    );
    const refundable = Number(o.received) - Number(paid.n);
    if (body.amount > refundable + 0.005) {
      throw new HttpError(400, 'Please check the highlighted fields', {
        fields: { amount: refundable > 0 ? `Cannot be more than what was received on this order (${refundable.toFixed(2)} ${o.currency})` : 'No payment has been received on this order yet' },
      });
    }
    const [r] = await conn.query<ResultSetHeader>(
      'INSERT INTO order_refunds (order_id, amount, currency, reason, requested_by) VALUES (?, ?, ?, ?, ?)',
      [orderId, toDecimal(body.amount), o.currency, body.reason, req.user!.id],
    );
    await audit(req, { action: 'REFUND_REQUESTED', entityType: 'refund', entityId: r.insertId, orderId, changes: body }, conn);
    // No amount in the notification: it can reach people who do not see prices.
    await notifyTeam(conn, req.user!.id, orderId, { title: 'Refund requested', message: 'Open the order to approve or reject it', permissions: [...FINANCE] });
  });
  res.status(201).json(await getOrderDetail(orderId, req.user!));
});

/** The refund with its order locked. The order is read outside the transaction first (see orderOf in documentation.ts). */
async function lockRefund(conn: PoolConnection, req: Parameters<typeof audit>[0], refundId: number, expected: RefundStatus) {
  const [[peek]] = await pool.query<RowDataPacket[]>('SELECT order_id AS orderId FROM order_refunds WHERE id = ?', [refundId]);
  if (!peek) throw new HttpError(404, 'Refund not found');
  await assertOrderVisible(req.user!, peek.orderId);
  await lockOrder(conn, peek.orderId);
  const [[refund]] = await conn.query<RowDataPacket[]>('SELECT id, order_id AS orderId, amount, currency, status FROM order_refunds WHERE id = ? FOR UPDATE', [refundId]);
  if (refund.status !== expected) throw new HttpError(409, 'This refund has already moved on. Reload the order.');
  return refund as RowDataPacket & { orderId: number };
}

/** Accounts approves or rejects the request. */
refundsRouter.post('/refunds/:id/decide', requireAuth, requirePermission(...FINANCE), requirePricing, async (req, res) => {
  const id = parse(idParam, req.params.id);
  const body = parse(z.object({ decision: z.enum(['APPROVED', 'REJECTED'], { error: 'Choose approve or reject' }), remarks: text(2000) }), req.body);
  if (body.decision === 'REJECTED' && !body.remarks) {
    throw new HttpError(400, 'Please check the highlighted fields', { fields: { remarks: 'Give the reason so Sales can tell the customer' } });
  }
  const orderId = await withTransaction(async (conn) => {
    const refund = await lockRefund(conn, req, id, 'REQUESTED');
    await conn.query('UPDATE order_refunds SET status = ?, decided_by = ?, decided_at = NOW(), decision_remarks = ? WHERE id = ?', [
      body.decision, req.user!.id, body.remarks, id,
    ]);
    await audit(req, { action: `REFUND_${body.decision}`, entityType: 'refund', entityId: id, orderId: refund.orderId, changes: { amount: refund.amount, ...body } }, conn);
    await notifyTeam(conn, req.user!.id, refund.orderId, {
      title: body.decision === 'APPROVED' ? 'Refund approved by Accounts' : 'Refund rejected by Accounts',
      message: body.decision === 'APPROVED' ? 'Accounts will confirm once the money is paid back' : 'Open the order to see the reason',
      permissions: [],
      creator: true,
    });
    return refund.orderId;
  });
  res.json(await getOrderDetail(orderId, req.user!));
});

/** Accounts confirms the money was paid back to the customer. */
refundsRouter.post('/refunds/:id/refunded', requireAuth, requirePermission(...FINANCE), requirePricing, async (req, res) => {
  const id = parse(idParam, req.params.id);
  const body = parse(z.object({ refundedOn: optionalDate, reference: text(100) }), req.body);
  if (!body.refundedOn) throw new HttpError(400, 'Please check the highlighted fields', { fields: { refundedOn: 'Enter the date the refund was paid' } });
  const orderId = await withTransaction(async (conn) => {
    const refund = await lockRefund(conn, req, id, 'APPROVED');
    await conn.query(`UPDATE order_refunds SET status = 'REFUNDED', refunded_on = ?, refund_reference = ?, refunded_by = ?, refunded_at = NOW() WHERE id = ?`, [
      body.refundedOn, body.reference, req.user!.id, id,
    ]);
    await audit(req, { action: 'REFUND_PAID', entityType: 'refund', entityId: id, orderId: refund.orderId, changes: { amount: refund.amount, ...body } }, conn);
    await notifyTeam(conn, req.user!.id, refund.orderId, { title: 'Refund paid to the customer', message: 'Close the refund on the order', permissions: [], creator: true });
    return refund.orderId;
  });
  res.json(await getOrderDetail(orderId, req.user!));
});

/** Sales closes the refund once Accounts has confirmed it. */
refundsRouter.post('/refunds/:id/close', requireAuth, requirePermission(...SALES), requirePricing, async (req, res) => {
  const id = parse(idParam, req.params.id);
  const orderId = await withTransaction(async (conn) => {
    const refund = await lockRefund(conn, req, id, 'REFUNDED');
    await conn.query(`UPDATE order_refunds SET status = 'CLOSED', closed_by = ?, closed_at = NOW() WHERE id = ?`, [req.user!.id, id]);
    await audit(req, { action: 'REFUND_CLOSED', entityType: 'refund', entityId: id, orderId: refund.orderId, changes: { amount: refund.amount } }, conn);
    return refund.orderId;
  });
  res.json(await getOrderDetail(orderId, req.user!));
});

/** Refunds that need someone, for the Accounts and Sales lists. An associate sees those of their own orders. */
refundsRouter.get('/refunds', requireAuth, requirePermission(...SALES, ...FINANCE), requirePricing, async (req, res) => {
  const scope = orderScope(req.user!);
  const [rows] = await pool.query<RowDataPacket[]>(
    `${REFUND_SELECT.replace('FROM order_refunds r', `, o.order_no AS orderNo, c.company_name AS customerName
       FROM order_refunds r JOIN orders o ON o.id = r.order_id JOIN customers c ON c.id = o.customer_id`)}
     WHERE ${scope.sql} ORDER BY FIELD(r.status, 'REQUESTED', 'APPROVED', 'REFUNDED', 'REJECTED', 'CLOSED'), r.id DESC LIMIT 200`,
    scope.params,
  );
  res.json({ refunds: rows });
});
