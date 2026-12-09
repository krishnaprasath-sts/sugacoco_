/**
 * Yes/no steps on an order (table order_checks): who may tick each one, at which stage, and what it needs first.
 * The five "delivery" steps must all be done before Accounts can complete the order; ticking the last one
 * moves the order to "Awaiting Completion" by itself, and un-ticking one moves it back.
 */
import type { Request } from 'express';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { Permission } from '../auth/permissions.js';
import type { Department } from '../auth/roles.js';
import { can, type AuthUser } from '../auth/users.js';
import { HttpError } from '../middleware/error.js';
import { isLocked, ORDER_STATUSES, type OrderStatus } from '../workflow/statuses.js';
import { audit } from './audit.js';
import { notifyTeam } from './notify.js';
import { changeStatus, lockOrder } from './workflow.js';

export const CHECK_KEYS = [
  'LAB_REPORTS', 'LOADING_PHOTOS', 'INVOICE_CHECKED', 'INVOICE_CONFIRMED',
  'DOCS_COURIERED', 'COURIER_CONFIRMED', 'DOCS_EMAILED', 'DOCS_RECEIVED', 'DELIVERED',
] as const;
export type CheckKey = (typeof CHECK_KEYS)[number];

type CheckDef = {
  key: CheckKey;
  label: string;
  /** Who may tick it: a role with any of these permissions. */
  perms: Permission[];
  /** The team shown as "waiting for" while this step is open. */
  team: Department;
  /** any = while the order is open · production = from QC onwards · release = from packed until the BL is released · delivery = after the BL is released. */
  stage: 'any' | 'production' | 'release' | 'delivery';
  /** Another step that must be done first. */
  needs?: CheckKey;
  dateLabel?: string;
  dateRequired?: boolean;
  noteLabel?: string;
  hint?: string;
};

export const CHECKS: CheckDef[] = [
  {
    key: 'LAB_REPORTS', label: 'Lab reports', perms: ['orders.create', 'qc.work'], team: 'QC', stage: 'any',
    noteLabel: 'Notes', hint: 'Optional. Can be filled in at any time, before or after production.',
  },
  { key: 'LOADING_PHOTOS', label: 'Loading photos uploaded', perms: ['documentation.work'], team: 'DOCUMENTATION', stage: 'production' },
  // Invoice check before the BL release (S5, D6): Documentation checks the invoice, Sales confirms it, then the BL can be released.
  {
    key: 'INVOICE_CHECKED', label: 'Invoice checked by Documentation', perms: ['documentation.work'], team: 'DOCUMENTATION', stage: 'release',
    noteLabel: 'Invoice no. / notes', hint: 'Check the invoice and upload it under Shipping documents. The sales associate is then asked to confirm it.',
  },
  {
    key: 'INVOICE_CONFIRMED', label: 'Invoice confirmed by Sales', perms: ['orders.create'], team: 'SALES', stage: 'release', needs: 'INVOICE_CHECKED',
    noteLabel: 'Notes', hint: 'The Bill of Lading can be released only after this confirmation.',
  },
  {
    key: 'DOCS_COURIERED', label: 'Documents couriered to the customer', perms: ['documentation.work'], team: 'DOCUMENTATION', stage: 'delivery',
    dateLabel: 'Courier date', noteLabel: 'Courier name and tracking no.',
  },
  {
    key: 'DOCS_EMAILED', label: 'Documents emailed to the consignee', perms: ['documentation.work'], team: 'DOCUMENTATION', stage: 'delivery',
    hint: 'Confirm with the sales associate that every document was emailed.',
  },
  { key: 'COURIER_CONFIRMED', label: 'Courier confirmed by Accounts', perms: ['payments.verify', 'orders.close'], team: 'ACCOUNTS', stage: 'delivery', needs: 'DOCS_COURIERED' },
  {
    key: 'DOCS_RECEIVED', label: 'Customer received the documents in order', perms: ['orders.create', 'documentation.work'], team: 'SALES', stage: 'delivery',
    needs: 'DOCS_COURIERED', hint: 'Confirm with the customer through the sales associate.',
  },
  {
    key: 'DELIVERED', label: 'Shipment collected by the customer', perms: ['orders.create'], team: 'SALES', stage: 'delivery',
    dateLabel: 'Collected on', dateRequired: true, hint: 'The shipment reached the port of discharge and the customer collected it.',
  },
];
const DEF = Object.fromEntries(CHECKS.map((c) => [c.key, c])) as Record<CheckKey, CheckDef>;

/** The steps that must all be done before the order can be completed. */
export const DELIVERY_CHECKS = CHECKS.filter((c) => c.stage === 'delivery').map((c) => c.key);
const DELIVERY_STAGES: OrderStatus[] = ['AWAITING_DELIVERY', 'AWAITING_FINAL_VERIFICATION'];
/** Where the invoice is checked and confirmed: from "packed" until the BL is released. */
export const RELEASE_GATE_STAGES: OrderStatus[] = [
  'READY_FOR_DOCUMENTATION', 'DOCUMENTATION_IN_PROGRESS', 'AWAITING_BALANCE_VERIFICATION', 'BALANCE_REJECTED', 'AWAITING_DOCUMENT_RELEASE',
];

function stageOpen(def: CheckDef, status: OrderStatus) {
  if (isLocked(status)) return false;
  if (def.stage === 'delivery') return DELIVERY_STAGES.includes(status);
  if (def.stage === 'release') return RELEASE_GATE_STAGES.includes(status);
  if (def.stage === 'production') return ORDER_STATUSES.indexOf(status) >= ORDER_STATUSES.indexOf('AWAITING_QC');
  return true;
}

type CheckRow = RowDataPacket & { checkKey: CheckKey; done: number; doneOn: string | null; note: string | null; updatedByName: string; updatedAt: string };

async function loadRows(db: Pool | PoolConnection, orderId: number) {
  const [rows] = await db.query<CheckRow[]>(
    `SELECT k.check_key AS checkKey, k.done, k.done_on AS doneOn, k.note, u.name AS updatedByName, k.updated_at AS updatedAt
     FROM order_checks k JOIN users u ON u.id = k.updated_by WHERE k.order_id = ?`,
    [orderId],
  );
  return new Map(rows.map((r) => [r.checkKey, r]));
}

/** Every step of an order with its state and whether this user may change it now. */
export async function getChecks(db: Pool | PoolConnection, orderId: number, status: OrderStatus, user: AuthUser) {
  const rows = await loadRows(db, orderId);
  const done = (key: CheckKey) => rows.get(key)?.done === 1;
  return CHECKS.map((def) => {
    const row = rows.get(def.key);
    const open = stageOpen(def, status);
    const needsDone = !def.needs || done(def.needs);
    return {
      key: def.key,
      label: def.label,
      team: def.team,
      stage: def.stage,
      delivery: def.stage === 'delivery',
      done: done(def.key),
      doneOn: row?.done ? row.doneOn : null,
      note: row?.done ? row.note : null,
      updatedByName: row?.updatedByName ?? null,
      updatedAt: row?.updatedAt ?? null,
      dateLabel: def.dateLabel ?? null,
      dateRequired: !!def.dateRequired,
      noteLabel: def.noteLabel ?? null,
      hint: def.hint ?? null,
      /** Shown when the step cannot be ticked yet. */
      waitingFor: !needsDone && def.needs ? DEF[def.needs].label : null,
      canToggle: open && needsDone && can(user, ...def.perms),
    };
  });
}

/** SQL test: this step is done on order `o`. For queues. */
export const checkDone = (key: CheckKey) =>
  `EXISTS (SELECT 1 FROM order_checks k WHERE k.order_id = o.id AND k.check_key = '${key}' AND k.done = 1)`;

/**
 * SQL: the team that must act next on order `o` when it is not simply the owner of its status. NULL = the status owner.
 * Same rules as the order page (services/orders.ts):
 *  - advance payable but no payment recorded yet → Sales (Accounts has nothing to approve);
 *  - every container gated in → Sales records the balance (Accounts, if none is payable);
 *  - invoice checked by Documentation while the BL waits → Sales confirms the invoice;
 *  - after the BL release → Documentation (courier, email), then Accounts (courier), then Sales (documents received, delivery).
 */
export const NEXT_TEAM_SQL = `CASE
  WHEN o.status = 'AWAITING_ADVANCE_VERIFICATION' AND o.advance_amount > 0
       AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.payment_type = 'ADVANCE' AND p.status = 'PENDING') THEN 'SALES'
  WHEN o.status = 'ADVANCE_REJECTED' AND o.advance_amount = 0 THEN 'ACCOUNTS'
  WHEN o.status = 'BALANCE_REJECTED' AND o.balance_amount = 0 THEN 'ACCOUNTS'
  WHEN o.status = 'DOCUMENTATION_IN_PROGRESS'
       AND EXISTS (SELECT 1 FROM container_bookings cb WHERE cb.order_id = o.id)
       AND NOT EXISTS (SELECT 1 FROM container_bookings cb WHERE cb.order_id = o.id AND cb.gate_in_date IS NULL)
       AND (o.shipment_containers IS NULL OR (SELECT COUNT(*) FROM container_bookings cb WHERE cb.order_id = o.id) >= o.shipment_containers)
       THEN IF(o.balance_amount = 0, 'ACCOUNTS', 'SALES')
  WHEN o.status = 'AWAITING_DOCUMENT_RELEASE' AND ${checkDone('INVOICE_CHECKED')} AND NOT ${checkDone('INVOICE_CONFIRMED')} THEN 'SALES'
  WHEN o.status = 'AWAITING_DELIVERY' THEN
       CASE WHEN NOT ${checkDone('DOCS_COURIERED')} OR NOT ${checkDone('DOCS_EMAILED')} THEN 'DOCUMENTATION'
            WHEN NOT ${checkDone('COURIER_CONFIRMED')} THEN 'ACCOUNTS'
            ELSE 'SALES' END
  END`;

/** Tick or un-tick one step. Runs in the caller's transaction. */
export async function setCheck(
  conn: PoolConnection,
  req: Request,
  orderId: number,
  key: CheckKey,
  input: { done: boolean; doneOn: string | null; note: string | null },
) {
  const def = DEF[key];
  const user = req.user!;
  const { status } = await lockOrder(conn, orderId);
  if (!can(user, ...def.perms)) throw new HttpError(403, 'You do not have permission for this step');
  if (!stageOpen(def, status)) {
    throw new HttpError(
      409,
      def.stage === 'delivery'
        ? 'This step opens after the Bill of Lading is released'
        : def.stage === 'release'
          ? 'The invoice is checked once packaging is completed, before the Bill of Lading is released'
          : 'This step cannot be changed at the current stage of the order',
    );
  }
  if (def.stage === 'release' && !input.done) {
    // The BL was released on the strength of this confirmation: it cannot be withdrawn afterwards.
    const [[released]] = await conn.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM bill_releases WHERE order_id = ? AND release_status = 'RELEASED'`, [orderId]);
    if (released.n > 0) throw new HttpError(409, 'The Bill of Lading is already released, so the invoice check cannot be withdrawn');
  }
  const rows = await loadRows(conn, orderId);
  const isDone = (k: CheckKey) => rows.get(k)?.done === 1;

  if (input.done) {
    if (def.needs && !isDone(def.needs)) throw new HttpError(409, `First: ${DEF[def.needs].label.toLowerCase()}`);
    if (def.dateRequired && !input.doneOn) {
      throw new HttpError(400, 'Please check the highlighted fields', { fields: { doneOn: `Enter the date (${def.dateLabel?.toLowerCase()})` } });
    }
  } else {
    const dependant = CHECKS.find((c) => c.needs === key && isDone(c.key));
    if (dependant) throw new HttpError(409, `Un-tick "${dependant.label}" first`);
  }

  const doneOn = input.done ? input.doneOn : null;
  const note = input.done ? input.note : null;
  await conn.query(
    `INSERT INTO order_checks (order_id, check_key, done, done_on, note, updated_by) VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE done = VALUES(done), done_on = VALUES(done_on), note = VALUES(note), updated_by = VALUES(updated_by), updated_at = NOW()`,
    [orderId, key, input.done ? 1 : 0, doneOn, note, user.id],
  );
  await audit(req, { action: input.done ? 'ORDER_STEP_DONE' : 'ORDER_STEP_UNDONE', entityType: 'order', entityId: orderId, orderId, changes: { step: def.label, doneOn, note } }, conn);

  // Tell the people who act on this step next.
  if (input.done && key === 'DOCS_COURIERED') {
    await notifyTeam(conn, user.id, orderId, {
      title: 'Documents couriered',
      message: ['Accounts: confirm the courier. Sales: confirm once the customer has the documents', note].filter(Boolean).join(' · '),
      permissions: ['payments.verify'],
      creator: true,
    });
  } else if (input.done && key === 'INVOICE_CHECKED') {
    await notifyTeam(conn, user.id, orderId, { title: 'Invoice checked: please confirm it', message: note, permissions: [], creator: true });
  } else if (input.done && key === 'INVOICE_CONFIRMED') {
    await notifyTeam(conn, user.id, orderId, { title: 'Invoice confirmed by Sales', message: 'The Bill of Lading can be released once the balance is approved', permissions: ['documentation.work'] });
  } else if (input.done && (key === 'DOCS_EMAILED' || key === 'COURIER_CONFIRMED' || key === 'LOADING_PHOTOS' || key === 'LAB_REPORTS')) {
    await notifyTeam(conn, user.id, orderId, { title: def.label, message: note, permissions: [], creator: true });
  }

  if (def.stage !== 'delivery') return;
  rows.set(key, { ...(rows.get(key) ?? ({} as CheckRow)), done: input.done ? 1 : 0 } as CheckRow);
  const allDone = DELIVERY_CHECKS.every(isDone);
  if (allDone && status === 'AWAITING_DELIVERY') {
    await changeStatus(conn, req, orderId, 'AWAITING_FINAL_VERIFICATION', 'Documents confirmed and shipment collected by the customer. Ready for completion', { auto: true });
  } else if (!allDone && status === 'AWAITING_FINAL_VERIFICATION') {
    await changeStatus(conn, req, orderId, 'AWAITING_DELIVERY', `Step re-opened: ${def.label}`, { auto: true });
  }
}
