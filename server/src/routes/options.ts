/**
 * Dropdown lists MD/Admin can change: Incoterm, Manufacturing unit, Packaging type, BL type and the standard
 * pre-shipment documents. Orders copy the chosen label, so renaming, hiding or deleting an option never
 * changes an order that already uses it.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { Pool, PoolConnection } from 'mysql2/promise';
import { pool, withTransaction } from '../db/pool.js';
import { requireAuth, requirePermission } from '../middleware/auth.js';
import { HttpError } from '../middleware/error.js';
import { parse } from '../middleware/validate.js';
import { audit, diff } from '../services/audit.js';

export const OPTION_LISTS = [
  { key: 'INCOTERM', title: 'Incoterms', hint: 'Order form: Incoterm. Mark the ones where sea freight is included: the shipping charge is then required on the order.' },
  { key: 'MANUFACTURING_UNIT', title: 'Manufacturing units', hint: 'Customer and order form: the unit that produces the order.' },
  { key: 'PACKAGING_TYPE', title: 'Packaging types', hint: 'Tick boxes on the order form. The Packaging team sees what Sales chose.' },
  { key: 'BL_TYPE', title: 'BL types', hint: 'Documentation: BL type when the Bill of Lading is released.' },
  { key: 'SHIPMENT_DOCUMENT', title: 'Pre-shipment documents', hint: 'The checklist every new order starts with. Documentation can change it per order.' },
] as const;
export type OptionListKey = (typeof OPTION_LISTS)[number]['key'];
const KEYS = OPTION_LISTS.map((l) => l.key) as [OptionListKey, ...OptionListKey[]];

/** Active labels of one list, in display order. */
export async function activeOptions(db: Pool | PoolConnection, key: OptionListKey): Promise<string[]> {
  const [rows] = await db.query<RowDataPacket[]>(
    'SELECT label FROM option_lists WHERE list_key = ? AND is_active = 1 ORDER BY sort_order, label',
    [key],
  );
  return rows.map((r) => String(r.label));
}

/**
 * Returns the list's own spelling of each chosen value, or throws a field error.
 * `keep` = values already saved on the record being edited, so an option hidden later can stay.
 */
export async function resolveOptions(key: OptionListKey, values: string[], field: string, keep: string[] = []): Promise<string[]> {
  if (!values.length) return [];
  const norm = (v: string) => v.replace(/\s+/g, ' ').trim().toLowerCase();
  const active = new Map((await activeOptions(pool, key)).map((l) => [norm(l), l]));
  const kept = new Map(keep.map((l) => [norm(l), l]));
  const out: string[] = [];
  for (const v of values) {
    const found = active.get(norm(v)) ?? kept.get(norm(v));
    if (!found) throw new HttpError(400, 'Please check the highlighted fields', { fields: { [field]: `"${v}" is not in the list. Choose from the list.` } });
    if (!out.includes(found)) out.push(found);
  }
  return out;
}

/**
 * Is sea freight included in this incoterm (CIF, DAP, DDP …)? Then the order must carry a shipping charge.
 * The answer is saved on the order (orders.freight_included). `saved` is what the order has now: when its
 * incoterm is no longer in the list under that name (renamed or deleted), the saved answer is kept.
 */
export async function freightIncluded(
  db: Pool | PoolConnection,
  incoterm: string | null | undefined,
  saved?: { incoterm: string | null; freightIncluded: boolean },
): Promise<boolean> {
  if (!incoterm) return false;
  const [[row]] = await db.query<RowDataPacket[]>(
    "SELECT needs_shipping FROM option_lists WHERE list_key = 'INCOTERM' AND label = ? LIMIT 1",
    [incoterm],
  );
  if (row) return row.needs_shipping === 1;
  return !!saved && saved.incoterm === incoterm && saved.freightIncluded;
}

/** Throws a field error when sea freight is included and no shipping charge is entered. */
export function assertShippingCharge(included: boolean, incoterm: string | null | undefined, shippingCharge: number | null | undefined) {
  if (!included || Number(shippingCharge ?? 0) > 0) return;
  throw new HttpError(400, 'Please check the highlighted fields', {
    fields: { shippingCharge: `Enter the shipping charge: sea freight is included in ${incoterm}` },
  });
}

export const optionsRouter = Router();
optionsRouter.use(requireAuth);

const idSchema = z.coerce.number().int().positive();
const label = z.string({ error: 'Enter the name' }).trim().min(1, 'Enter the name').max(100).transform((v) => v.replace(/\s+/g, ' '));
/** `needsShipping` is only for incoterms: sea freight included, so the shipping charge is required. */
const createSchema = z.object({ listKey: z.enum(KEYS, { error: 'Choose a list' }), label, needsShipping: z.boolean().optional() });
const updateSchema = z.object({ label, isActive: z.boolean(), needsShipping: z.boolean(), sortOrder: z.coerce.number().int().min(0).max(9999) }).partial();

const isDuplicate = (err: unknown) => (err as { code?: string })?.code === 'ER_DUP_ENTRY';
const duplicateError = () => new HttpError(409, 'This is already in the list', { fields: { label: 'This is already in the list' } });

/** Active options of every list, for forms. Any signed-in user. */
optionsRouter.get('/', async (_req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT list_key AS listKey, label FROM option_lists WHERE is_active = 1 ORDER BY list_key, sort_order, label',
  );
  const lists = Object.fromEntries(KEYS.map((k) => [k, [] as string[]])) as Record<OptionListKey, string[]>;
  for (const r of rows) lists[r.listKey as OptionListKey]?.push(String(r.label));
  // Incoterms that include sea freight (hidden ones too, for orders that still use them).
  const [shipping] = await pool.query<RowDataPacket[]>("SELECT label FROM option_lists WHERE list_key = 'INCOTERM' AND needs_shipping = 1");
  res.json({ lists, shippingIncoterms: shipping.map((r) => String(r.label)) });
});

/** Everything, including hidden options, for the MD/Admin screen. */
optionsRouter.get('/manage', requirePermission('products.manage'), async (_req, res) => {
  const [rows] = await pool.query<RowDataPacket[]>(
    'SELECT id, list_key AS listKey, label, sort_order AS sortOrder, is_active AS isActive, needs_shipping AS needsShipping FROM option_lists ORDER BY list_key, sort_order, label',
  );
  res.json({ lists: OPTION_LISTS, options: rows.map((r) => ({ ...r, isActive: r.isActive === 1, needsShipping: r.needsShipping === 1 })) });
});

optionsRouter.post('/', requirePermission('products.manage'), async (req, res) => {
  const body = parse(createSchema, req.body);
  try {
    const id = await withTransaction(async (conn) => {
      const [[last]] = await conn.query<RowDataPacket[]>('SELECT COALESCE(MAX(sort_order), 0) AS n FROM option_lists WHERE list_key = ?', [body.listKey]);
      const [r] = await conn.query<ResultSetHeader>('INSERT INTO option_lists (list_key, label, sort_order, needs_shipping) VALUES (?, ?, ?, ?)', [
        body.listKey, body.label, Number(last.n) + 1, body.listKey === 'INCOTERM' && body.needsShipping ? 1 : 0,
      ]);
      await audit(req, { action: 'OPTION_CREATED', entityType: 'option', entityId: r.insertId, changes: body }, conn);
      return r.insertId;
    });
    res.status(201).json({ id });
  } catch (err) {
    if (isDuplicate(err)) throw duplicateError();
    throw err;
  }
});

optionsRouter.patch('/:id', requirePermission('products.manage'), async (req, res) => {
  const id = parse(idSchema, req.params.id);
  const body = parse(updateSchema, req.body);
  const [[existing]] = await pool.query<RowDataPacket[]>(
    'SELECT list_key AS listKey, label, sort_order AS sortOrder, is_active AS isActive, needs_shipping AS needsShipping FROM option_lists WHERE id = ?',
    [id],
  );
  if (!existing) throw new HttpError(404, 'Option not found');
  if (body.needsShipping !== undefined && existing.listKey !== 'INCOTERM') delete body.needsShipping;
  const sets: string[] = [];
  const values: unknown[] = [];
  if (body.label !== undefined) sets.push('label = ?'), values.push(body.label);
  if (body.isActive !== undefined) sets.push('is_active = ?'), values.push(body.isActive ? 1 : 0);
  if (body.sortOrder !== undefined) sets.push('sort_order = ?'), values.push(body.sortOrder);
  if (body.needsShipping !== undefined) sets.push('needs_shipping = ?'), values.push(body.needsShipping ? 1 : 0);
  const changes = diff({ ...existing, isActive: existing.isActive === 1, needsShipping: existing.needsShipping === 1 }, body);
  if (sets.length && Object.keys(changes).length) {
    try {
      await withTransaction(async (conn) => {
        await conn.query(`UPDATE option_lists SET ${sets.join(', ')} WHERE id = ?`, [...values, id]);
        await audit(req, { action: 'OPTION_UPDATED', entityType: 'option', entityId: id, changes: { list: existing.listKey, ...changes } }, conn);
      });
    } catch (err) {
      if (isDuplicate(err)) throw duplicateError();
      throw err;
    }
  }
  res.json({ ok: true });
});

optionsRouter.delete('/:id', requirePermission('products.manage'), async (req, res) => {
  const id = parse(idSchema, req.params.id);
  await withTransaction(async (conn) => {
    const [[existing]] = await conn.query<RowDataPacket[]>('SELECT list_key AS listKey, label FROM option_lists WHERE id = ?', [id]);
    if (!existing) throw new HttpError(404, 'Option not found');
    await conn.query('DELETE FROM option_lists WHERE id = ?', [id]);
    await audit(req, { action: 'OPTION_DELETED', entityType: 'option', entityId: id, changes: existing }, conn);
  });
  res.json({ ok: true });
});
