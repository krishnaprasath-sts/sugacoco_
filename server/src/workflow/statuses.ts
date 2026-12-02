/**
 * Order workflow: statuses and who may move an order between them.
 * Confirmed with the client:
 *  - Packaging is required for every order: QC → Packaging → Documentation (2026-10-28).
 *  - A rejected balance payment holds the order in BALANCE_REJECTED until Sales re-submits (2026-10-28).
 *  - Change request of 2026-12-02: Gate-In comes FIRST, then the balance payment is approved, then the BL
 *    is released. Releasing the BL does not close the order: it stays open (AWAITING_DELIVERY) until the
 *    documents are couriered / emailed and the customer has collected the shipment. Then Completion closes it.
 * Must match the CHECK constraint on orders.status (migrations 003 + 004 + 011).
 */
import type { Department } from '../auth/roles.js';
import type { Permission } from '../auth/permissions.js';

export const ORDER_STATUSES = [
  'AWAITING_ADVANCE_VERIFICATION',
  'ADVANCE_REJECTED',
  'AWAITING_QC',
  'QC_IN_PROGRESS',
  'WAITING_FOR_MATERIALS',
  'AWAITING_QUALITY_CHECK',
  'AWAITING_PACKAGING',
  'PACKAGING_IN_PROGRESS',
  'PACKAGING_ON_HOLD',
  'PACKAGING_ISSUE',
  'READY_FOR_DOCUMENTATION',
  'DOCUMENTATION_IN_PROGRESS',
  'AWAITING_BALANCE_VERIFICATION',
  'BALANCE_REJECTED',
  'AWAITING_DOCUMENT_RELEASE',
  'AWAITING_DELIVERY',
  'AWAITING_FINAL_VERIFICATION',
  'CLOSED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const STATUS_LABEL: Record<OrderStatus, string> = {
  AWAITING_ADVANCE_VERIFICATION: 'Awaiting Advance Verification',
  ADVANCE_REJECTED: 'Advance Payment Rejected',
  AWAITING_QC: 'Awaiting QC',
  QC_IN_PROGRESS: 'QC / Production In Progress',
  WAITING_FOR_MATERIALS: 'Waiting for Materials',
  AWAITING_QUALITY_CHECK: 'Awaiting Quality Check',
  AWAITING_PACKAGING: 'Awaiting Packaging',
  PACKAGING_IN_PROGRESS: 'Packaging In Progress',
  PACKAGING_ON_HOLD: 'Packaging On Hold',
  PACKAGING_ISSUE: 'Packaging Issue / Rework Required',
  READY_FOR_DOCUMENTATION: 'Ready for Documentation',
  DOCUMENTATION_IN_PROGRESS: 'Documentation In Progress',
  AWAITING_BALANCE_VERIFICATION: 'Awaiting Balance Payment Verification',
  BALANCE_REJECTED: 'Balance Payment Rejected',
  AWAITING_DOCUMENT_RELEASE: 'Awaiting BL Release',
  AWAITING_DELIVERY: 'Shipped · Documents & Delivery',
  AWAITING_FINAL_VERIFICATION: 'Awaiting Completion',
  CLOSED: 'Completed / Closed',
  CANCELLED: 'Cancelled',
};

export const QC_STATUSES = ['ONGOING', 'WAITING', 'READY', 'ON_HOLD'] as const;
export type QcStatus = (typeof QC_STATUSES)[number];

export const PACKAGING_STATUSES = ['AWAITING', 'IN_PROGRESS', 'ON_HOLD', 'ISSUE', 'COMPLETED'] as const;
export type PackagingStatus = (typeof PACKAGING_STATUSES)[number];

/** Department that must act next, for queues and "pending actions". */
export const STATUS_OWNER: Record<OrderStatus, Department | null> = {
  AWAITING_ADVANCE_VERIFICATION: 'ACCOUNTS',
  ADVANCE_REJECTED: 'SALES',
  AWAITING_QC: 'QC',
  QC_IN_PROGRESS: 'QC',
  WAITING_FOR_MATERIALS: 'QC',
  AWAITING_QUALITY_CHECK: 'QC',
  AWAITING_PACKAGING: 'PACKAGING',
  PACKAGING_IN_PROGRESS: 'PACKAGING',
  PACKAGING_ON_HOLD: 'PACKAGING',
  PACKAGING_ISSUE: 'PACKAGING',
  READY_FOR_DOCUMENTATION: 'DOCUMENTATION',
  DOCUMENTATION_IN_PROGRESS: 'DOCUMENTATION', // Sales records balance payment from here too
  AWAITING_BALANCE_VERIFICATION: 'ACCOUNTS',
  BALANCE_REJECTED: 'SALES',
  AWAITING_DOCUMENT_RELEASE: 'DOCUMENTATION',
  AWAITING_DELIVERY: 'DOCUMENTATION', // then Accounts and Sales: see DELIVERY_CHECKS in services/checks.ts
  AWAITING_FINAL_VERIFICATION: 'ACCOUNTS',
  CLOSED: null,
  CANCELLED: null,
};

/** `perm` = the permission a user's role needs to make this move. */
type Transition = { from: OrderStatus[]; to: OrderStatus; perm: Permission; action: string };

const QC_WORKING: OrderStatus[] = ['AWAITING_QC', 'QC_IN_PROGRESS', 'WAITING_FOR_MATERIALS', 'AWAITING_QUALITY_CHECK'];
const PACKAGING_WORKING: OrderStatus[] = ['AWAITING_PACKAGING', 'PACKAGING_IN_PROGRESS', 'PACKAGING_ON_HOLD', 'PACKAGING_ISSUE'];

export const TRANSITIONS: Transition[] = [
  // Stage 2: advance payment
  { from: ['AWAITING_ADVANCE_VERIFICATION'], to: 'AWAITING_QC', perm: 'payments.verify', action: 'Approve advance payment' },
  { from: ['AWAITING_ADVANCE_VERIFICATION'], to: 'ADVANCE_REJECTED', perm: 'payments.verify', action: 'Reject advance payment' },
  { from: ['ADVANCE_REJECTED'], to: 'AWAITING_ADVANCE_VERIFICATION', perm: 'payments.record', action: 'Re-submit advance payment' },
  { from: ['ADVANCE_REJECTED'], to: 'AWAITING_QC', perm: 'payments.verify', action: 'Confirm no advance due (amount set to 0 after a rejection)' },

  // Stage 3: QC / production (QC moves freely between working states until Ready)
  { from: QC_WORKING, to: 'QC_IN_PROGRESS', perm: 'qc.work', action: 'Production in progress' },
  { from: QC_WORKING, to: 'WAITING_FOR_MATERIALS', perm: 'qc.work', action: 'Waiting for materials' },
  { from: QC_WORKING, to: 'AWAITING_QUALITY_CHECK', perm: 'qc.work', action: 'Awaiting quality check' },
  { from: QC_WORKING, to: 'AWAITING_PACKAGING', perm: 'qc.work', action: 'Mark ready for packaging' },

  // Stage 3b: packaging (required for every order)
  { from: PACKAGING_WORKING, to: 'PACKAGING_IN_PROGRESS', perm: 'packaging.work', action: 'Packaging in progress' },
  { from: PACKAGING_WORKING, to: 'PACKAGING_ON_HOLD', perm: 'packaging.work', action: 'Put packaging on hold' },
  { from: PACKAGING_WORKING, to: 'PACKAGING_ISSUE', perm: 'packaging.work', action: 'Report packaging issue / rework' },
  { from: ['PACKAGING_IN_PROGRESS'], to: 'READY_FOR_DOCUMENTATION', perm: 'packaging.work', action: 'Mark packaging completed' },

  // Stage 4: container booking, loading and gate-in
  { from: ['READY_FOR_DOCUMENTATION'], to: 'DOCUMENTATION_IN_PROGRESS', perm: 'documentation.work', action: 'Start documentation' },

  // Stage 5: balance payment (after gate-in, before the BL is released)
  { from: ['DOCUMENTATION_IN_PROGRESS'], to: 'AWAITING_BALANCE_VERIFICATION', perm: 'payments.record', action: 'Record balance payment' },
  { from: ['AWAITING_BALANCE_VERIFICATION'], to: 'AWAITING_DOCUMENT_RELEASE', perm: 'payments.verify', action: 'Approve balance payment' },
  { from: ['DOCUMENTATION_IN_PROGRESS'], to: 'AWAITING_DOCUMENT_RELEASE', perm: 'payments.verify', action: 'Confirm no balance due' },
  { from: ['AWAITING_BALANCE_VERIFICATION'], to: 'BALANCE_REJECTED', perm: 'payments.verify', action: 'Reject balance payment' },
  { from: ['BALANCE_REJECTED'], to: 'AWAITING_BALANCE_VERIFICATION', perm: 'payments.record', action: 'Re-submit balance payment' },
  { from: ['BALANCE_REJECTED'], to: 'AWAITING_DOCUMENT_RELEASE', perm: 'payments.verify', action: 'Confirm no balance due (amount set to 0 after a rejection)' },

  // Stage 6: BL release. The order stays open afterwards.
  { from: ['AWAITING_DOCUMENT_RELEASE'], to: 'AWAITING_DELIVERY', perm: 'documentation.work', action: 'BL released' },

  // Stage 7: documents courier / email and delivery. AWAITING_DELIVERY ⇄ AWAITING_FINAL_VERIFICATION moves by
  // itself when the last delivery step is ticked or one is un-ticked (services/checks.ts), so it is not listed here.

  // Stage 8: completion
  { from: ['AWAITING_FINAL_VERIFICATION'], to: 'CLOSED', perm: 'orders.close', action: 'Complete order' },
];

/** Statuses from which MD/Admin may cancel. */
export const CANCELLABLE = ORDER_STATUSES.filter((s) => s !== 'CLOSED' && s !== 'CANCELLED');

/** True if a user with these permissions may move an order from `from` to `to`. */
export function canTransition(permissions: readonly Permission[], from: OrderStatus, to: OrderStatus): boolean {
  if (to === 'CANCELLED') return permissions.includes('orders.cancel') && (CANCELLABLE as readonly string[]).includes(from);
  return TRANSITIONS.some((t) => permissions.includes(t.perm) && t.to === to && t.from.includes(from) && from !== to);
}

/** Permission of the people who must act next at each status (notifications, "waiting for your action"). */
export const STATUS_PERMISSION: Record<OrderStatus, Permission | null> = {
  AWAITING_ADVANCE_VERIFICATION: 'payments.verify',
  ADVANCE_REJECTED: 'payments.record',
  AWAITING_QC: 'qc.work',
  QC_IN_PROGRESS: 'qc.work',
  WAITING_FOR_MATERIALS: 'qc.work',
  AWAITING_QUALITY_CHECK: 'qc.work',
  AWAITING_PACKAGING: 'packaging.work',
  PACKAGING_IN_PROGRESS: 'packaging.work',
  PACKAGING_ON_HOLD: 'packaging.work',
  PACKAGING_ISSUE: 'packaging.work',
  READY_FOR_DOCUMENTATION: 'documentation.work',
  DOCUMENTATION_IN_PROGRESS: 'documentation.work',
  AWAITING_BALANCE_VERIFICATION: 'payments.verify',
  BALANCE_REJECTED: 'payments.record',
  AWAITING_DOCUMENT_RELEASE: 'documentation.work',
  AWAITING_DELIVERY: 'documentation.work',
  AWAITING_FINAL_VERIFICATION: 'orders.close',
  CLOSED: null,
  CANCELLED: null,
};

/** Closed and cancelled orders are read-only for everyone. */
export function isLocked(status: OrderStatus): boolean {
  return status === 'CLOSED' || status === 'CANCELLED';
}

// ───────────── Customer tracking page (public) ─────────────
// Customers see milestones and friendly labels only. Rejections and internal issues are never shown.

export const CUSTOMER_MILESTONES = [
  { key: 'ADVANCE', label: 'Advance payment confirmed' },
  { key: 'PRODUCTION', label: 'Production & quality check' },
  { key: 'PACKAGING', label: 'Packaging' },
  { key: 'DOCUMENTATION', label: 'Container loading & port gate-in' },
  { key: 'BALANCE', label: 'Balance payment confirmed' },
  { key: 'SHIPPING', label: 'Documents released & shipment on the way' },
  { key: 'CLOSURE', label: 'Delivered' },
] as const;
export type MilestoneKey = (typeof CUSTOMER_MILESTONES)[number]['key'];

/** Which milestone the order is currently in, and the label the customer sees. */
export const CUSTOMER_VIEW: Record<OrderStatus, { milestone: MilestoneKey; label: string }> = {
  AWAITING_ADVANCE_VERIFICATION: { milestone: 'ADVANCE', label: 'Payment confirmation pending' },
  ADVANCE_REJECTED: { milestone: 'ADVANCE', label: 'Payment confirmation pending' },
  AWAITING_QC: { milestone: 'PRODUCTION', label: 'In production' },
  QC_IN_PROGRESS: { milestone: 'PRODUCTION', label: 'In production' },
  WAITING_FOR_MATERIALS: { milestone: 'PRODUCTION', label: 'In production' },
  AWAITING_QUALITY_CHECK: { milestone: 'PRODUCTION', label: 'Quality check' },
  AWAITING_PACKAGING: { milestone: 'PACKAGING', label: 'Packaging' },
  PACKAGING_IN_PROGRESS: { milestone: 'PACKAGING', label: 'Packaging' },
  PACKAGING_ON_HOLD: { milestone: 'PACKAGING', label: 'Packaging' },
  PACKAGING_ISSUE: { milestone: 'PACKAGING', label: 'Packaging' },
  READY_FOR_DOCUMENTATION: { milestone: 'DOCUMENTATION', label: 'Preparing shipment' },
  DOCUMENTATION_IN_PROGRESS: { milestone: 'DOCUMENTATION', label: 'Preparing shipment' },
  AWAITING_BALANCE_VERIFICATION: { milestone: 'BALANCE', label: 'Balance payment confirmation pending' },
  BALANCE_REJECTED: { milestone: 'BALANCE', label: 'Balance payment confirmation pending' },
  AWAITING_DOCUMENT_RELEASE: { milestone: 'SHIPPING', label: 'Releasing shipping documents' },
  AWAITING_DELIVERY: { milestone: 'SHIPPING', label: 'Shipment on the way' },
  AWAITING_FINAL_VERIFICATION: { milestone: 'CLOSURE', label: 'Delivered' },
  CLOSED: { milestone: 'CLOSURE', label: 'Delivered · order completed' },
  CANCELLED: { milestone: 'ADVANCE', label: 'Cancelled' },
};
