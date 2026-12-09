/** Shared "order card" query used by department queues. Never includes pricing. */
import type { RowDataPacket } from 'mysql2';
import { pool } from '../db/pool.js';
import type { OrderStatus } from '../workflow/statuses.js';
import type { AuthUser } from '../auth/users.js';
import { orderScope } from './access.js';

export const ORDER_CARD_SELECT = `
  SELECT o.id, o.order_no AS orderNo, o.pi_number AS piNumber, o.status, o.status_changed_at AS statusChangedAt,
         o.qc_status AS qcStatus, o.packaging_status AS packagingStatus, o.expected_ready_date AS expectedReadyDate,
         o.manufacturing_unit AS manufacturingUnit, c.company_name AS customerName,
         (SELECT GROUP_CONCAT(CONCAT(i.product_name, ' (', TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM i.quantity)), ' ', i.unit, ')')
                              ORDER BY i.sort_order SEPARATOR ', ')
            FROM order_items i WHERE i.order_id = o.id) AS products
  FROM orders o JOIN customers c ON c.id = o.customer_id`;

/** Newest arrival / latest change on top, so an order that just moved in is the first thing the team sees. */
export const NEWEST_FIRST = 'o.status_changed_at DESC, o.id DESC';

/** `user`: only the orders this user may see (their unit, when they work for one). */
export async function ordersInStatuses(statuses: OrderStatus[], orderBy = NEWEST_FIRST, extraSelect = '', user?: AuthUser) {
  const scope = user ? orderScope(user) : { sql: '1 = 1', params: [] };
  const [rows] = await pool.query<RowDataPacket[]>(
    `${ORDER_CARD_SELECT.replace('FROM orders o', `${extraSelect ? `, ${extraSelect}` : ''} FROM orders o`)}
     WHERE o.status IN (${statuses.map(() => '?').join(',')}) AND ${scope.sql}
     ORDER BY ${orderBy}`,
    [...statuses, ...scope.params],
  );
  return rows;
}

/**
 * Orders that left one of `from` for `to` most recently (e.g. QC → Packaging), newest hand-over first.
 * The latest ids come from the history index; the order card is built for those rows only.
 */
export async function recentlyMoved(from: OrderStatus[], to: OrderStatus, limit = 20, user?: AuthUser) {
  const scope = user ? orderScope(user) : { sql: '1 = 1', params: [] };
  const [rows] = await pool.query<RowDataPacket[]>(
    `${ORDER_CARD_SELECT.replace(
      'FROM orders o',
      `FROM (SELECT h.order_id, MAX(h.changed_at) AS movedAt FROM order_status_history h
             WHERE h.from_status IN (${from.map(() => '?').join(',')}) AND h.to_status = ?
             GROUP BY h.order_id ORDER BY movedAt DESC LIMIT ?) pg
       JOIN orders o ON o.id = pg.order_id`,
    )}
     WHERE ${scope.sql}
     ORDER BY pg.movedAt DESC`,
    [...from, to, limit, ...scope.params],
  );
  return rows;
}
