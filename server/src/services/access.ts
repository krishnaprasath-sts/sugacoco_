/**
 * Which orders and customers a user may see (client rules AD3 / AD4 of 2026-12-08):
 *  - A sales associate sees only the orders they registered and their own customers.
 *  - A user with a manufacturing unit (e.g. Thailand QC) sees only the orders of that unit.
 *  - Everyone else (Accounts, Documentation, MD/Admin …) sees every order.
 * Every list adds orderScope() to its WHERE; everything addressed by order id goes through orderAccess.
 */
import type { Request, RequestHandler } from 'express';
import type { RowDataPacket } from 'mysql2';
import { pool } from '../db/pool.js';
import type { Permission } from '../auth/permissions.js';
import { can, type AuthUser } from '../auth/users.js';
import { HttpError } from '../middleware/error.js';
import { sessionUser } from '../middleware/auth.js';

/** Work that needs every order of the company (of the user's unit, when they have one). */
const SEES_ALL_ORDERS: Permission[] = [
  'orders.view_all', 'overview.view', 'reports.view', 'audit.view',
  'payments.verify', 'orders.close', 'credits.manage',
  'qc.work', 'packaging.work', 'documentation.work',
];

/** True for a sales associate: only their own orders and customers. */
export function ownOnly(user: Pick<AuthUser, 'permissions'>) {
  return !can(user, ...SEES_ALL_ORDERS);
}

type Scope = { sql: string; params: unknown[] };

/** SQL condition (always something, "1 = 1" when unrestricted) limiting orders `alias` to what the user may see. */
export function orderScope(user: AuthUser, alias = 'o'): Scope {
  const parts: string[] = [];
  const params: unknown[] = [];
  if (ownOnly(user)) {
    parts.push(`${alias}.created_by = ?`);
    params.push(user.id);
  }
  if (user.manufacturingUnit) {
    parts.push(`${alias}.manufacturing_unit = ?`);
    params.push(user.manufacturingUnit);
  }
  return { sql: parts.length ? parts.join(' AND ') : '1 = 1', params };
}

/** Customers: an associate sees the ones they added and the ones they have an order for. */
export function customerScope(user: AuthUser, alias = 'c'): Scope {
  if (!ownOnly(user)) return { sql: '1 = 1', params: [] };
  return {
    sql: `(${alias}.created_by = ? OR EXISTS (SELECT 1 FROM orders so WHERE so.customer_id = ${alias}.id AND so.created_by = ?))`,
    params: [user.id, user.id],
  };
}

/** Same 404 for "missing" and "not yours", so order ids cannot be probed. */
export async function assertOrderVisible(user: AuthUser, orderId: number) {
  const scope = orderScope(user);
  const [[row]] = await pool.query<RowDataPacket[]>(`SELECT o.id FROM orders o WHERE o.id = ? AND ${scope.sql}`, [orderId, ...scope.params]);
  if (!row) throw new HttpError(404, 'Order not found');
}

export async function assertCustomerVisible(user: AuthUser, customerId: number) {
  const scope = customerScope(user);
  const [[row]] = await pool.query<RowDataPacket[]>(`SELECT c.id FROM customers c WHERE c.id = ? AND ${scope.sql}`, [customerId, ...scope.params]);
  if (!row) throw new HttpError(404, 'Customer not found');
}

// /api/orders/12, /api/orders/12/payments, /api/documentation/orders/12/containers, /api/orders/12/pdf/pi …
const ORDER_URL = /^\/(?:[a-z-]+\/)?orders\/(\d+)(?:\/|$)/;

/**
 * Mounted on /api before the routers: any request that names an order by id is refused (404) when the
 * signed-in user may not see that order. The routers still do their own login and permission checks.
 */
export const orderAccess: RequestHandler = async (req: Request, _res, next) => {
  const match = ORDER_URL.exec(req.path);
  if (!match) return next();
  const user = req.user ?? (await sessionUser(req));
  if (!user) return next(); // not signed in: the router answers 401
  req.user = user;
  await assertOrderVisible(user, Number(match[1]));
  next();
};
