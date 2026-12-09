/** Refund requests of one order, newest first. Money: load only for people who may see prices. */
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';

export const REFUND_STATUSES = ['REQUESTED', 'APPROVED', 'REJECTED', 'REFUNDED', 'CLOSED'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];
/** A refund that still needs someone: an order cannot be completed while one is open. */
export const OPEN_REFUND: RefundStatus[] = ['REQUESTED', 'APPROVED', 'REFUNDED'];

export const REFUND_SELECT = `
  SELECT r.id, r.order_id AS orderId, r.amount, r.currency, r.reason, r.status,
         ru.name AS requestedByName, r.requested_at AS requestedAt,
         du.name AS decidedByName, r.decided_at AS decidedAt, r.decision_remarks AS decisionRemarks,
         r.refunded_on AS refundedOn, r.refund_reference AS refundReference, fu.name AS refundedByName, r.refunded_at AS refundedAt,
         cu.name AS closedByName, r.closed_at AS closedAt
  FROM order_refunds r
  JOIN users ru ON ru.id = r.requested_by
  LEFT JOIN users du ON du.id = r.decided_by
  LEFT JOIN users fu ON fu.id = r.refunded_by
  LEFT JOIN users cu ON cu.id = r.closed_by`;

export async function refundsOf(db: Pool | PoolConnection, orderId: number) {
  const [rows] = await db.query<RowDataPacket[]>(`${REFUND_SELECT} WHERE r.order_id = ? ORDER BY r.id DESC`, [orderId]);
  return rows;
}
