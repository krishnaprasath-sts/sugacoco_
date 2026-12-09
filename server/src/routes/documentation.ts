/**
 * Documentation: container booking / loading / gate-in, pre-shipment document checklist, BL release.
 * Flow (change request of 2026-12-02): containers can be booked while production is going on and stay
 * editable afterwards. Gate-in comes first, then the balance payment is approved, then the BL is released.
 * Releasing the BL does not close the order: it moves to AWAITING_DELIVERY (courier, email, delivery steps).
 */
import { Router } from 'express';
import { z } from 'zod';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { pool, withTransaction } from '../db/pool.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { HttpError } from '../middleware/error.js';
import { parse } from '../middleware/validate.js';
import { audit, diff } from '../services/audit.js';
import { assertEditable, changeStatus, lockOrder } from '../services/workflow.js';
import { notifyBalanceDue } from '../services/notify.js';
import { checkDone } from '../services/checks.js';
import { allContainersGatedIn, BOOKING_STAGES, DOCS_EDITABLE, GATE_IN_STAGES, RELEASE_STAGES } from '../services/orders.js';
import { NEWEST_FIRST, ordersInStatuses } from '../services/queue.js';
import type { OrderStatus } from '../workflow/statuses.js';
import { optionalDate } from '../lib/validation.js';
import { resolveOptions } from './options.js';

export const documentationRouter = Router();
documentationRouter.use(requireAuth, requirePermission('documentation.work'));

const text = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const date = optionalDate;
const idParam = z.coerce.number().int().positive();

const containerSchema = z.object({
  bookingNo: text(60),
  shippingLine: text(120),
  vesselName: text(120),
  voyageNo: text(40),
  containerNo: text(20),
  containerSize: text(20),
  sealNo: text(40),
  portOfLoading: text(120),
  portOfDischarge: text(120),
  loadingDate: date,
  gateInDate: date,
  transportDetails: text(5000),
  remarks: text(5000),
});
type ContainerInput = z.infer<typeof containerSchema>;
const COLS: Record<keyof ContainerInput, string> = {
  bookingNo: 'booking_no',
  shippingLine: 'shipping_line',
  vesselName: 'vessel_name',
  voyageNo: 'voyage_no',
  containerNo: 'container_no',
  containerSize: 'container_size',
  sealNo: 'seal_no',
  portOfLoading: 'port_of_loading',
  portOfDischarge: 'port_of_discharge',
  loadingDate: 'loading_date',
  gateInDate: 'gate_in_date',
  transportDetails: 'transport_details',
  remarks: 'remarks',
};

const releaseSchema = z.object({
  documentType: z.string({ error: 'Enter the document type' }).trim().min(1, 'Enter the document type').max(60),
  blType: text(100),
  documentReference: text(100),
  documentId: z.coerce.number().int().positive().optional().nullable(),
  releaseStatus: z.enum(['PENDING', 'RELEASED']).default('PENDING'),
  releaseDate: date,
  remarks: text(2000),
});

function checkContainer(body: ContainerInput, status: OrderStatus) {
  const fields: Record<string, string> = {};
  if (body.gateInDate && !GATE_IN_STAGES.includes(status)) fields.gateInDate = 'Gate-in can be recorded once packaging is completed';
  if (body.gateInDate && !body.loadingDate) fields.loadingDate = 'Enter the loading date before gate-in';
  if (body.loadingDate && body.gateInDate && body.gateInDate < body.loadingDate) fields.gateInDate = 'Gate-in is before the loading date';
  if (Object.keys(fields).length) throw new HttpError(400, 'Please check the highlighted fields', { fields });
}

/** Once the balance is recorded these can be corrected but not blanked: the balance and the BL rest on them. */
const LOCKED_ONCE_SET: (keyof ContainerInput)[] = ['containerNo', 'loadingDate', 'gateInDate'];

/**
 * The order a container / release / checklist line belongs to, read OUTSIDE the transaction.
 * Inside it the order is locked first and the row read afterwards: a plain read before the lock would fix the
 * transaction's view of the data, and the checks after the lock would then miss changes committed meanwhile
 * (e.g. two people un-releasing the last two BL records at the same moment).
 */
async function orderOf(table: 'container_bookings' | 'bill_releases' | 'order_document_checklist', id: number, notFound: string) {
  const [[row]] = await pool.query<RowDataPacket[]>(`SELECT order_id AS orderId FROM ${table} WHERE id = ?`, [id]);
  if (!row) throw new HttpError(404, notFound);
  return row.orderId as number;
}

async function lockEditable(conn: PoolConnection, orderId: number) {
  const { status } = await lockOrder(conn, orderId);
  if (!DOCS_EDITABLE.includes(status)) throw new HttpError(409, 'Containers can be booked once the advance payment is approved, until the order is completed');
  return status;
}

/**
 * After a container change: packaging is done and Documentation has started → "Documentation in progress";
 * every container gated in for the first time → tell Sales to record the balance (or Accounts, if none is due).
 */
async function afterContainerChange(conn: PoolConnection, req: Parameters<typeof audit>[0], orderId: number, status: OrderStatus, gatedBefore: boolean) {
  if (status === 'READY_FOR_DOCUMENTATION') await changeStatus(conn, req, orderId, 'DOCUMENTATION_IN_PROGRESS', 'Container booking / loading started');
  const atLoading = status === 'READY_FOR_DOCUMENTATION' || status === 'DOCUMENTATION_IN_PROGRESS';
  if (atLoading && !gatedBefore && (await allContainersGatedIn(conn, orderId))) await notifyBalanceDue(conn, req.user!.id, orderId);
}

// ───────────── Containers ─────────────

documentationRouter.post('/orders/:id/containers', async (req, res) => {
  const orderId = parse(idParam, req.params.id);
  const body = parse(containerSchema, req.body);
  await withTransaction(async (conn) => {
    const status = await lockEditable(conn, orderId);
    if (!BOOKING_STAGES.includes(status)) {
      throw new HttpError(409, 'Containers can be added only before the balance payment is recorded');
    }
    checkContainer(body, status);
    // One slot per container of this shipment (D3): no more than the shipment's number of containers.
    const [[slots]] = await conn.query<RowDataPacket[]>(
      'SELECT o.shipment_containers AS planned, (SELECT COUNT(*) FROM container_bookings cb WHERE cb.order_id = o.id) AS booked FROM orders o WHERE o.id = ?',
      [orderId],
    );
    if (slots.planned != null && Number(slots.booked) >= Number(slots.planned)) {
      throw new HttpError(409, `This shipment has ${slots.planned} container${Number(slots.planned) === 1 ? '' : 's'} and all are entered. Change "Containers in this shipment" first if more are going.`);
    }
    const gatedBefore = await allContainersGatedIn(conn, orderId);
    const keys = Object.keys(COLS) as (keyof ContainerInput)[];
    const [r] = await conn.query<ResultSetHeader>(
      `INSERT INTO container_bookings (order_id, ${keys.map((k) => COLS[k]).join(', ')}, created_by)
       VALUES (?, ${keys.map(() => '?').join(', ')}, ?)`,
      [orderId, ...keys.map((k) => body[k]), req.user!.id],
    );
    await audit(req, { action: 'CONTAINER_ADDED', entityType: 'container', entityId: r.insertId, orderId, changes: body }, conn);
    await afterContainerChange(conn, req, orderId, status, gatedBefore);
  });
  res.status(201).json({ ok: true });
});

documentationRouter.patch('/containers/:cid', async (req, res) => {
  const cid = parse(idParam, req.params.cid);
  const parsed = parse(containerSchema, req.body);
  const sent = new Set(Object.keys(req.body ?? {}));
  const orderId = await orderOf('container_bookings', cid, 'Container not found');
  await withTransaction(async (conn) => {
    const status = await lockEditable(conn, orderId);
    const [[existing]] = await conn.query<RowDataPacket[]>(
      `SELECT order_id AS orderId, ${Object.entries(COLS).map(([k, c]) => `${c} AS ${k}`).join(', ')} FROM container_bookings WHERE id = ? AND order_id = ?`,
      [cid, orderId],
    );
    if (!existing) throw new HttpError(404, 'Container not found');
    const keys = Object.keys(COLS) as (keyof ContainerInput)[];
    // Fields not sent keep their saved value (a partial update never blanks other columns).
    const body = Object.fromEntries(keys.map((k) => [k, sent.has(k) ? parsed[k] : existing[k]])) as ContainerInput;
    if (!BOOKING_STAGES.includes(status)) {
      const fields = Object.fromEntries(
        LOCKED_ONCE_SET.filter((k) => existing[k] && !body[k]).map((k) => [k, 'This can be corrected but not removed after the balance payment is recorded']),
      );
      if (Object.keys(fields).length) throw new HttpError(400, 'Please check the highlighted fields', { fields });
    }
    checkContainer(body, status);
    const gatedBefore = await allContainersGatedIn(conn, existing.orderId);
    await conn.query(`UPDATE container_bookings SET ${keys.map((k) => `${COLS[k]} = ?`).join(', ')}, updated_by = ? WHERE id = ?`, [
      ...keys.map((k) => body[k]),
      req.user!.id,
      cid,
    ]);
    await audit(req, { action: 'CONTAINER_UPDATED', entityType: 'container', entityId: cid, orderId: existing.orderId, changes: diff(existing, body) }, conn);
    await afterContainerChange(conn, req, existing.orderId, status, gatedBefore);
  });
  res.json({ ok: true });
});

documentationRouter.delete('/containers/:cid', async (req, res) => {
  const cid = parse(idParam, req.params.cid);
  const orderId = await orderOf('container_bookings', cid, 'Container not found');
  await withTransaction(async (conn) => {
    const status = await lockEditable(conn, orderId);
    const [[c]] = await conn.query<RowDataPacket[]>('SELECT order_id, container_no, gate_in_date FROM container_bookings WHERE id = ? AND order_id = ?', [cid, orderId]);
    if (!c) throw new HttpError(404, 'Container not found');
    if (!BOOKING_STAGES.includes(status)) throw new HttpError(409, 'Containers can be removed only before the balance payment is recorded');
    if (c.gate_in_date) throw new HttpError(409, 'A container that has gated in cannot be removed');
    const gatedBefore = await allContainersGatedIn(conn, c.order_id);
    await conn.query('DELETE FROM container_bookings WHERE id = ?', [cid]);
    await audit(req, { action: 'CONTAINER_REMOVED', entityType: 'container', entityId: cid, orderId: c.order_id, changes: { containerNo: c.container_no } }, conn);
    // Removing the last container without gate-in leaves only gated ones: the balance can be recorded now.
    if (status === 'DOCUMENTATION_IN_PROGRESS' && !gatedBefore && (await allContainersGatedIn(conn, c.order_id))) {
      await notifyBalanceDue(conn, req.user!.id, c.order_id);
    }
  });
  res.json({ ok: true });
});

// ───────────── Booking details of the shipment: freight forwarder, number of containers ─────────────

/**
 * Documentation enters the freight forwarder (D4) and can correct how many containers go in this shipment (D3).
 * Fewer containers than planned leaves the rest of the order for a later shipment, which Sales registers.
 */
documentationRouter.patch('/orders/:id/booking', async (req, res) => {
  const orderId = parse(idParam, req.params.id);
  const body = parse(
    z.object({
      forwarderName: text(150),
      shipmentContainers: z.coerce.number({ error: 'Enter the number of containers' }).int('Enter a whole number').min(1, 'At least 1').max(999, 'Too many').optional().nullable(),
    }),
    req.body,
  );
  await withTransaction(async (conn) => {
    const [[peek]] = await conn.query<RowDataPacket[]>('SELECT COALESCE(shipment_group_id, id) AS groupId FROM orders WHERE id = ?', [orderId]);
    if (!peek) throw new HttpError(404, 'Order not found');
    // Every shipment of the order is locked: the container counts are checked across them.
    const [group] = await conn.query<RowDataPacket[]>(
      'SELECT id, shipment_containers AS containers, containers_total AS total, status FROM orders WHERE COALESCE(shipment_group_id, id) = ? ORDER BY shipment_no FOR UPDATE',
      [peek.groupId],
    );
    const status = await lockEditable(conn, orderId);
    const [[before]] = await conn.query<RowDataPacket[]>(
      `SELECT forwarder_name AS forwarderName, shipment_containers AS shipmentContainers, containers_total AS total,
              (SELECT COUNT(*) FROM container_bookings cb WHERE cb.order_id = orders.id) AS booked
       FROM orders WHERE id = ?`,
      [orderId],
    );
    const after = { forwarderName: body.forwarderName, shipmentContainers: body.shipmentContainers ?? before.shipmentContainers };
    const fields: Record<string, string> = {};
    if (after.shipmentContainers != null && Number(after.shipmentContainers) !== Number(before.shipmentContainers ?? 0)) {
      const others = group.filter((s) => s.id !== orderId && s.status !== 'CANCELLED').reduce((n, s) => n + Number(s.containers ?? 0), 0);
      const total = before.total == null ? null : Number(before.total);
      if (!BOOKING_STAGES.includes(status)) fields.shipmentContainers = 'This can be changed only before the balance payment is recorded';
      else if (Number(after.shipmentContainers) < Number(before.booked)) fields.shipmentContainers = `${before.booked} containers are already entered below. Remove one first.`;
      else if (total != null && others + Number(after.shipmentContainers) > total) fields.shipmentContainers = `Only ${Math.max(0, total - others)} of the order's ${total} containers are open for this shipment`;
    }
    if (before.forwarderName && !after.forwarderName && !BOOKING_STAGES.includes(status)) fields.forwarderName = 'This can be corrected but not removed now';
    if (Object.keys(fields).length) throw new HttpError(400, 'Please check the highlighted fields', { fields });
    const changes = diff(before, after);
    if (!Object.keys(changes).length) return;
    const gatedBefore = await allContainersGatedIn(conn, orderId);
    await conn.query('UPDATE orders SET forwarder_name = ?, shipment_containers = ?, updated_by = ? WHERE id = ?', [
      after.forwarderName, after.shipmentContainers, req.user!.id, orderId,
    ]);
    // An older order without a container count: the first number entered here becomes the order's total.
    if (before.total == null && after.shipmentContainers != null && group.length === 1) {
      await conn.query('UPDATE orders SET containers_total = ? WHERE id = ?', [after.shipmentContainers, orderId]);
    }
    await audit(req, { action: 'BOOKING_DETAILS_UPDATED', entityType: 'order', entityId: orderId, orderId, changes }, conn);
    await afterContainerChange(conn, req, orderId, status, gatedBefore);
  });
  res.json({ ok: true });
});

// ───────────── Pre-shipment document checklist (per order) ─────────────

const checklistLabel = z.string({ error: 'Enter the document name' }).trim().min(1, 'Enter the document name').max(100).transform((v) => v.replace(/\s+/g, ' '));

documentationRouter.post('/orders/:id/checklist', async (req, res) => {
  const orderId = parse(idParam, req.params.id);
  const { label } = parse(z.object({ label: checklistLabel }), req.body);
  try {
    await withTransaction(async (conn) => {
      assertEditable((await lockOrder(conn, orderId)).status);
      const [[last]] = await conn.query<RowDataPacket[]>('SELECT COALESCE(MAX(sort_order), 0) AS n FROM order_document_checklist WHERE order_id = ?', [orderId]);
      const [r] = await conn.query<ResultSetHeader>('INSERT INTO order_document_checklist (order_id, label, sort_order) VALUES (?, ?, ?)', [
        orderId, label, Number(last.n) + 1,
      ]);
      await audit(req, { action: 'CHECKLIST_ITEM_ADDED', entityType: 'checklist', entityId: r.insertId, orderId, changes: { label } }, conn);
    });
  } catch (err) {
    if ((err as { code?: string })?.code === 'ER_DUP_ENTRY') {
      throw new HttpError(409, 'This document is already in the checklist', { fields: { label: 'This document is already in the checklist' } });
    }
    throw err;
  }
  res.status(201).json({ ok: true });
});

async function lockChecklistItem(conn: PoolConnection, id: number, orderId: number) {
  assertEditable((await lockOrder(conn, orderId)).status);
  const [[item]] = await conn.query<RowDataPacket[]>(
    'SELECT order_id AS orderId, label, is_done AS isDone FROM order_document_checklist WHERE id = ? AND order_id = ?',
    [id, orderId],
  );
  if (!item) throw new HttpError(404, 'Checklist line not found');
  return item;
}

documentationRouter.patch('/checklist/:kid', async (req, res) => {
  const kid = parse(idParam, req.params.kid);
  const { isDone } = parse(z.object({ isDone: z.boolean() }), req.body);
  const orderId = await orderOf('order_document_checklist', kid, 'Checklist line not found');
  await withTransaction(async (conn) => {
    const item = await lockChecklistItem(conn, kid, orderId);
    if ((item.isDone === 1) === isDone) return;
    await conn.query('UPDATE order_document_checklist SET is_done = ?, done_by = ?, done_at = ? WHERE id = ?', [
      isDone ? 1 : 0, isDone ? req.user!.id : null, isDone ? new Date() : null, kid,
    ]);
    await audit(req, { action: isDone ? 'CHECKLIST_ITEM_DONE' : 'CHECKLIST_ITEM_UNDONE', entityType: 'checklist', entityId: kid, orderId: item.orderId, changes: { label: item.label } }, conn);
  });
  res.json({ ok: true });
});

documentationRouter.delete('/checklist/:kid', async (req, res) => {
  const kid = parse(idParam, req.params.kid);
  const orderId = await orderOf('order_document_checklist', kid, 'Checklist line not found');
  await withTransaction(async (conn) => {
    const item = await lockChecklistItem(conn, kid, orderId);
    await conn.query('DELETE FROM order_document_checklist WHERE id = ?', [kid]);
    await audit(req, { action: 'CHECKLIST_ITEM_REMOVED', entityType: 'checklist', entityId: kid, orderId: item.orderId, changes: { label: item.label } }, conn);
  });
  res.json({ ok: true });
});

// ───────────── BL / document release ─────────────

function checkRelease(body: z.infer<typeof releaseSchema>) {
  if (body.releaseStatus === 'RELEASED' && !body.releaseDate) {
    throw new HttpError(400, 'Please check the highlighted fields', { fields: { releaseDate: 'Enter the release date' } });
  }
}

async function lockForRelease(conn: PoolConnection, orderId: number) {
  const { status } = await lockOrder(conn, orderId);
  if (!RELEASE_STAGES.includes(status)) {
    throw new HttpError(409, 'The Bill of Lading can be released only after Accounts approves the balance payment');
  }
  return status;
}

/** The BL can be marked Released only after Sales has confirmed the invoice Documentation checked (S5, D6). */
async function assertInvoiceConfirmed(conn: PoolConnection, orderId: number, status: OrderStatus) {
  if (status !== 'AWAITING_DOCUMENT_RELEASE') return; // already released earlier: this is a correction
  const [[k]] = await conn.query<RowDataPacket[]>(
    `SELECT SUM(check_key = 'INVOICE_CHECKED' AND done = 1) AS checked, SUM(check_key = 'INVOICE_CONFIRMED' AND done = 1) AS confirmed
     FROM order_checks WHERE order_id = ?`,
    [orderId],
  );
  if (Number(k.confirmed) > 0) return;
  throw new HttpError(409, Number(k.checked) > 0
    ? 'The sales associate has not confirmed the invoice yet. The BL can be released after that.'
    : 'Check the invoice first (Invoice check). The BL can be released after the sales associate confirms it.');
}

async function assertDocument(conn: PoolConnection, orderId: number, documentId?: number | null) {
  if (!documentId) return;
  const [[d]] = await conn.query<RowDataPacket[]>('SELECT id FROM order_documents WHERE id = ? AND order_id = ? AND deleted_at IS NULL', [documentId, orderId]);
  if (!d) throw new HttpError(400, 'Please check the highlighted fields', { fields: { documentId: 'File not found on this order' } });
}

documentationRouter.post('/orders/:id/bill-releases', async (req, res) => {
  const orderId = parse(idParam, req.params.id);
  const body = parse(releaseSchema, req.body);
  checkRelease(body);
  if (body.blType) body.blType = (await resolveOptions('BL_TYPE', [body.blType], 'blType'))[0];
  await withTransaction(async (conn) => {
    const status = await lockForRelease(conn, orderId);
    if (body.releaseStatus === 'RELEASED') await assertInvoiceConfirmed(conn, orderId, status);
    await assertDocument(conn, orderId, body.documentId);
    const [r] = await conn.query<ResultSetHeader>(
      `INSERT INTO bill_releases (order_id, document_type, bl_type, document_reference, document_id, release_status, release_date, remarks, recorded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [orderId, body.documentType, body.blType, body.documentReference, body.documentId ?? null, body.releaseStatus, body.releaseDate, body.remarks, req.user!.id],
    );
    await audit(req, { action: 'BILL_RELEASE_RECORDED', entityType: 'bill_release', entityId: r.insertId, orderId, changes: body }, conn);
  });
  res.status(201).json({ ok: true });
});

documentationRouter.patch('/bill-releases/:bid', async (req, res) => {
  const bid = parse(idParam, req.params.bid);
  const body = parse(releaseSchema, req.body);
  checkRelease(body);
  const orderId = await orderOf('bill_releases', bid, 'Release record not found');
  await withTransaction(async (conn) => {
    const status = await lockForRelease(conn, orderId);
    const [[b]] = await conn.query<RowDataPacket[]>(
      `SELECT order_id AS orderId, document_type AS documentType, bl_type AS blType, document_reference AS documentReference, document_id AS documentId,
              release_status AS releaseStatus, release_date AS releaseDate, remarks FROM bill_releases WHERE id = ? AND order_id = ?`,
      [bid, orderId],
    );
    if (!b) throw new HttpError(404, 'Release record not found');
    if (body.releaseStatus === 'RELEASED' && b.releaseStatus !== 'RELEASED') await assertInvoiceConfirmed(conn, orderId, status);
    if (body.blType) body.blType = (await resolveOptions('BL_TYPE', [body.blType], 'blType', b.blType ? [b.blType] : []))[0];
    await assertDocument(conn, b.orderId, body.documentId);
    await conn.query(
      `UPDATE bill_releases SET document_type = ?, bl_type = ?, document_reference = ?, document_id = ?, release_status = ?, release_date = ?, remarks = ?
       WHERE id = ?`,
      [body.documentType, body.blType, body.documentReference, body.documentId ?? null, body.releaseStatus, body.releaseDate, body.remarks, bid],
    );
    // Once the order has moved on because the BL was released, at least one release must stay recorded.
    if (status !== 'AWAITING_DOCUMENT_RELEASE') {
      const [[left]] = await conn.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM bill_releases WHERE order_id = ? AND release_status = 'RELEASED'`, [b.orderId]);
      if (!left.n) throw new HttpError(409, 'The order has already moved on as released, so this record cannot go back to Pending');
    }
    await audit(req, { action: 'BILL_RELEASE_UPDATED', entityType: 'bill_release', entityId: bid, orderId: b.orderId, changes: diff(b, body) }, conn);
  });
  res.json({ ok: true });
});

/**
 * All containers gated in and the BL released → the order moves on to courier / email / delivery.
 * It is NOT closed here: it stays open until the customer has collected the shipment.
 */
documentationRouter.post('/orders/:id/complete', async (req, res) => {
  const orderId = parse(idParam, req.params.id);
  const remarks = parse(text(2000), req.body?.remarks);
  await withTransaction(async (conn) => {
    const { status } = await lockOrder(conn, orderId);
    if (status !== 'AWAITING_DOCUMENT_RELEASE') throw new HttpError(409, 'This order is not waiting for the BL release');
    const [containers] = await conn.query<RowDataPacket[]>(
      'SELECT container_no, loading_date, gate_in_date FROM container_bookings WHERE order_id = ?',
      [orderId],
    );
    const [[booking]] = await conn.query<RowDataPacket[]>('SELECT forwarder_name AS forwarderName FROM orders WHERE id = ?', [orderId]);
    const [[released]] = await conn.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM bill_releases WHERE order_id = ? AND release_status = 'RELEASED'`,
      [orderId],
    );
    const problems: string[] = [];
    if (!containers.length) problems.push('add at least one container');
    if (containers.some((c) => !c.container_no || !c.loading_date || !c.gate_in_date)) {
      problems.push('every container needs a container no., loading date and gate-in date');
    }
    if (!released.n) problems.push('record the released Bill of Lading');
    if (!booking.forwarderName) problems.push('enter the freight forwarder under Container booking');
    await assertInvoiceConfirmed(conn, orderId, status);
    if (problems.length) throw new HttpError(409, `Before moving on: ${problems.join('; ')}.`);
    await changeStatus(conn, req, orderId, 'AWAITING_DELIVERY', remarks ?? 'Bill of Lading released. Waiting for documents courier and delivery');
  });
  res.json({ ok: true });
});

documentationRouter.get('/queue', async (req, res) => {
  const extra = `(SELECT COUNT(*) FROM container_bookings cb WHERE cb.order_id = o.id) AS containerCount,
                 (SELECT COUNT(*) FROM container_bookings cb WHERE cb.order_id = o.id AND cb.loading_date IS NOT NULL) AS loadedCount,
                 (SELECT COUNT(*) FROM container_bookings cb WHERE cb.order_id = o.id AND cb.gate_in_date IS NOT NULL) AS gatedCount,
                 (SELECT COUNT(*) FROM bill_releases br WHERE br.order_id = o.id AND br.release_status = 'RELEASED') AS releasedCount,
                 ${checkDone('DOCS_COURIERED')} AS couriered, ${checkDone('DOCS_EMAILED')} AS emailed,
                 ${checkDone('INVOICE_CHECKED')} AS invoiceChecked, ${checkDone('INVOICE_CONFIRMED')} AS invoiceConfirmed,
                 o.shipment_containers AS shipmentContainers`;
  // "Awaiting Completion" is with Accounts, so it is not in Documentation's queue.
  const rows = await ordersInStatuses(DOCS_EDITABLE.filter((s) => s !== 'AWAITING_FINAL_VERIFICATION'), NEWEST_FIRST, extra, req.user!);
  res.json({
    orders: rows.map((r) => ({
      ...r,
      containerCount: Number(r.containerCount),
      loadedCount: Number(r.loadedCount),
      gatedCount: Number(r.gatedCount),
      releasedCount: Number(r.releasedCount),
      invoiceChecked: Number(r.invoiceChecked) === 1,
      invoiceConfirmed: Number(r.invoiceConfirmed) === 1,
      shipmentContainers: r.shipmentContainers == null ? null : Number(r.shipmentContainers),
      couriered: Number(r.couriered) === 1,
      emailed: Number(r.emailed) === 1,
    })),
  });
});
