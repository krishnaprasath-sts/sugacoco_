/** Orders / PI. Every role can view (pricing hidden where needed); Sales creates and edits early-stage orders. */
import { Router } from 'express';
import { z } from 'zod';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { pool, withTransaction } from '../db/pool.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { can } from '../auth/users.js';
import { HttpError } from '../middleware/error.js';
import { parse } from '../middleware/validate.js';
import { audit, diff } from '../services/audit.js';
import { getOrderDetail, getOrderRow, parseList, salesCanEdit, stripPricing } from '../services/orders.js';
import { assertEditable, changeStatus, lockOrder, recordStatus } from '../services/workflow.js';
import { CURRENCIES, lineTotal, moneyText, round2, sum, toDecimal } from '../lib/money.js';
import { ORDER_STATUSES, type OrderStatus } from '../workflow/statuses.js';
import { amount, optionalDate, quantity, requiredDate, unitPrice } from '../lib/validation.js';
import { availableCredit } from '../services/credit.js';
import { CHECK_KEYS, setCheck } from '../services/checks.js';
import { notifyTeam } from '../services/notify.js';
import { activeOptions, freightIncluded, resolveOptions } from './options.js';
import { assertCustomerVisible, assertOrderVisible, orderScope, ownOnly } from '../services/access.js';
import { allContainersGatedIn } from '../services/orders.js';

export const ordersRouter = Router();
ordersRouter.use(requireAuth);

// ───────────── Validation ─────────────

const dateStr = requiredDate();
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));
const positive = (msg: string) => amount(msg);

const itemSchema = z.object({
  productId: z.coerce.number().int().positive().optional().nullable(),
  productName: z.string({ error: 'Enter the product' }).trim().min(1, 'Enter the product').max(200),
  hsnCode: optionalText(20),
  specification: optionalText(5000),
  quantity: quantity('Enter a quantity above 0'),
  unit: z.string().trim().min(1).max(100).default('MT'),
  quantityMt: z.coerce.number().nonnegative().max(1e9).optional().nullable(),
  unitPrice: unitPrice('Enter the unit price'),
});

const advancePaymentSchema = z.object({
  amount: positive('Enter the amount received'),
  paymentDate: optionalDate,
  bankReference: optionalText(100),
  payerBank: optionalText(150),
  remarks: optionalText(2000),
});

const orderSchema = z.object({
  customerId: z.coerce.number({ error: 'Choose a customer' }).int().positive('Choose a customer'),
  piNumber: z.string({ error: 'Enter the PI number' }).trim().min(1, 'Enter the PI number').max(60),
  piDate: dateStr,
  currency: z.enum(CURRENCIES, { error: 'Choose a currency' }).default('INR'),
  items: z.array(itemSchema, { error: 'Add at least one product' }).min(1, 'Add at least one product').max(50),
  /** Freight added to the order total. */
  shippingCharge: amount('Enter the shipping charge', { allowZero: true }).optional().nullable(),
  /**
   * Amounts payable. Neither is required and they do not have to add up to the total (change request A2/A3):
   * no advance entered = 0, no balance entered = total − advance − credit used.
   */
  advanceAmount: amount('Enter the advance amount', { allowZero: true }).optional().nullable(),
  balanceAmount: amount('Enter the balance amount', { allowZero: true }).optional().nullable(),
  paymentTerms: optionalText(5000),
  incoterm: optionalText(100),
  manufacturingUnit: optionalText(100),
  destinationCountry: optionalText(100),
  destinationPort: optionalText(120),
  remarks: optionalText(5000),
  /** Instructions for production: shown to QC and Packaging. */
  preProductionRemarks: optionalText(5000),
  packagingTypes: z.array(z.string().trim().min(1).max(100)).max(30).optional().default([]),
  /** Containers of the whole order (S2). */
  containersTotal: z.coerce.number({ error: 'Enter the number of containers' }).int('Enter a whole number').min(1, 'Enter the number of containers').max(999, 'Too many').optional().nullable(),
  /** Containers going in this shipment. Left out = all that are still open. Fewer = the rest goes in a later shipment. */
  shipmentContainers: z.coerce.number({ error: 'Enter the number of containers' }).int('Enter a whole number').min(1, 'At least 1').max(999, 'Too many').optional().nullable(),
  /** Registering the next shipment of an existing order: the id of any shipment of that order. */
  shipmentOf: z.coerce.number().int().positive().optional().nullable(),
});
type OrderInput = z.infer<typeof orderSchema>;

/** Shipping and Production section (S6): nothing in it is optional. */
function assertShippingSection(input: OrderInput, opts: { needsTotal: boolean }) {
  const fields: Record<string, string> = {};
  if (!input.incoterm) fields.incoterm = 'Choose the incoterm';
  if (!input.manufacturingUnit) fields.manufacturingUnit = 'Choose the manufacturing unit';
  if (!input.destinationCountry) fields.destinationCountry = 'Enter the destination country';
  if (!input.destinationPort) fields.destinationPort = 'Enter the destination port';
  if (!input.packagingTypes.length) fields.packagingTypes = 'Tick at least one packaging method';
  if (opts.needsTotal && !input.containersTotal) fields.containersTotal = 'Enter the number of containers';
  if (!input.preProductionRemarks) fields.preProductionRemarks = 'Enter the pre-production remarks';
  if (Object.keys(fields).length) throw new HttpError(400, 'Please check the highlighted fields', { fields });
}

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').filter((s): s is OrderStatus => (ORDER_STATUSES as readonly string[]).includes(s)) : [])),
  mine: z
    .enum(['1', '0', 'true', 'false'])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  customerId: z.coerce.number().int().positive().optional(),
  /** MD/Admin: the orders of one sales associate, or of one manufacturing unit (AD1, AD2). */
  createdBy: z.coerce.number().int().positive().optional(),
  unit: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const idParam = z.coerce.number().int().positive();

// ───────────── Calculation ─────────────

/** Share of the total an advance is, for display ("Advance (30%)"). */
const percentOf = (part: number, total: number) => (total > 0 ? Math.min(100, round2((part / total) * 100)) : 0);

/** Totals from items + shipping charge. Advance and balance are whatever was entered (see orderSchema). */
function calculate(input: OrderInput, creditApplied = 0) {
  // Round to the DB column precision first, so the stored line total matches the stored qty × price.
  const items = input.items.map((i, idx) => {
    const quantity = Math.round(i.quantity * 1000) / 1000;
    const unitPrice = Math.round(i.unitPrice * 10000) / 10000;
    return { ...i, quantity, unitPrice, lineTotal: lineTotal(quantity, unitPrice), sortOrder: idx };
  });
  const shipping = round2(input.shippingCharge ?? 0);
  const total = round2(sum(items.map((i) => i.lineTotal)) + shipping);
  const advance = round2(input.advanceAmount ?? 0);
  // Verified customer credit used on this order reduces the balance.
  const balance = round2(input.balanceAmount ?? Math.max(0, total - advance - creditApplied));
  return { items, shipping, total, advance, balance, advancePercent: percentOf(advance, total) };
}

/** Dropdown values must come from the MD/Admin lists. `keep` = what the order already has. */
async function resolveLists(input: OrderInput, keep: { incoterm?: string | null; manufacturingUnit?: string | null; packagingTypes?: string[]; units?: string[] } = {}) {
  for (const item of input.items) item.unit = (await resolveOptions("QUANTITY_UNIT", [item.unit], `items.${input.items.indexOf(item)}.unit`, keep.units ?? []))[0];
  const one = async (key: 'INCOTERM' | 'MANUFACTURING_UNIT', field: 'incoterm' | 'manufacturingUnit') => {
    const value = input[field];
    if (!value) return;
    input[field] = (await resolveOptions(key, [value], field, keep[field] ? [keep[field] as string] : []))[0];
  };
  await one('INCOTERM', 'incoterm');
  await one('MANUFACTURING_UNIT', 'manufacturingUnit');
  input.packagingTypes = await resolveOptions('PACKAGING_TYPE', input.packagingTypes, 'packagingTypes', keep.packagingTypes ?? []);
}
const listJson = (values: string[]) => (values.length ? JSON.stringify(values) : null);

/**
 * Each product must come from the MD/Admin product list. Links the line to the product and uses the list's
 * spelling. `keep` = names already on the order being edited, so an old or hidden product can stay.
 */
async function resolveProducts(input: OrderInput, keep: string[] = []) {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT id, name, is_active FROM products');
  const norm = (n: string) => n.replace(/\s+/g, ' ').trim().toLowerCase();
  const byName = new Map(rows.map((r) => [norm(String(r.name)), r]));
  const kept = new Set(keep.map(norm));
  const fields: Record<string, string> = {};
  input.items.forEach((item, idx) => {
    const key = norm(item.productName);
    const p = byName.get(key);
    if (p && (p.is_active === 1 || kept.has(key))) {
      item.productId = p.id;
      item.productName = p.name;
    } else if (kept.has(key)) {
      item.productId = null;
    } else {
      fields[`items.${idx}.productName`] = p ? 'This product is no longer sold. Choose another one.' : 'Choose a product from the list';
    }
  });
  if (Object.keys(fields).length) throw new HttpError(400, 'Please check the highlighted fields', { fields });
}

async function assertCustomer(req: { user?: Express.Request['user'] }, customerId: number) {
  const [[c]] = await pool.query<RowDataPacket[]>('SELECT id FROM customers WHERE id = ? AND is_active = 1', [customerId]);
  // An associate can only pick their own customers.
  const visible = c ? await assertCustomerVisible(req.user!, customerId).then(() => true, () => false) : false;
  if (!visible) throw new HttpError(400, 'Please check the highlighted fields', { fields: { customerId: 'Customer not found' } });
}

// ───────────── Part shipments ─────────────

type ShipmentRow = RowDataPacket & {
  id: number; orderNo: string; customerId: number; piNumber: string; currency: string;
  total: number | null; containers: number | null; shipmentNo: number; status: OrderStatus;
};

/** Locks every shipment of the order `orderId` belongs to. Shipment 1 comes first. */
async function lockShipments(conn: PoolConnection, orderId: number) {
  const [[row]] = await conn.query<RowDataPacket[]>('SELECT COALESCE(shipment_group_id, id) AS groupId FROM orders WHERE id = ?', [orderId]);
  if (!row) throw new HttpError(404, 'Order not found');
  const [rows] = await conn.query<ShipmentRow[]>(
    `SELECT id, order_no AS orderNo, customer_id AS customerId, pi_number AS piNumber, currency, containers_total AS total,
            shipment_containers AS containers, shipment_no AS shipmentNo, status
     FROM orders WHERE COALESCE(shipment_group_id, id) = ? ORDER BY shipment_no, id FOR UPDATE`,
    [row.groupId],
  );
  return { groupId: Number(row.groupId), rows };
}

/** Containers already planned in the other shipments of the group (cancelled shipments do not count). */
const plannedElsewhere = (rows: ShipmentRow[], exceptId?: number) =>
  rows.filter((r) => r.id !== exceptId && r.status !== 'CANCELLED').reduce((n, r) => n + Number(r.containers ?? 0), 0);

const containerFieldError = (field: 'containersTotal' | 'shipmentContainers', message: string) =>
  new HttpError(400, 'Please check the highlighted fields', { fields: { [field]: message } });

async function insertItems(conn: PoolConnection, orderId: number, items: ReturnType<typeof calculate>['items']) {
  for (const i of items) {
    await conn.query(
      `INSERT INTO order_items (order_id, product_id, product_name, hsn_code, specification, quantity, unit, quantity_mt,
                                unit_price, line_total, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [orderId, i.productId ?? null, i.productName, i.hsnCode, i.specification, i.quantity, i.unit, i.quantityMt ?? null, i.unitPrice, toDecimal(i.lineTotal), i.sortOrder],
    );
  }
}

const duplicatePi = () =>
  new HttpError(409, 'This PI number already exists', { fields: { piNumber: 'This PI number already exists' } });
const isDuplicate = (err: unknown) => (err as { code?: string })?.code === 'ER_DUP_ENTRY';

// ───────────── Routes ─────────────

/** For the All Orders filters (AD1, AD2): who registers orders, and the units. */
ordersRouter.get('/filters', async (req, res) => {
  if (ownOnly(req.user!)) return res.json({ associates: [], units: [] });
  const [associates] = await pool.query<RowDataPacket[]>(
    'SELECT u.id, u.name FROM users u WHERE EXISTS (SELECT 1 FROM orders o WHERE o.created_by = u.id) ORDER BY u.name',
  );
  res.json({ associates, units: req.user!.manufacturingUnit ? [req.user!.manufacturingUnit] : await activeOptions(pool, 'MANUFACTURING_UNIT') });
});

ordersRouter.get('/', async (req, res) => {
  const { q, status, mine, customerId, createdBy, unit, page, pageSize } = parse(listQuery, req.query);
  // Own orders only for an associate, own unit only for a unit user (services/access.ts).
  const scope = orderScope(req.user!);
  const where: string[] = [scope.sql];
  const params: unknown[] = [...scope.params];
  if (createdBy) {
    where.push('o.created_by = ?');
    params.push(createdBy);
  }
  if (unit) {
    where.push('o.manufacturing_unit = ?');
    params.push(unit);
  }
  if (q) {
    // Customer names are matched once in the (small) customers table, so the orders scan stays on one index.
    where.push('(o.order_no LIKE ? OR o.pi_number LIKE ? OR o.customer_id IN (SELECT cs.id FROM customers cs WHERE cs.company_name LIKE ?))');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (status.length) {
    where.push(`o.status IN (${status.map(() => '?').join(',')})`);
    params.push(...status);
  }
  if (mine) {
    where.push('o.created_by = ?');
    params.push(req.user!.id);
  }
  if (customerId) {
    where.push('o.customer_id = ?');
    params.push(customerId);
  }
  const whereSql = `WHERE ${where.join(' AND ')}`;

  // Every order has a customer and a creator, so the count needs only the orders table.
  const [[count]] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM orders o ${whereSql}`, params);
  // Find the page's ids on the orders indexes first, then load names for just those rows.
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT o.id, o.order_no AS orderNo, o.pi_number AS piNumber, o.pi_date AS piDate, o.currency,
            o.total_value AS totalValue, o.status, o.status_changed_at AS statusChangedAt,
            o.qc_status AS qcStatus, o.packaging_status AS packagingStatus, o.expected_ready_date AS expectedReadyDate,
            o.manufacturing_unit AS manufacturingUnit, o.shipment_no AS shipmentNo, o.shipment_containers AS shipmentContainers,
            o.containers_total AS containersTotal,
            c.id AS customerId, c.company_name AS customerName, u.name AS createdByName, o.created_at AS createdAt
     FROM (SELECT o.id FROM orders o ${whereSql} ORDER BY o.status_changed_at DESC, o.id DESC LIMIT ? OFFSET ?) pg
     JOIN orders o ON o.id = pg.id
     JOIN customers c ON c.id = o.customer_id JOIN users u ON u.id = o.created_by
     ORDER BY o.status_changed_at DESC, o.id DESC`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  const orders = req.user!.canViewPricing ? rows : rows.map((r) => stripPricing(r, ['totalValue']));
  res.json({ orders, total: count.total, page, pageSize });
});

/** Count of orders per status (for dashboards). */
ordersRouter.get('/summary', async (req, res) => {
  const mine = req.query.mine === '1';
  const scope = orderScope(req.user!);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT o.status, COUNT(*) AS count FROM orders o WHERE ${scope.sql} ${mine ? 'AND o.created_by = ?' : ''} GROUP BY o.status`,
    mine ? [...scope.params, req.user!.id] : scope.params,
  );
  res.json({ counts: Object.fromEntries(rows.map((r) => [r.status, Number(r.count)])) });
});

ordersRouter.get('/:id', async (req, res) => {
  res.json(await getOrderDetail(parse(idParam, req.params.id), req.user!));
});

ordersRouter.post('/', requirePermission('orders.create'), async (req, res) => {
  const input = parse(orderSchema, req.body);
  const advancePayment = req.body?.advancePayment ? parse(advancePaymentSchema, req.body.advancePayment) : null;
  // The next shipment of an order the user may see (their own, for an associate).
  if (input.shipmentOf) await assertOrderVisible(req.user!, input.shipmentOf);
  assertShippingSection(input, { needsTotal: !input.shipmentOf });
  await assertCustomer(req, input.customerId);
  await resolveProducts(input);
  await resolveLists(input);
  // A unit user registers orders for their own unit only.
  if (req.user!.manufacturingUnit && input.manufacturingUnit !== req.user!.manufacturingUnit) {
    throw new HttpError(400, 'Please check the highlighted fields', { fields: { manufacturingUnit: `You work for ${req.user!.manufacturingUnit}` } });
  }
  // CIF, DAP, DDP: sea freight is included, so a shipping charge can be entered (optional). FOB has none.
  const freight = await freightIncluded(pool, input.incoterm);
  if (!freight) input.shippingCharge = null;

  try {
    const id = await withTransaction(async (conn) => {
      // Shipment 1 of a new order, or shipment n of an existing one (same customer, PI and currency).
      let shipment: { groupId: number | null; no: number; total: number; containers: number; rootNo: string | null } = {
        groupId: null, no: 1, total: input.containersTotal ?? 1, containers: input.shipmentContainers ?? input.containersTotal ?? 1, rootNo: null,
      };
      if (input.shipmentOf) {
        const { groupId, rows } = await lockShipments(conn, input.shipmentOf);
        const root = rows[0];
        if (root.status === 'CANCELLED' && rows.every((r) => r.status === 'CANCELLED')) throw new HttpError(409, 'This order is cancelled');
        const total = Number(root.total ?? input.containersTotal ?? 0);
        if (!total) throw containerFieldError('containersTotal', 'Enter the number of containers of the whole order');
        const left = total - plannedElsewhere(rows);
        if (left <= 0) throw new HttpError(409, 'Every container of this order is already in a shipment');
        const containers = input.shipmentContainers ?? left;
        if (containers > left) throw containerFieldError('shipmentContainers', `Only ${left} container${left === 1 ? ' is' : 's are'} left on this order`);
        input.customerId = root.customerId;
        input.piNumber = root.piNumber;
        input.currency = root.currency as OrderInput['currency'];
        // An older order without a container count gets it now.
        if (!root.total) await conn.query('UPDATE orders SET containers_total = ?, updated_at = updated_at WHERE COALESCE(shipment_group_id, id) = ?', [total, groupId]);
        shipment = { groupId, no: Math.max(...rows.map((r) => r.shipmentNo)) + 1, total, containers, rootNo: root.orderNo };
      } else if (shipment.containers > shipment.total) {
        throw containerFieldError('shipmentContainers', 'Cannot be more than the containers of the whole order');
      }
      const calc = calculate(input);

      const [result] = await conn.query<ResultSetHeader>(
        `INSERT INTO orders (customer_id, pi_number, pi_date, currency, total_value, shipping_charge, advance_percent, advance_amount,
                             balance_amount, payment_terms, incoterm, freight_included, manufacturing_unit, destination_country, destination_port,
                             remarks, pre_production_remarks, packaging_types, containers_total, shipment_containers, shipment_group_id, shipment_no,
                             status, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AWAITING_ADVANCE_VERIFICATION', ?)`,
        [input.customerId, input.piNumber, input.piDate, input.currency, toDecimal(calc.total), toDecimal(calc.shipping), calc.advancePercent,
         toDecimal(calc.advance), toDecimal(calc.balance), input.paymentTerms, input.incoterm, freight ? 1 : 0, input.manufacturingUnit,
         input.destinationCountry, input.destinationPort, input.remarks, input.preProductionRemarks, listJson(input.packagingTypes),
         shipment.total, shipment.containers, shipment.groupId, shipment.no, req.user!.id],
      );
      const orderId = result.insertId;
      const orderNo = shipment.rootNo ? `${shipment.rootNo}-S${shipment.no}` : `SC-${new Date().getUTCFullYear()}-${String(orderId).padStart(5, '0')}`;
      await conn.query('UPDATE orders SET order_no = ?, shipment_group_id = COALESCE(shipment_group_id, id) WHERE id = ?', [orderNo, orderId]);
      await insertItems(conn, orderId, calc.items);
      // Every order starts with the standard pre-shipment document checklist; Documentation can change it per order.
      const documents = await activeOptions(conn, 'SHIPMENT_DOCUMENT');
      if (documents.length) {
        await conn.query('INSERT INTO order_document_checklist (order_id, label, sort_order) VALUES ?', [documents.map((label, i) => [orderId, label, i + 1])]);
      }

      let paymentId: number | null = null;
      if (advancePayment) {
        const [p] = await conn.query<ResultSetHeader>(
          `INSERT INTO payments (order_id, payment_type, amount, currency, payment_date, bank_reference, payer_bank, remarks, recorded_by)
           VALUES (?, 'ADVANCE', ?, ?, ?, ?, ?, ?, ?)`,
          [orderId, toDecimal(advancePayment.amount), input.currency, advancePayment.paymentDate ?? null,
           advancePayment.bankReference, advancePayment.payerBank, advancePayment.remarks, req.user!.id],
        );
        paymentId = p.insertId;
      }

      await audit(req, {
        action: 'ORDER_CREATED', entityType: 'order', entityId: orderId, orderId,
        changes: { orderNo, ...input, shipmentNo: shipment.no, totalValue: calc.total, shippingCharge: calc.shipping, advanceAmount: calc.advance, balanceAmount: calc.balance, advancePayment },
      }, conn);
      await recordStatus(conn, req, orderId, null, 'AWAITING_ADVANCE_VERIFICATION', shipment.no > 1 ? `Shipment ${shipment.no} registered and sent to Accounts` : 'Order registered and sent to Accounts');
      return { orderId, paymentId };
    });
    res.status(201).json({ id: id.orderId, advancePaymentId: id.paymentId });
  } catch (err) {
    if (isDuplicate(err)) throw duplicatePi();
    throw err;
  }
});

ordersRouter.patch('/:id', requirePermission('orders.create'), async (req, res) => {
  const id = parse(idParam, req.params.id);
  const input = parse(orderSchema, req.body);
  const before = await getOrderRow(id);
  assertShippingSection(input, { needsTotal: before.shipmentNo === 1 });
  await assertCustomer(req, input.customerId);
  const [oldItems] = await pool.query<RowDataPacket[]>('SELECT product_name, unit FROM order_items WHERE order_id = ?', [id]);
  await resolveProducts(input, oldItems.map((r) => String(r.product_name)));
  await resolveLists(input, {
    incoterm: before.incoterm, manufacturingUnit: before.manufacturingUnit, packagingTypes: parseList(before.packagingTypes),
    units: oldItems.map((r) => String(r.unit)),
  });
  const freight = await freightIncluded(pool, input.incoterm, { incoterm: before.incoterm, freightIncluded: before.freightIncluded === 1 });
  if (!freight) input.shippingCharge = null;

  try {
    await withTransaction(async (conn) => {
      // The whole order (every shipment) is locked: container counts are checked across the shipments.
      const { groupId, rows: shipments } = await lockShipments(conn, id);
      const { status } = await lockOrder(conn, id);
      if (!(await salesCanEdit(id, status))) {
        throw new HttpError(409, 'This order can no longer be edited (advance payment already approved or order moved on)');
      }
      const self = shipments.find((s) => s.id === id)!;
      const root = shipments[0];
      const others = plannedElsewhere(shipments, id);
      // Shipment 1 carries the container count of the whole order; later shipments follow it.
      const total = self.shipmentNo === 1 ? Number(input.containersTotal) : Number(root.total ?? 0);
      const containers = input.shipmentContainers ?? Math.max(1, total - others);
      if (total < others + containers) {
        throw self.shipmentNo === 1 && !input.shipmentContainers
          ? containerFieldError('containersTotal', `The other shipments of this order already have ${others} container${others === 1 ? '' : 's'}`)
          : containerFieldError('shipmentContainers', `Only ${Math.max(0, total - others)} left on this order`);
      }
      if (shipments.length > 1) {
        // Customer, PI number and currency belong to the whole order.
        if (self.shipmentNo > 1) {
          input.customerId = root.customerId;
          input.piNumber = root.piNumber;
          input.currency = root.currency as OrderInput['currency'];
        } else if (input.customerId !== self.customerId || input.piNumber !== self.piNumber || input.currency !== self.currency) {
          const field = input.customerId !== self.customerId ? 'customerId' : input.piNumber !== self.piNumber ? 'piNumber' : 'currency';
          throw new HttpError(400, 'Please check the highlighted fields', { fields: { [field]: 'This order has more than one shipment, so this cannot be changed' } });
        }
      }
      // Read credit inside the lock so a credit verified at the same moment can't give wrong totals.
      const [[locked]] = await conn.query<RowDataPacket[]>('SELECT customer_id, currency, credit_applied_amount FROM orders WHERE id = ?', [id]);
      const customerChanged = locked.customer_id !== input.customerId;
      const currencyChanged = locked.currency !== input.currency;
      if (customerChanged || currencyChanged) {
        // Credit belongs to one customer and one currency, so neither can change once credit is used here.
        const [[used]] = await conn.query<RowDataPacket[]>(
          `SELECT COUNT(*) AS n FROM customer_credits WHERE applied_order_id = ? AND entry_type = 'APPLIED' AND status IN ('PENDING','VERIFIED')`,
          [id],
        );
        if (used.n > 0) {
          throw new HttpError(400, 'Please check the highlighted fields', {
            fields: customerChanged
              ? { customerId: "This order uses the customer's credit, so the customer can't be changed" }
              : { currency: "This order uses the customer's credit, so the currency can't be changed" },
          });
        }
      }
      // An advance still waiting for Accounts follows the order's currency (past, rejected payments keep theirs).
      if (currencyChanged) {
        await conn.query("UPDATE payments SET currency = ? WHERE order_id = ? AND status = 'PENDING'", [input.currency, id]);
      }
      const calc = calculate(input, Number(locked.credit_applied_amount));
      await conn.query(
        `UPDATE orders SET customer_id = ?, pi_number = ?, pi_date = ?, currency = ?, total_value = ?, shipping_charge = ?, advance_percent = ?,
                advance_amount = ?, balance_amount = ?, payment_terms = ?, incoterm = ?, freight_included = ?, manufacturing_unit = ?, destination_country = ?,
                destination_port = ?, remarks = ?, pre_production_remarks = ?, packaging_types = ?, shipment_containers = ?, updated_by = ? WHERE id = ?`,
        [input.customerId, input.piNumber, input.piDate, input.currency, toDecimal(calc.total), toDecimal(calc.shipping), calc.advancePercent,
         toDecimal(calc.advance), toDecimal(calc.balance), input.paymentTerms, input.incoterm, freight ? 1 : 0, input.manufacturingUnit, input.destinationCountry,
         input.destinationPort, input.remarks, input.preProductionRemarks, listJson(input.packagingTypes), containers, req.user!.id, id],
      );
      if (total) await conn.query('UPDATE orders SET containers_total = ?, updated_at = updated_at WHERE COALESCE(shipment_group_id, id) = ?', [total, groupId]);
      await conn.query('DELETE FROM order_items WHERE order_id = ?', [id]);
      await insertItems(conn, id, calc.items);

      const changes = diff(before, {
        customerId: input.customerId, piNumber: input.piNumber, piDate: input.piDate, currency: input.currency,
        totalValue: toDecimal(calc.total), shippingCharge: toDecimal(calc.shipping),
        advanceAmount: toDecimal(calc.advance), balanceAmount: toDecimal(calc.balance),
        paymentTerms: input.paymentTerms, incoterm: input.incoterm, manufacturingUnit: input.manufacturingUnit,
        destinationCountry: input.destinationCountry, destinationPort: input.destinationPort,
        remarks: input.remarks, preProductionRemarks: input.preProductionRemarks,
        containersTotal: total || null, shipmentContainers: containers,
      });
      await audit(req, { action: 'ORDER_UPDATED', entityType: 'order', entityId: id, orderId: id, changes: { ...changes, items: input.items } }, conn);
    });
  } catch (err) {
    if (isDuplicate(err)) throw duplicatePi();
    throw err;
  }
  res.json(await getOrderDetail(id, req.user!));
});

/**
 * Sales records a payment the customer reported (one pending at a time per type).
 *  - ADVANCE: before Accounts approves it.
 *  - BALANCE: after every container has gated in (Documentation in progress) or after a balance rejection.
 */
const PAYMENT_STAGE: Record<'ADVANCE' | 'BALANCE', { allowed: OrderStatus[]; rejected: OrderStatus; waiting: OrderStatus }> = {
  ADVANCE: { allowed: ['AWAITING_ADVANCE_VERIFICATION', 'ADVANCE_REJECTED'], rejected: 'ADVANCE_REJECTED', waiting: 'AWAITING_ADVANCE_VERIFICATION' },
  BALANCE: { allowed: ['DOCUMENTATION_IN_PROGRESS', 'BALANCE_REJECTED'], rejected: 'BALANCE_REJECTED', waiting: 'AWAITING_BALANCE_VERIFICATION' },
};

ordersRouter.post('/:id/payments', requirePermission('payments.record'), async (req, res) => {
  const id = parse(idParam, req.params.id);
  const type = parse(z.enum(['ADVANCE', 'BALANCE']).default('ADVANCE'), req.body?.paymentType);
  const body = parse(advancePaymentSchema, req.body);
  const stage = PAYMENT_STAGE[type];

  const paymentId = await withTransaction(async (conn) => {
    const { status } = await lockOrder(conn, id);
    if (!stage.allowed.includes(status)) {
      throw new HttpError(
        409,
        type === 'ADVANCE'
          ? 'Advance payment can only be recorded before Accounts approves it'
          : 'Balance payment can be recorded once Documentation records gate-in for every container',
      );
    }
    if (type === 'BALANCE' && !(await allContainersGatedIn(conn, id))) {
      throw new HttpError(409, 'Balance payment is recorded after gate-in. Documentation has not recorded gate-in for all containers yet.');
    }
    const [[open]] = await conn.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM payments WHERE order_id = ? AND payment_type = ? AND status IN ('PENDING','APPROVED')`,
      [id, type],
    );
    if (open.n > 0) throw new HttpError(409, `A ${type.toLowerCase()} payment is already recorded for this order`);

    const [[order]] = await conn.query<RowDataPacket[]>('SELECT currency FROM orders WHERE id = ?', [id]);
    const [p] = await conn.query<ResultSetHeader>(
      `INSERT INTO payments (order_id, payment_type, amount, currency, payment_date, bank_reference, payer_bank, remarks, recorded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, type, toDecimal(body.amount), order.currency, body.paymentDate ?? null, body.bankReference, body.payerBank, body.remarks, req.user!.id],
    );
    await audit(req, { action: 'PAYMENT_RECORDED', entityType: 'payment', entityId: p.insertId, orderId: id, changes: { type, ...body } }, conn);

    // Balance always goes to Accounts; advance goes back to Accounts after a rejection.
    if (type === 'BALANCE') {
      await changeStatus(conn, req, id, stage.waiting, status === stage.rejected ? 'Balance payment re-submitted by Sales' : 'Balance payment recorded by Sales');
    } else if (status === stage.rejected) {
      await changeStatus(conn, req, id, stage.waiting, 'Advance payment re-submitted by Sales');
    }
    return p.insertId;
  });
  res.status(201).json({ paymentId, ...(await getOrderDetail(id, req.user!)) });
});

/** Sales asks to use the customer's verified credit on this order. Accounts must verify it. */
ordersRouter.post('/:id/credit-applications', requirePermission('payments.record'), async (req, res) => {
  const id = parse(idParam, req.params.id);
  const body = parse(
    z.object({ amount: positive('Enter the amount to use'), remarks: optionalText(2000) }),
    req.body,
  );
  await withTransaction(async (conn) => {
    const { status } = await lockOrder(conn, id);
    if (!(await salesCanEdit(id, status))) throw new HttpError(409, 'Credit can be applied only before Accounts approves the advance payment');
    const [[order]] = await conn.query<RowDataPacket[]>('SELECT customer_id, currency, balance_amount FROM orders WHERE id = ?', [id]);
    const available = await availableCredit(conn, order.customer_id, order.currency, { includePending: true, lock: true });
    const fields: Record<string, string> = {};
    if (body.amount > available + 0.005) fields.amount = `Only ${moneyText(Math.max(0, available), order.currency)} is available`;
    if (body.amount > Number(order.balance_amount) + 0.005) fields.amount = 'Cannot be more than the balance receivable';
    if (Object.keys(fields).length) throw new HttpError(400, 'Please check the highlighted fields', { fields });

    const [r] = await conn.query<ResultSetHeader>(
      `INSERT INTO customer_credits (customer_id, entry_type, amount, currency, applied_order_id, status, remarks, recorded_by)
       VALUES (?, 'APPLIED', ?, ?, ?, 'PENDING', ?, ?)`,
      [order.customer_id, toDecimal(body.amount), order.currency, id, body.remarks, req.user!.id],
    );
    await audit(req, { action: 'CREDIT_APPLICATION_REQUESTED', entityType: 'credit', entityId: r.insertId, orderId: id, changes: body }, conn);
  });
  res.status(201).json(await getOrderDetail(id, req.user!));
});

/**
 * Change the amounts payable on an open order (change request A2: no price lock).
 * Accounts can do it at any time. Sales only until Accounts approves the advance, like the rest of the order:
 * afterwards what the customer owes is Accounts' decision. Products and unit prices stay as registered.
 */
ordersRouter.patch('/:id/amounts', requirePermission('payments.verify', 'orders.create'), async (req, res) => {
  if (!req.user!.canViewPricing) throw new HttpError(403, 'You do not have access to prices and payments');
  const id = parse(idParam, req.params.id);
  const body = parse(
    z.object({
      advanceAmount: amount('Enter the advance amount', { allowZero: true }),
      balanceAmount: amount('Enter the balance amount', { allowZero: true }),
      shippingCharge: amount('Enter the shipping charge', { allowZero: true }),
      remarks: optionalText(2000),
    }),
    req.body,
  );
  await withTransaction(async (conn) => {
    const { status } = await lockOrder(conn, id);
    assertEditable(status);
    if (!can(req.user, 'payments.verify') && !(await salesCanEdit(id, status))) {
      throw new HttpError(403, 'After the advance is approved, only Accounts can change the amounts payable');
    }
    const [[o]] = await conn.query<RowDataPacket[]>(
      `SELECT total_value AS totalValue, shipping_charge AS shippingCharge, advance_amount AS advanceAmount, balance_amount AS balanceAmount, incoterm,
              freight_included AS freightIncluded
       FROM orders WHERE id = ?`,
      [id],
    );
    // No shipping charge on an incoterm without sea freight (FOB), unless the order already carries one.
    if (o.freightIncluded !== 1 && body.shippingCharge > 0 && Number(o.shippingCharge) === 0) {
      throw new HttpError(400, 'Please check the highlighted fields', { fields: { shippingCharge: `There is no shipping charge on ${o.incoterm ?? 'this incoterm'}` } });
    }
    const [[lines]] = await conn.query<RowDataPacket[]>('SELECT COALESCE(SUM(line_total), 0) AS n FROM order_items WHERE order_id = ?', [id]);
    const total = round2(Number(lines.n) + body.shippingCharge);
    const after = {
      totalValue: toDecimal(total),
      shippingCharge: toDecimal(body.shippingCharge),
      advanceAmount: toDecimal(body.advanceAmount),
      balanceAmount: toDecimal(body.balanceAmount),
    };
    const changes = diff(o, after);
    if (!Object.keys(changes).length) return;
    await conn.query(
      'UPDATE orders SET total_value = ?, shipping_charge = ?, advance_amount = ?, balance_amount = ?, advance_percent = ?, updated_by = ? WHERE id = ?',
      [after.totalValue, after.shippingCharge, after.advanceAmount, after.balanceAmount, percentOf(body.advanceAmount, total), req.user!.id, id],
    );
    await audit(req, { action: 'ORDER_AMOUNTS_UPDATED', entityType: 'order', entityId: id, orderId: id, changes: { ...changes, amountChangeReason: body.remarks } }, conn);
    // No amounts and no free text in the notification: the Sales person who created the order may not see prices any more.
    await notifyTeam(conn, req.user!.id, id, { title: 'Amounts payable changed', message: 'Open the order to see the new amounts', permissions: ['payments.verify'], creator: true });
  });
  res.json(await getOrderDetail(id, req.user!));
});

/** Tick or un-tick one yes/no step (lab reports, loading photos, courier, email, delivery …). Rules in services/checks.ts. */
ordersRouter.post('/:id/checks/:key', async (req, res) => {
  const id = parse(idParam, req.params.id);
  const key = parse(z.enum(CHECK_KEYS), req.params.key);
  const body = parse(z.object({ done: z.boolean({ error: 'Choose yes or no' }), doneOn: optionalDate, note: optionalText(500) }), req.body);
  await withTransaction((conn) => setCheck(conn, req, id, key, body));
  res.json(await getOrderDetail(id, req.user!));
});

/**
 * Sales records the review once the customer has collected the shipment. It can also be added or
 * corrected after the order is completed: the review is the one thing that stays open on a closed order.
 */
ordersRouter.post('/:id/review', requirePermission('orders.create'), async (req, res) => {
  const id = parse(idParam, req.params.id);
  const body = parse(
    z.object({
      rating: z.coerce.number().int().min(1, '1 to 5').max(5, '1 to 5').optional().nullable(),
      text: z.string({ error: 'Write the review' }).trim().min(3, 'Write the review').max(5000),
    }),
    req.body,
  );
  await withTransaction(async (conn) => {
    const { status } = await lockOrder(conn, id);
    const [[delivered]] = await conn.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM order_checks WHERE order_id = ? AND check_key = 'DELIVERED' AND done = 1",
      [id],
    );
    if (status === 'CANCELLED' || (status !== 'CLOSED' && !delivered.n)) {
      throw new HttpError(409, 'The review is entered after the customer has collected the shipment');
    }
    const [[before]] = await conn.query<RowDataPacket[]>('SELECT review_rating AS rating, review_text AS text FROM orders WHERE id = ?', [id]);
    const after = { rating: body.rating ?? null, text: body.text };
    await conn.query('UPDATE orders SET review_rating = ?, review_text = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?', [
      after.rating, after.text, req.user!.id, id,
    ]);
    await audit(req, { action: before.text ? 'ORDER_REVIEW_UPDATED' : 'ORDER_REVIEW_ADDED', entityType: 'order', entityId: id, orderId: id, changes: diff(before, after) }, conn);
  });
  res.json(await getOrderDetail(id, req.user!));
});

/** MD/Admin cancels an order/PI. The order becomes read-only for everyone. */
ordersRouter.post('/:id/cancel', requirePermission('orders.cancel'), async (req, res) => {
  const id = parse(idParam, req.params.id);
  const { reason } = parse(z.object({ reason: z.string({ error: 'Give the reason' }).trim().min(3, 'Give the reason').max(2000) }), req.body);
  await withTransaction(async (conn) => {
    const { status } = await lockOrder(conn, id);
    await changeStatus(conn, req, id, 'CANCELLED', `Cancelled by MD/Admin: ${reason}`);
    await conn.query('INSERT INTO order_cancellations (order_id, status_before, reason, cancelled_by) VALUES (?, ?, ?, ?)', [id, status, reason, req.user!.id]);
    // Credit used on a cancelled order (pending or verified) goes back to the customer.
    await conn.query(`UPDATE customer_credits SET status = 'REJECTED', remarks = CONCAT(COALESCE(remarks, ''), ' [released: order cancelled]')
                      WHERE applied_order_id = ? AND entry_type = 'APPLIED' AND status IN ('PENDING','VERIFIED')`, [id]);
    await audit(req, { action: 'ORDER_CANCELLED', entityType: 'order', entityId: id, orderId: id, changes: { statusBefore: status, reason } }, conn);
  });
  res.json(await getOrderDetail(id, req.user!));
});
