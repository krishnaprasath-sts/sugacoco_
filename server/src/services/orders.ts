/** Order read helpers shared by routes. All pricing is stripped for users who may not see it. */
import type { RowDataPacket } from 'mysql2';
import type { Pool, PoolConnection } from 'mysql2/promise';
import { pool } from '../db/pool.js';
import type { Department } from '../auth/roles.js';
import { can, type AuthUser } from '../auth/users.js';
import { HttpError } from '../middleware/error.js';
import { canView, uploadCategoriesAt } from '../workflow/documents.js';
import { isLocked, STATUS_PERMISSION, type OrderStatus } from '../workflow/statuses.js';
import { closureChecklist } from '../routes/accounts.js';
import { DELIVERY_CHECKS, getChecks, RELEASE_GATE_STAGES } from './checks.js';
import { orderScope } from './access.js';
import { refundsOf } from './refunds.js';

const QC_WORKING: OrderStatus[] = ['AWAITING_QC', 'QC_IN_PROGRESS', 'WAITING_FOR_MATERIALS', 'AWAITING_QUALITY_CHECK'];
const PACKAGING_WORKING: OrderStatus[] = ['AWAITING_PACKAGING', 'PACKAGING_IN_PROGRESS', 'PACKAGING_ON_HOLD', 'PACKAGING_ISSUE'];
/**
 * Stages where Documentation can work on containers: from production onwards (containers are booked while
 * production is going on) until the order is completed. Same list as routes/documentation.ts.
 */
export const DOCS_EDITABLE: OrderStatus[] = [
  ...QC_WORKING, ...PACKAGING_WORKING,
  'READY_FOR_DOCUMENTATION', 'DOCUMENTATION_IN_PROGRESS', 'AWAITING_BALANCE_VERIFICATION', 'BALANCE_REJECTED',
  'AWAITING_DOCUMENT_RELEASE', 'AWAITING_DELIVERY', 'AWAITING_FINAL_VERIFICATION',
];
/** Containers can be added or removed, and gate-in recorded for the first time, until the balance is recorded. */
export const BOOKING_STAGES: OrderStatus[] = [...QC_WORKING, ...PACKAGING_WORKING, 'READY_FOR_DOCUMENTATION', 'DOCUMENTATION_IN_PROGRESS'];
/** Gate-in needs the goods packed: from Ready for Documentation onwards. */
export const GATE_IN_STAGES: OrderStatus[] = DOCS_EDITABLE.filter((s) => !QC_WORKING.includes(s) && !PACKAGING_WORKING.includes(s));
/** The BL is recorded once the balance is approved, and can be corrected until the order is completed. */
export const RELEASE_STAGES: OrderStatus[] = ['AWAITING_DOCUMENT_RELEASE', 'AWAITING_DELIVERY', 'AWAITING_FINAL_VERIFICATION'];
/** The BL of this shipment is out: its containers count as sent. */
export const SHIPPED_STATUSES: OrderStatus[] = ['AWAITING_DELIVERY', 'AWAITING_FINAL_VERIFICATION', 'CLOSED'];

/**
 * Every container of this shipment is booked and has gated in. When the shipment has a container count,
 * all of them must be there: 1 of 2 gated in is not "all".
 */
export async function allContainersGatedIn(db: Pool | PoolConnection, orderId: number) {
  const [[r]] = await db.query<RowDataPacket[]>(
    `SELECT o.shipment_containers AS planned,
            (SELECT COUNT(*) FROM container_bookings cb WHERE cb.order_id = o.id) AS n,
            (SELECT COUNT(*) FROM container_bookings cb WHERE cb.order_id = o.id AND cb.gate_in_date IS NOT NULL) AS gated
     FROM orders o WHERE o.id = ?`,
    [orderId],
  );
  if (!r) return false;
  const n = Number(r.n);
  return n > 0 && n === Number(r.gated) && (r.planned == null || n >= Number(r.planned));
}

/**
 * Files that must be on the order before the advance can be approved (change request S5, S7): PI and Quotation,
 * and, when an advance payment is waiting, its SWIFT copy. Names of what is missing; empty when nothing is.
 * The SWIFT copy must belong to the payment being approved: a file linked to it, or an unlinked one uploaded
 * after the last rejection. The proof of an earlier, rejected payment does not count.
 */
export async function missingAtAdvance(db: Pool | PoolConnection, orderId: number): Promise<string[]> {
  const [[payment]] = await db.query<RowDataPacket[]>(
    `SELECT id FROM payments WHERE order_id = ? AND payment_type = 'ADVANCE' AND status = 'PENDING' ORDER BY id DESC LIMIT 1`,
    [orderId],
  );
  const [files] = await db.query<RowDataPacket[]>(
    `SELECT d.category, d.payment_id AS paymentId,
            d.created_at > COALESCE((SELECT MAX(v.verified_at) FROM payment_verifications v JOIN payments p ON p.id = v.payment_id
                                     WHERE p.order_id = d.order_id AND p.payment_type = 'ADVANCE' AND v.decision = 'REJECTED'), '1970-01-01') AS afterRejection
     FROM order_documents d
     WHERE d.order_id = ? AND d.deleted_at IS NULL AND d.category IN ('PI', 'QUOTATION', 'ADVANCE_VOUCHER')`,
    [orderId],
  );
  const has = (category: string) => files.some((f) => f.category === category);
  const proof = files.some(
    (f) => f.category === 'ADVANCE_VOUCHER' && (f.paymentId === payment?.id || (f.paymentId === null && Number(f.afterRejection) === 1)),
  );
  return [!has('PI') && 'PI', !has('QUOTATION') && 'Quotation', !!payment && !proof && 'SWIFT copy'].filter((v): v is string => !!v);
}

/** Completion checklist lines about payments and credit: only for people who may see prices. */
const MONEY_CHECKS = ['advance', 'balance', 'noPending', 'credit'];

/** A JSON list saved as text (orders.packaging_types) → array. */
export function parseList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

const FINANCIAL_ORDER_FIELDS = [
  'totalValue',
  'shippingCharge',
  'advancePercent',
  'advanceAmount',
  'balanceAmount',
  'creditAppliedAmount',
  'receivedAmount',
  'paymentTerms',
  'closureRemarks',
] as const;
const FINANCIAL_ITEM_FIELDS = ['unitPrice', 'lineTotal'] as const;

export function stripPricing<T extends Record<string, unknown>>(row: T, fields: readonly string[]): T {
  const copy = { ...row };
  for (const f of fields) delete copy[f];
  return copy;
}

// Field names that hold money in audit entries (order, payment and credit changes).
const MONEY_KEY = /amount|price|total|value|percent|charge|paymentTerms/i;
/** A copy of an audit entry's details without any money fields, at every depth. */
export function withoutMoney(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutMoney);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !MONEY_KEY.test(k))
        .map(([k, v]) => [k, withoutMoney(v)]),
    );
  }
  return value;
}

const ORDER_COLUMNS = `
  o.id, o.order_no AS orderNo, o.customer_id AS customerId, o.pi_number AS piNumber, o.pi_date AS piDate,
  o.currency, o.total_value AS totalValue, o.shipping_charge AS shippingCharge, o.advance_percent AS advancePercent,
  o.advance_amount AS advanceAmount, o.balance_amount AS balanceAmount, o.credit_applied_amount AS creditAppliedAmount,
  o.received_amount AS receivedAmount, o.payment_terms AS paymentTerms,
  o.incoterm, o.freight_included AS freightIncluded, o.manufacturing_unit AS manufacturingUnit, o.destination_country AS destinationCountry,
  o.destination_port AS destinationPort,
  o.remarks, o.pre_production_remarks AS preProductionRemarks, o.status, o.status_changed_at AS statusChangedAt, o.qc_status AS qcStatus,
  o.expected_ready_date AS expectedReadyDate, o.packaging_status AS packagingStatus, o.packaging_types AS packagingTypes,
  o.containers_total AS containersTotal, o.shipment_containers AS shipmentContainers,
  COALESCE(o.shipment_group_id, o.id) AS shipmentGroupId, o.shipment_no AS shipmentNo, o.forwarder_name AS forwarderName,
  o.created_by AS createdBy, cu.name AS createdByName, o.created_at AS createdAt, o.updated_at AS updatedAt,
  o.closed_at AS closedAt, o.closure_remarks AS closureRemarks,
  o.review_rating AS reviewRating, o.review_text AS reviewText, o.reviewed_at AS reviewedAt,
  (SELECT ru.name FROM users ru WHERE ru.id = o.reviewed_by) AS reviewedByName`;

export async function getOrderRow(id: number) {
  const [[row]] = await pool.query<RowDataPacket[]>(
    `SELECT ${ORDER_COLUMNS} FROM orders o JOIN users cu ON cu.id = o.created_by WHERE o.id = ?`,
    [id],
  );
  if (!row) throw new HttpError(404, 'Order not found');
  return row as RowDataPacket & { status: OrderStatus; createdBy: number };
}

/** Sales may edit order details only until Accounts approves the advance payment. */
export async function salesCanEdit(orderId: number, status: OrderStatus) {
  if (!['AWAITING_ADVANCE_VERIFICATION', 'ADVANCE_REJECTED'].includes(status)) return false;
  const [[approved]] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM payments WHERE order_id = ? AND payment_type = 'ADVANCE' AND status = 'APPROVED'`,
    [orderId],
  );
  return approved.n === 0;
}

/** Full order detail, shaped for the given user. */
export async function getOrderDetail(id: number, user: AuthUser) {
  const order = await getOrderRow(id);

  const [[customer]] = await pool.query<RowDataPacket[]>(
    `SELECT id, company_name AS companyName, contact_person AS contactPerson, email, phone,
            city, state, country, manufacturing_unit AS manufacturingUnit FROM customers WHERE id = ?`,
    [order.customerId],
  );
  const [items] = await pool.query<RowDataPacket[]>(
    `SELECT id, product_id AS productId, product_name AS productName, hsn_code AS hsnCode, specification, quantity, unit,
            quantity_mt AS quantityMt, unit_price AS unitPrice, line_total AS lineTotal
     FROM order_items WHERE order_id = ? ORDER BY sort_order, id`,
    [id],
  );
  const [documents] = await pool.query<RowDataPacket[]>(
    `SELECT d.id, d.category, d.title, d.reference_no AS referenceNo, d.original_name AS originalName,
            d.mime_type AS mimeType, d.size_bytes AS sizeBytes, d.payment_id AS paymentId,
            d.uploaded_by AS uploadedBy, u.name AS uploadedByName, d.created_at AS createdAt
     FROM order_documents d JOIN users u ON u.id = d.uploaded_by
     WHERE d.order_id = ? AND d.deleted_at IS NULL ORDER BY d.created_at DESC`,
    [id],
  );
  const [history] = await pool.query<RowDataPacket[]>(
    `SELECT h.id, h.from_status AS fromStatus, h.to_status AS toStatus, h.remarks, h.changed_at AS changedAt,
            u.name AS changedByName, r.name AS changedByRole,
            EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = u.role_id
                    AND rp.permission IN ('payments.verify', 'orders.close', 'credits.manage')) AS byFinance
     FROM order_status_history h JOIN users u ON u.id = h.changed_by JOIN roles r ON r.id = u.role_id
     WHERE h.order_id = ? ORDER BY h.changed_at, h.id`,
    [id],
  );

  const [qcUpdates] = await pool.query<RowDataPacket[]>(
    `SELECT q.id, q.qc_status AS qcStatus, q.sourcing_status AS sourcingStatus, q.expected_ready_date AS expectedReadyDate,
            q.processing_timeline AS processingTimeline, q.quality_check_status AS qualityCheckStatus,
            q.quality_check_result AS qualityCheckResult, q.date_change_reason AS dateChangeReason, q.remarks,
            u.name AS createdByName, q.created_at AS createdAt
     FROM qc_updates q JOIN users u ON u.id = q.created_by
     WHERE q.order_id = ? ORDER BY q.id DESC`,
    [id],
  );

  let payments: RowDataPacket[] = [];
  if (user.canViewPricing) {
    [payments] = await pool.query<RowDataPacket[]>(
      `SELECT p.id, p.payment_type AS paymentType, p.amount, p.currency, p.payment_date AS paymentDate,
              p.bank_reference AS bankReference, p.payer_bank AS payerBank, p.remarks, p.status,
              u.name AS recordedByName, p.recorded_at AS recordedAt,
              v.decision, v.remarks AS verificationRemarks, v.verified_at AS verifiedAt, vu.name AS verifiedByName,
              v.amount_received AS amountReceived, v.bank_charges AS bankCharges, v.bank_credit_date AS bankCreditDate,
              v.bank_credit_reference AS bankCreditReference
       FROM payments p
       JOIN users u ON u.id = p.recorded_by
       LEFT JOIN payment_verifications v ON v.id = (
         SELECT MAX(v2.id) FROM payment_verifications v2 WHERE v2.payment_id = p.id)
       LEFT JOIN users vu ON vu.id = v.verified_by
       WHERE p.order_id = ? ORDER BY p.recorded_at DESC, p.id DESC`,
      [id],
    );
  }

  const [packagingUpdates] = await pool.query<RowDataPacket[]>(
    `SELECT p.id, p.packaging_status AS packagingStatus, p.start_date AS startDate, p.completion_date AS completionDate,
            p.quantity_packed AS quantityPacked, p.quantity_unit AS quantityUnit, p.issue_type AS issueType,
            p.issue_reason AS issueReason, p.remarks, u.name AS createdByName, p.created_at AS createdAt
     FROM packaging_updates p JOIN users u ON u.id = p.created_by WHERE p.order_id = ? ORDER BY p.id DESC`,
    [id],
  );
  const [containers] = await pool.query<RowDataPacket[]>(
    `SELECT id, booking_no AS bookingNo, shipping_line AS shippingLine, vessel_name AS vesselName, voyage_no AS voyageNo,
            container_no AS containerNo, container_size AS containerSize, seal_no AS sealNo, port_of_loading AS portOfLoading,
            port_of_discharge AS portOfDischarge, loading_date AS loadingDate, gate_in_date AS gateInDate,
            transport_details AS transportDetails, remarks, updated_at AS updatedAt
     FROM container_bookings WHERE order_id = ? ORDER BY id`,
    [id],
  );
  const [billReleases] = await pool.query<RowDataPacket[]>(
    `SELECT b.id, b.document_type AS documentType, b.bl_type AS blType, b.document_reference AS documentReference, b.document_id AS documentId,
            b.release_status AS releaseStatus, b.release_date AS releaseDate, b.remarks, u.name AS recordedByName, b.created_at AS createdAt
     FROM bill_releases b JOIN users u ON u.id = b.recorded_by WHERE b.order_id = ? ORDER BY b.id`,
    [id],
  );
  const [[cancellation]] = await pool.query<RowDataPacket[]>(
    `SELECT oc.reason, oc.status_before AS statusBefore, oc.cancelled_at AS cancelledAt, u.name AS cancelledByName
     FROM order_cancellations oc JOIN users u ON u.id = oc.cancelled_by WHERE oc.order_id = ?`,
    [id],
  );
  let credits: RowDataPacket[] = [];
  if (user.canViewPricing) {
    [credits] = await pool.query<RowDataPacket[]>(
      `SELECT id, amount, currency, status, remarks, created_at AS createdAt FROM customer_credits
       WHERE applied_order_id = ? AND entry_type = 'APPLIED' ORDER BY id DESC`,
      [id],
    );
  }

  const [documentChecklist] = await pool.query<RowDataPacket[]>(
    `SELECT k.id, k.label, k.is_done AS isDone, k.done_at AS doneAt, u.name AS doneByName
     FROM order_document_checklist k LEFT JOIN users u ON u.id = k.done_by WHERE k.order_id = ? ORDER BY k.sort_order, k.id`,
    [id],
  );
  const checks = await getChecks(pool, id, order.status, user);
  // Every shipment of this order (one row when it ships in one go). An associate only ever opens their own order,
  // and every shipment of it is theirs; a unit user sees the shipments of their unit.
  const shipmentScope = orderScope(user, 's');
  const [shipments] = await pool.query<RowDataPacket[]>(
    `SELECT s.id, s.order_no AS orderNo, s.shipment_no AS shipmentNo, s.shipment_containers AS containers, s.status,
            (SELECT COUNT(*) FROM container_bookings cb WHERE cb.order_id = s.id) AS booked
     FROM orders s WHERE COALESCE(s.shipment_group_id, s.id) = ? AND ${shipmentScope.sql} ORDER BY s.shipment_no, s.id`,
    [order.shipmentGroupId, ...shipmentScope.params],
  );
  const live = shipments.filter((s) => s.status !== 'CANCELLED');
  const containersPlanned = live.reduce((n, s) => n + Number(s.containers ?? 0), 0);
  const containersShipped = live.filter((s) => SHIPPED_STATUSES.includes(s.status)).reduce((n, s) => n + Number(s.containers ?? 0), 0);
  const containersLeft = order.containersTotal == null ? 0 : Math.max(0, Number(order.containersTotal) - containersPlanned);
  let refunds: RowDataPacket[] = [];
  if (user.canViewPricing) refunds = await refundsOf(pool, id);
  const openRefund = refunds.find((r) => ['REQUESTED', 'APPROVED', 'REFUNDED'].includes(r.status));
  order.packagingTypes = parseList(order.packagingTypes);
  order.freightIncluded = order.freightIncluded === 1;

  const locked = isLocked(order.status);
  const canRecord = can(user, 'payments.record');
  // Order details, advance and credit use can change only until Accounts approves the advance.
  const earlyStage = !locked && (can(user, 'orders.create') || canRecord) && (await salesCanEdit(id, order.status));
  const editable = earlyStage && can(user, 'orders.create');
  const hasPendingAdvance = payments.some((p) => p.paymentType === 'ADVANCE' && p.status === 'PENDING');
  const hasApprovedAdvance = payments.some((p) => p.paymentType === 'ADVANCE' && p.status === 'APPROVED');
  const hasOpenBalance = payments.some((p) => p.paymentType === 'BALANCE' && (p.status === 'PENDING' || p.status === 'APPROVED'));
  const allGated =
    containers.length > 0 && containers.every((c) => c.gateInDate) &&
    (order.shipmentContainers == null || containers.length >= Number(order.shipmentContainers));
  const done = (key: string) => checks.some((c) => c.key === key && c.done);
  // Invoice check before the BL release (S5, D6): Documentation checks it, Sales confirms.
  const invoiceWaitingForSales = RELEASE_GATE_STAGES.includes(order.status) && done('INVOICE_CHECKED') && !done('INVOICE_CONFIRMED');
  // Asked separately from `payments`, which is loaded only for people who see prices.
  const [[advanceRows]] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM payments WHERE order_id = ? AND payment_type = 'ADVANCE' AND status = 'PENDING'`,
    [id],
  );
  const advanceRecorded = Number(advanceRows.n) > 0;
  // An advance is payable but Sales has not recorded the payment (with its SWIFT copy) yet:
  // there is nothing for Accounts to approve, so the order waits on Sales, not on Accounts.
  const advanceWaitingForSales = order.status === 'AWAITING_ADVANCE_VERIFICATION' && Number(order.advanceAmount) > 0 && !advanceRecorded;
  const released = billReleases.some((b) => b.releaseStatus === 'RELEASED');
  const delivered = checks.some((c) => c.key === 'DELIVERED' && c.done);

  // Accounts can verify the pending payment that matches the stage the order is in.
  const verifyType =
    order.status === 'AWAITING_ADVANCE_VERIFICATION' ? 'ADVANCE' : order.status === 'AWAITING_BALANCE_VERIFICATION' ? 'BALANCE' : null;
  const verifyPaymentId =
    can(user, 'payments.verify') && verifyType
      ? (payments.find((p) => p.paymentType === verifyType && p.status === 'PENDING')?.id ?? null)
      : null;

  const docsStage = DOCS_EDITABLE.includes(order.status);
  // Nothing is payable at a payment stage and no payment is waiting: Accounts confirms it so the order can move on.
  // (Also after a rejection, when the amount was since set to 0.) Never while a payment is waiting: that one is verified.
  const noAdvanceDue = ['AWAITING_ADVANCE_VERIFICATION', 'ADVANCE_REJECTED'].includes(order.status) && Number(order.advanceAmount) === 0 && !advanceRecorded;
  const noBalanceDue = ['DOCUMENTATION_IN_PROGRESS', 'BALANCE_REJECTED'].includes(order.status) && Number(order.balanceAmount) === 0 && allGated;
  const noPaymentType: 'ADVANCE' | 'BALANCE' | null = noAdvanceDue ? 'ADVANCE' : noBalanceDue ? 'BALANCE' : null;
  // Once every container has gated in, Documentation is done for now: Sales records the balance
  // (or Accounts confirms there is none) before the BL can be released.
  const waitingOn = advanceWaitingForSales
    ? 'payments.record'
    : noPaymentType
      ? 'payments.verify'
      : order.status === 'DOCUMENTATION_IN_PROGRESS' && allGated
        ? 'payments.record'
        : order.status === 'AWAITING_DOCUMENT_RELEASE' && invoiceWaitingForSales
          ? 'orders.create'
          : STATUS_PERMISSION[order.status];
  // After the BL is released several teams each have steps to tick: it is your turn while one of yours is open.
  const openDelivery = checks.filter((c) => DELIVERY_CHECKS.includes(c.key) && !c.done);
  const yourTurn = order.status === 'AWAITING_DELIVERY' ? openDelivery.some((c) => c.canToggle) : !!waitingOn && can(user, waitingOn);
  /**
   * The team that acts next when it is not simply the owner of the status (same rules as NEXT_TEAM_SQL in checks.ts).
   * Worked out here so the banner is right for people who cannot see the amounts too.
   */
  const nextTeam: Department | null = advanceWaitingForSales
    ? 'SALES'
    : noPaymentType
      ? 'ACCOUNTS'
      : order.status === 'DOCUMENTATION_IN_PROGRESS' && allGated
        ? 'SALES'
        : order.status === 'AWAITING_DOCUMENT_RELEASE' && invoiceWaitingForSales
          ? 'SALES'
          : order.status === 'AWAITING_DELIVERY'
            ? ((openDelivery.find((c) => !c.waitingFor) ?? openDelivery[0])?.team ?? null)
            : null;
  const advanceStage = order.status === 'AWAITING_ADVANCE_VERIFICATION' || order.status === 'ADVANCE_REJECTED';
  const missingAtAdvanceList = advanceStage ? await missingAtAdvance(pool, id) : [];
  // What the BL step needs before the order can move on (same as POST /documentation/orders/:id/complete).
  const readyToShip =
    containers.length > 0 && containers.every((c) => c.containerNo && c.loadingDate && c.gateInDate) && released &&
    done('INVOICE_CONFIRMED') && !!order.forwarderName;
  const isSales = can(user, 'orders.create', 'payments.record');
  const isFinance = can(user, 'credits.manage', 'payments.verify');
  return {
    order: user.canViewPricing ? order : stripPricing(order, FINANCIAL_ORDER_FIELDS),
    customer,
    items: user.canViewPricing ? items : items.map((i) => stripPricing(i, FINANCIAL_ITEM_FIELDS)),
    documents: documents.filter((d) => canView(user, d.category)),
    payments,
    // Notes from people who handle money (Accounts) can mention amounts; others only see the status change itself.
    history: history.map(({ byFinance, ...h }) => (!user.canViewPricing && Number(byFinance) ? { ...h, remarks: null } : h)),
    qcUpdates,
    packagingUpdates,
    containers,
    billReleases,
    documentChecklist: documentChecklist.map((k) => ({ ...k, isDone: k.isDone === 1 })),
    checks,
    credits,
    /** Refund requests on this order, newest first (only for people who see prices). */
    refunds,
    /** Every shipment of the order, and how many of its containers are planned / sent. */
    shipment: {
      list: shipments.map((s) => ({ ...s, containers: s.containers == null ? null : Number(s.containers), booked: Number(s.booked) })),
      containersTotal: order.containersTotal == null ? null : Number(order.containersTotal),
      containersPlanned,
      containersShipped,
      containersLeft,
    },
    cancellation: cancellation ?? null,
    // Everyone working on the order sees what is still open before it can be completed.
    closureChecklist: ['AWAITING_DELIVERY', 'AWAITING_FINAL_VERIFICATION'].includes(order.status)
      ? (await closureChecklist(id)).filter((line) => user.canViewPricing || !MONEY_CHECKS.includes(line.key))
      : null,
    /** Files that must be attached before the advance can be approved (names; empty when nothing is missing). */
    missingAtAdvance: missingAtAdvanceList,
    /** The team that must act next when it is not the owner of the status; null = the status owner. */
    nextTeam,
    /** An advance is payable and Sales has not recorded the payment yet, so Accounts has nothing to approve. */
    advanceWaitingForSales,
    permissions: {
      canEdit: editable,
      canRecordAdvance: earlyStage && canRecord && !hasPendingAdvance && !hasApprovedAdvance,
      canRecordBalance:
        canRecord && ['DOCUMENTATION_IN_PROGRESS', 'BALANCE_REJECTED'].includes(order.status) && allGated && !hasOpenBalance,
      balanceWaitingForGateIn: canRecord && order.status === 'DOCUMENTATION_IN_PROGRESS' && !allGated,
      /** Amounts payable: Accounts at any time while the order is open; Sales only until the advance is approved. */
      canEditAmounts: !locked && user.canViewPricing && (can(user, 'payments.verify') || editable),
      canApplyCredit: earlyStage && canRecord,
      uploadCategories: uploadCategoriesAt(user, order.status),
      canViewPricing: user.canViewPricing,
      verifyPaymentId,
      canUpdateQc: can(user, 'qc.work') && QC_WORKING.includes(order.status),
      canUpdatePackaging: can(user, 'packaging.work') && PACKAGING_WORKING.includes(order.status),
      canEditContainers: can(user, 'documentation.work') && docsStage,
      canAddContainers: can(user, 'documentation.work') && BOOKING_STAGES.includes(order.status),
      canGateIn: can(user, 'documentation.work') && GATE_IN_STAGES.includes(order.status),
      canRelease: can(user, 'documentation.work') && RELEASE_STAGES.includes(order.status),
      /** The BL is released and every container has gated in: Documentation can move the order on. */
      canCompleteRelease: can(user, 'documentation.work') && order.status === 'AWAITING_DOCUMENT_RELEASE' && readyToShip,
      canEditChecklist: can(user, 'documentation.work') && !locked,
      /** Documentation: freight forwarder and the number of containers in this shipment. */
      canEditBooking: can(user, 'documentation.work') && docsStage,
      /** Sales registers the next shipment while containers of the order are not in any shipment yet. */
      canAddShipment: can(user, 'orders.create') && containersLeft > 0 && live.length > 0,
      canRequestRefund: isSales && user.canViewPricing && !openRefund,
      canDecideRefund: isFinance && user.canViewPricing && openRefund?.status === 'REQUESTED',
      canConfirmRefund: isFinance && user.canViewPricing && openRefund?.status === 'APPROVED',
      canCloseRefund: isSales && user.canViewPricing && openRefund?.status === 'REFUNDED',
      /** Sales: after the customer collected the shipment, also once the order is completed. */
      canReview: can(user, 'orders.create') && order.status !== 'CANCELLED' && (delivered || order.status === 'CLOSED'),
      canClose: can(user, 'orders.close') && order.status === 'AWAITING_FINAL_VERIFICATION',
      canCancel: can(user, 'orders.cancel') && !locked,
      canManageTracking: can(user, 'tracking.manage'),
      /** The current stage waits on someone with this user's permissions. */
      yourTurn,
      confirmNoPaymentType: can(user, 'payments.verify') ? noPaymentType : null,
    },
  };
}
