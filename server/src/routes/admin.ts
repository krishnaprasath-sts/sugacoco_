/** MD/Admin: overview, pending actions, cancellations. Read-only apart from cancelling (in orders route). */
import { Router } from 'express';
import type { RowDataPacket } from 'mysql2';
import { PAYABLE, RECEIVED } from '../services/received.js';
import { pool } from '../db/pool.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { stripPricing } from '../services/orders.js';
import { NEXT_TEAM_SQL } from '../services/checks.js';
import { STATUS_OWNER, type OrderStatus } from '../workflow/statuses.js';

export const adminRouter = Router();
adminRouter.use(requireAuth, requirePermission('overview.view'));

adminRouter.get('/summary', async (req, res) => {
  const [statusRows] = await pool.query<RowDataPacket[]>('SELECT status, COUNT(*) AS n FROM orders GROUP BY status');
  const counts = Object.fromEntries(statusRows.map((r) => [r.status, Number(r.n)])) as Partial<Record<OrderStatus, number>>;
  // Who must act next: usually the owner of the status, but some stages wait on another team (see NEXT_TEAM_SQL).
  const [teamRows] = await pool.query<RowDataPacket[]>(
    `SELECT o.status, ${NEXT_TEAM_SQL} AS team, COUNT(*) AS n FROM orders o
     WHERE o.status NOT IN ('CLOSED','CANCELLED') GROUP BY o.status, team`,
  );
  const pendingByDept: Record<string, number> = {};
  for (const r of teamRows) {
    const owner = (r.team as string | null) ?? STATUS_OWNER[r.status as OrderStatus];
    if (owner) pendingByDept[owner] = (pendingByDept[owner] ?? 0) + Number(r.n);
  }
  // Open orders only (not cancelled / closed), same rule as the money cards (/api/summary/money):
  // still to collect per order = amount payable (advance + balance) − received, never below zero.
  const [money] = await pool.query<RowDataPacket[]>(
    `SELECT o.currency,
            COUNT(*) AS orders,
            SUM(o.total_value - o.credit_applied_amount) AS totalValue,
            SUM(LEAST(${RECEIVED}, ${PAYABLE})) AS received,
            SUM(GREATEST(${PAYABLE} - ${RECEIVED}, 0)) AS outstanding
     FROM orders o
     WHERE o.status NOT IN ('CANCELLED','CLOSED')
     GROUP BY o.currency`,
  );
  const [pendingVerification] = await pool.query<RowDataPacket[]>(
    `SELECT p.currency, p.payment_type AS type, COUNT(*) AS n, SUM(p.amount) AS amount
     FROM payments p JOIN orders o ON o.id = p.order_id
     WHERE p.status = 'PENDING' AND o.status <> 'CANCELLED' GROUP BY p.currency, p.payment_type`,
  );
  // Order counts are for everyone with the overview; the money is only for people who may see prices.
  const pricing = req.user!.canViewPricing;
  res.json({
    counts,
    pendingByDept,
    money: !pricing ? [] : money.map((m) => ({
      currency: m.currency,
      orders: Number(m.orders),
      totalValue: Number(m.totalValue).toFixed(2),
      received: Number(m.received).toFixed(2),
      outstanding: Number(m.outstanding).toFixed(2),
    })),
    pendingVerification: !pricing ? [] : pendingVerification.map((p) => ({ ...p, n: Number(p.n), amount: String(p.amount) })),
  });
});

/**
 * Figures for the MD/Admin dashboard: order counts per manufacturing unit and stage, new orders this month
 * and last month, the newest orders and the shipments on the way. `?unit=` narrows the two lists to one unit;
 * the counts always cover every unit (the page adds them up itself). No prices in here.
 */
adminRouter.get('/dashboard', async (req, res) => {
  const unit = typeof req.query.unit === 'string' && req.query.unit.trim() ? req.query.unit.trim().slice(0, 100) : null;
  const unitSql = unit ? 'AND o.manufacturing_unit = ?' : '';
  const unitArg = unit ? [unit] : [];
  const [byUnit] = await pool.query<RowDataPacket[]>(
    'SELECT manufacturing_unit AS unit, status, COUNT(*) AS n FROM orders GROUP BY manufacturing_unit, status',
  );
  const [monthly] = await pool.query<RowDataPacket[]>(
    `SELECT manufacturing_unit AS unit,
            SUM(created_at >= DATE_FORMAT(UTC_DATE(), '%Y-%m-01')) AS thisMonth,
            SUM(created_at < DATE_FORMAT(UTC_DATE(), '%Y-%m-01')) AS lastMonth
     FROM orders
     WHERE status <> 'CANCELLED' AND created_at >= DATE_SUB(DATE_FORMAT(UTC_DATE(), '%Y-%m-01'), INTERVAL 1 MONTH)
     GROUP BY manufacturing_unit`,
  );
  const [recent] = await pool.query<RowDataPacket[]>(
    `SELECT o.id, o.order_no AS orderNo, o.status, o.manufacturing_unit AS unit, o.expected_ready_date AS expectedReadyDate,
            o.created_at AS createdAt, c.company_name AS customerName,
            (SELECT i.product_name FROM order_items i WHERE i.order_id = o.id ORDER BY i.id LIMIT 1) AS product,
            (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS items
     FROM orders o JOIN customers c ON c.id = o.customer_id
     WHERE 1 = 1 ${unitSql} ORDER BY o.id DESC LIMIT 6`,
    unitArg,
  );
  const [transit] = await pool.query<RowDataPacket[]>(
    `SELECT o.id, o.order_no AS orderNo, o.status, o.manufacturing_unit AS unit, c.company_name AS customerName,
            o.destination_port AS destinationPort, o.destination_country AS destinationCountry,
            (SELECT b.vessel_name FROM container_bookings b WHERE b.order_id = o.id AND b.vessel_name IS NOT NULL AND b.vessel_name <> '' ORDER BY b.id LIMIT 1) AS vessel,
            (SELECT b.port_of_loading FROM container_bookings b WHERE b.order_id = o.id AND b.port_of_loading IS NOT NULL AND b.port_of_loading <> '' ORDER BY b.id LIMIT 1) AS portOfLoading,
            (SELECT b.port_of_discharge FROM container_bookings b WHERE b.order_id = o.id AND b.port_of_discharge IS NOT NULL AND b.port_of_discharge <> '' ORDER BY b.id LIMIT 1) AS portOfDischarge,
            (SELECT MAX(b.gate_in_date) FROM container_bookings b WHERE b.order_id = o.id) AS gateInDate,
            (SELECT COUNT(*) FROM container_bookings b WHERE b.order_id = o.id) AS containers
     FROM orders o JOIN customers c ON c.id = o.customer_id
     WHERE o.status IN ('AWAITING_DOCUMENT_RELEASE','AWAITING_DELIVERY') ${unitSql}
     ORDER BY o.status_changed_at DESC LIMIT 5`,
    unitArg,
  );
  res.json({
    byUnit: byUnit.map((r) => ({ unit: r.unit as string | null, status: r.status as OrderStatus, n: Number(r.n) })),
    monthly: monthly.map((r) => ({ unit: r.unit as string | null, thisMonth: Number(r.thisMonth), lastMonth: Number(r.lastMonth) })),
    recent: recent.map((r) => ({ ...r, items: Number(r.items) })),
    transit: transit.map((r) => ({ ...r, containers: Number(r.containers) })),
  });
});

/** Open orders with the department that must act and how long they have waited. */
adminRouter.get('/pending', async (_req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT o.id, o.order_no AS orderNo, o.pi_number AS piNumber, o.status, o.status_changed_at AS statusChangedAt,
            c.company_name AS customerName, TIMESTAMPDIFF(HOUR, o.status_changed_at, NOW()) AS hoursWaiting,
            ${NEXT_TEAM_SQL} AS team
     FROM orders o JOIN customers c ON c.id = o.customer_id
     WHERE o.status NOT IN ('CLOSED','CANCELLED') ORDER BY o.status_changed_at`,
  );
  res.json({
    orders: rows.map(({ team, ...r }) => ({ ...r, hoursWaiting: Number(r.hoursWaiting), owner: team ?? STATUS_OWNER[r.status as OrderStatus] })),
  });
});

adminRouter.get('/cancellations', async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 25));
  const [[count]] = await pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM order_cancellations');
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT oc.id, oc.reason, oc.status_before AS statusBefore, oc.cancelled_at AS cancelledAt, u.name AS cancelledByName,
            o.id AS orderId, o.order_no AS orderNo, o.pi_number AS piNumber, o.currency, o.total_value AS totalValue,
            c.company_name AS customerName
     FROM order_cancellations oc
     JOIN orders o ON o.id = oc.order_id JOIN customers c ON c.id = o.customer_id JOIN users u ON u.id = oc.cancelled_by
     ORDER BY oc.cancelled_at DESC
     LIMIT ? OFFSET ?`,
    [pageSize, (page - 1) * pageSize],
  );
  const cancellations = req.user!.canViewPricing ? rows : rows.map((r) => stripPricing(r, ['totalValue']));
  res.json({ cancellations, total: Number(count.n), page, pageSize });
});
