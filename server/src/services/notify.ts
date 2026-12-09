/** In-app notifications: tell the team that now owns an order, and the Sales person who created it. */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { Permission } from '../auth/permissions.js';
import { parsePermissions, seesPricing } from '../auth/users.js';
import { STATUS_LABEL, STATUS_PERMISSION, type OrderStatus } from '../workflow/statuses.js';

// Sales hears about these even though another team owns the next step.
const TELL_SALES: OrderStatus[] = [
  'AWAITING_QC', // advance approved
  'ADVANCE_REJECTED',
  'BALANCE_REJECTED',
  'READY_FOR_DOCUMENTATION',
  'AWAITING_DOCUMENT_RELEASE', // balance approved
  'AWAITING_DELIVERY', // BL released: Sales follows the shipment until the customer collects it
  'CLOSED',
  'CANCELLED',
];

/**
 * Who in a team hears about an order (AD3, AD4): a unit user only about orders of their unit, and a sales
 * associate (someone who sees only their own orders) only about the orders they registered.
 * Params: the order's unit, the order's creator. Same rule as orderScope() in services/access.ts.
 */
const TEAM_SEES_ORDER = `(u.manufacturing_unit IS NULL OR u.manufacturing_unit = ?)
  AND (u.id = ? OR EXISTS (SELECT 1 FROM role_permissions sp WHERE sp.role_id = u.role_id AND sp.permission IN (
        'orders.view_all', 'overview.view', 'reports.view', 'audit.view', 'payments.verify', 'orders.close', 'credits.manage',
        'qc.work', 'packaging.work', 'documentation.work')))`;

/**
 * A message about an order that is not a status change (QC / packaging update, a step ticked).
 * Goes to everyone whose role has one of `permissions`, and to the Sales person who created the order
 * when `creator` is set. Never to the person who did it. Keep `message` free of amounts.
 */
export async function notifyTeam(
  conn: PoolConnection,
  actorId: number,
  orderId: number,
  opts: { title: string; message?: string | null; permissions: Permission[]; creator?: boolean },
) {
  const [[order]] = await conn.query<RowDataPacket[]>(
    `SELECT o.order_no AS orderNo, o.created_by AS createdBy, o.manufacturing_unit AS unit, c.company_name AS customerName
     FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ?`,
    [orderId],
  );
  if (!order) return;
  const recipients = new Set<number>();
  if (opts.permissions.length) {
    const [team] = await conn.query<RowDataPacket[]>(
      `SELECT u.id FROM users u
       WHERE u.is_active = 1 AND ${TEAM_SEES_ORDER}
         AND EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = u.role_id AND rp.permission IN (?))`,
      [order.unit, order.createdBy, opts.permissions],
    );
    for (const u of team) recipients.add(Number(u.id));
  }
  if (opts.creator) recipients.add(Number(order.createdBy));
  recipients.delete(actorId);
  if (!recipients.size) return;
  const title = `${order.orderNo ?? `Order #${orderId}`}: ${opts.title}`.slice(0, 200);
  const message = [order.customerName, opts.message].filter(Boolean).join(' · ').slice(0, 500);
  const values = [...recipients].map((id) => [id, orderId, title, message, `/orders/${orderId}`]);
  await conn.query('INSERT INTO notifications (user_id, order_id, title, message, link) VALUES ?', [values]);
}

/**
 * Every container has gated in, so the balance payment can be recorded now.
 * The status does not change at this point, so the usual status notification does not fire.
 * Goes to the Sales person who created the order and everyone who records payments; when no balance
 * is due, to Accounts instead, who confirm that before the BL is released.
 */
export async function notifyBalanceDue(conn: PoolConnection, actorId: number, orderId: number) {
  const [[order]] = await conn.query<RowDataPacket[]>('SELECT balance_amount AS balanceAmount FROM orders WHERE id = ?', [orderId]);
  if (!order) return;
  const noBalance = Number(order.balanceAmount) === 0;
  await notifyTeam(conn, actorId, orderId, {
    title: 'All containers gated in',
    message: noBalance ? 'No balance due: confirm it so the BL can be released' : 'Record the balance payment',
    permissions: [noBalance ? 'payments.verify' : 'payments.record'],
    creator: !noBalance,
  });
}

export async function notifyStatusChange(conn: PoolConnection, actorId: number, orderId: number, to: OrderStatus, remarks?: string | null) {
  const [[order]] = await conn.query<RowDataPacket[]>(
    `SELECT o.order_no AS orderNo, o.created_by AS createdBy, o.manufacturing_unit AS unit, c.company_name AS customerName
     FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ?`,
    [orderId],
  );
  if (!order) return;

  // Everyone whose role has the permission for the next step (and who may see this order).
  const next = STATUS_PERMISSION[to];
  const [team] = next
    ? await conn.query<RowDataPacket[]>(
        `SELECT u.id, u.can_view_pricing,
                (SELECT GROUP_CONCAT(rp.permission) FROM role_permissions rp WHERE rp.role_id = u.role_id) AS permissions
         FROM users u
         WHERE u.is_active = 1 AND ${TEAM_SEES_ORDER}
           AND EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = u.role_id AND rp.permission = ?)`,
        [order.unit, order.createdBy, next],
      )
    : [[] as RowDataPacket[]];
  // Remarks can mention amounts, so people who can't see pricing get the short message.
  const recipients = new Map<number, boolean>(
    team.map((u) => [Number(u.id), seesPricing(parsePermissions(u.permissions), u.can_view_pricing)]),
  );
  if (TELL_SALES.includes(to)) recipients.set(Number(order.createdBy), true);
  recipients.delete(actorId); // don't notify people about their own action
  if (!recipients.size) return;

  const title = `${order.orderNo ?? `Order #${orderId}`}: ${STATUS_LABEL[to]}`;
  const full = [order.customerName, remarks].filter(Boolean).join(' · ').slice(0, 500);
  const link = `/orders/${orderId}`;
  const values = [...recipients].map(([id, pricing]) => [id, orderId, title, pricing ? full : order.customerName, link]);
  await conn.query('INSERT INTO notifications (user_id, order_id, title, message, link) VALUES ?', [values]);
}
