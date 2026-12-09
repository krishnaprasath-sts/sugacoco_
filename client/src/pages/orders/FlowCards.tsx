/**
 * Order-page cards for the flow after the change request of 2026-12-02:
 * yes/no steps (lab reports, loading photos, courier, email, delivery), the pre-shipment document checklist,
 * the Sales review, and changing the amounts payable.
 */
import { useState, type FormEvent } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Grid,
  IconButton,
  Rating,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import AddOutlined from '@mui/icons-material/AddOutlined';
import CheckCircle from '@mui/icons-material/CheckCircle';
import DeleteOutlined from '@mui/icons-material/DeleteOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import RadioButtonUnchecked from '@mui/icons-material/RadioButtonUnchecked';
import { useOptions, useSaveAmounts, useSaveReview, useSetCheck, type OrderCheck, type OrderDetail } from '../../api/orders';
import { useChecklist } from '../../api/stages';
import { DEPARTMENT_LABEL } from '../../auth/roles';
import { fieldErrors, formError } from '../../lib/formErrors';
import { formatDate, formatDateTime, formatMoney } from '../../lib/format';
import { currencySymbol, parseNum } from '../../lib/money';
import { useConfirm, useToast } from '../../components/useToast';

const actionCardSx = { border: '2px solid', borderColor: 'primary.main' } as const;
const today = () => new Date().toLocaleDateString('en-CA');
const DELIVERY_STAGES = ['AWAITING_DELIVERY', 'AWAITING_FINAL_VERIFICATION'];

// ═════════════ One yes/no step ═════════════

/** A step with its state, who did it, and a button for the people who may tick it. */
export function StepRow({ detail, check }: { detail: OrderDetail; check: OrderCheck }) {
  const [open, setOpen] = useState(false);
  const [doneOn, setDoneOn] = useState(today());
  const [note, setNote] = useState('');
  const save = useSetCheck(detail.order.id);
  const toast = useToast();
  const confirm = useConfirm();
  const needsDetails = !!check.dateLabel || !!check.noteLabel;
  const errors = fieldErrors(save.error);

  const run = (done: boolean, extra: { doneOn?: string | null; note?: string | null } = {}) =>
    save.mutate(
      { key: check.key, done, ...extra },
      {
        onSuccess: () => {
          setOpen(false);
          toast(done ? `Done: ${check.label}` : `Re-opened: ${check.label}`, done ? 'success' : 'info');
        },
        // With the dialog open the message shows inside it.
        onError: (e) => {
          if (!open) toast(formError(e) ?? 'Could not save', 'error');
        },
      },
    );

  async function undo() {
    if (await confirm({ title: 'Undo this step?', message: `"${check.label}" will be marked as not done.`, confirmLabel: 'Undo' })) run(false);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    run(true, { doneOn: check.dateLabel ? doneOn || null : null, note: note.trim() || null });
  }

  const details = [
    check.doneOn && `${check.dateLabel ?? 'Date'}: ${formatDate(check.doneOn)}`,
    check.note,
    check.updatedByName && `${check.updatedByName}, ${formatDateTime(check.updatedAt)}`,
  ].filter(Boolean);

  return (
    <Box sx={{ py: 1.25 }}>
      <Stack direction="row" spacing={1.25} sx={{ alignItems: 'flex-start' }}>
        {check.done ? <CheckCircle color="success" fontSize="small" sx={{ mt: 0.25 }} /> : <RadioButtonUnchecked fontSize="small" sx={{ mt: 0.25, color: 'text.disabled' }} />}
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{check.label}</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary', wordBreak: 'break-word' }}>
            {check.done
              ? details.join(' · ')
              : check.waitingFor
                ? `After: ${check.waitingFor.toLowerCase()}`
                : check.canToggle
                  ? (check.hint ?? 'Not done yet')
                  : `Waiting for ${DEPARTMENT_LABEL[check.team]}`}
          </Typography>
        </Box>
        {check.canToggle &&
          (check.done ? (
            <Button size="small" color="inherit" onClick={undo} disabled={save.isPending} sx={{ flexShrink: 0 }}>
              Undo
            </Button>
          ) : (
            <Button size="small" variant="contained" onClick={() => (needsDetails ? setOpen(true) : run(true))} loading={save.isPending && !open} sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
              Mark done
            </Button>
          ))}
      </Stack>

      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="xs" fullWidth slotProps={{ paper: { component: 'form', onSubmit, noValidate: true } as object }}>
        <DialogTitle>{check.label}</DialogTitle>
        <DialogContent>
          {check.hint && <Typography sx={{ color: 'text.secondary', mb: 2 }}>{check.hint}</Typography>}
          {formError(save.error) && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {formError(save.error)}
            </Alert>
          )}
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            {check.dateLabel && (
              <TextField label={check.dateLabel} type="date" required={check.dateRequired} value={doneOn} onChange={(e) => setDoneOn(e.target.value)} error={!!errors.doneOn} helperText={errors.doneOn} />
            )}
            {check.noteLabel && <TextField label={check.noteLabel} value={note} onChange={(e) => setNote(e.target.value)} multiline minRows={2} slotProps={{ htmlInput: { maxLength: 500 } }} />}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button color="inherit" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" loading={save.isPending}>
            Mark done
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

// ═════════════ After the BL: courier, email, delivery ═════════════

/** The steps every team ticks after the BL is released. The order stays open until all of them are done. */
export function DeliveryStepsCard({ detail }: { detail: OrderDetail }) {
  const steps = detail.checks.filter((c) => c.delivery);
  const open = DELIVERY_STAGES.includes(detail.order.status);
  if (!open && !steps.some((s) => s.done)) return null;
  const mine = open && steps.some((s) => !s.done && s.canToggle);
  const left = steps.filter((s) => !s.done).length;
  return (
    <Card id="delivery-steps" sx={{ scrollMarginTop: 80, ...(mine ? actionCardSx : {}) }}>
      <CardContent>
        <Typography variant="subtitle1">Documents & delivery</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 0.5 }}>
          {!open
            ? 'Steps recorded after the Bill of Lading was released.'
            : left
              ? `The order stays open until every step is done. ${left} left.`
              : 'Every step is done. The order can be completed.'}
        </Typography>
        <Stack divider={<Divider />}>
          {steps.map((s) => (
            <StepRow key={s.key} detail={detail} check={s} />
          ))}
        </Stack>
      </CardContent>
    </Card>
  );
}

// ═════════════ Lab reports (optional, any time) ═════════════

export function LabReportsCard({ detail }: { detail: OrderDetail }) {
  const check = detail.checks.find((c) => c.key === 'LAB_REPORTS');
  const files = detail.documents.filter((d) => d.category === 'LAB_REPORT').length;
  if (!check || (!check.canToggle && !check.done && !files)) return null;
  return (
    <Card>
      <CardContent sx={{ pb: '12px !important' }}>
        <Typography variant="subtitle1">Lab reports</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Optional. {files ? `${files} lab report file${files > 1 ? 's' : ''} in Documents.` : 'Upload the files in Documents as “Lab report”.'}
        </Typography>
        <StepRow detail={detail} check={{ ...check, label: check.done ? 'Lab reports received' : 'Mark lab reports as received' }} />
      </CardContent>
    </Card>
  );
}

// ═════════════ Pre-shipment document checklist ═════════════

export function DocumentChecklistCard({ detail }: { detail: OrderDetail }) {
  const { documentChecklist: list, permissions } = detail;
  const run = useChecklist(detail.order.id);
  const toast = useToast();
  const confirm = useConfirm();
  const [label, setLabel] = useState('');
  const standard = useOptions().SHIPMENT_DOCUMENT;
  const canEdit = permissions.canEditChecklist;
  // Other teams see the list once Documentation has started ticking it.
  if (!canEdit && !list.some((i) => i.isDone)) return null;
  const onError = (e: unknown) => toast(fieldErrors(e).label ?? formError(e) ?? 'Could not save', 'error');
  const done = list.filter((i) => i.isDone).length;
  const suggestions = standard.filter((s) => !list.some((i) => i.label.toLowerCase() === s.toLowerCase()));

  function add(e: FormEvent) {
    e.preventDefault();
    if (!label.trim()) return;
    run.mutate({ add: label.trim().slice(0, 100) }, { onSuccess: () => setLabel(''), onError });
  }

  return (
    <Card id="document-checklist" sx={{ scrollMarginTop: 80 }}>
      <CardContent>
        <Typography variant="subtitle1">
          Pre-shipment documents ({done} of {list.length})
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
          {canEdit ? 'Tick each document when it is ready. Add or remove lines to fit this order.' : 'Documents prepared by the Documentation team for this order.'}
        </Typography>
        {!list.length && <Typography sx={{ color: 'text.secondary' }}>No documents on the list.</Typography>}
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, columnGap: 2 }}>
          {list.map((i) => (
            <Stack key={i.id} direction="row" sx={{ alignItems: 'center', minWidth: 0 }}>
              <Checkbox
                checked={i.isDone}
                disabled={!canEdit || run.isPending}
                onChange={(e) => run.mutate({ id: i.id, isDone: e.target.checked }, { onError })}
                slotProps={{ input: { 'aria-label': i.label } }}
              />
              <Tooltip title={i.isDone && i.doneByName ? `${i.doneByName}, ${formatDateTime(i.doneAt)}` : ''}>
                <Typography sx={{ flex: 1, minWidth: 0, wordBreak: 'break-word', color: i.isDone ? 'text.primary' : 'text.secondary', fontWeight: i.isDone ? 600 : 400, fontSize: 14 }}>
                  {i.label}
                </Typography>
              </Tooltip>
              {canEdit && (
                <Tooltip title="Not needed for this order">
                  <IconButton
                    size="small"
                    aria-label={`Remove ${i.label}`}
                    onClick={async () => {
                      if (await confirm({ title: `Remove "${i.label}"?`, message: 'It is removed from this order only.', confirmLabel: 'Remove', danger: true })) {
                        run.mutate({ remove: i.id }, { onError });
                      }
                    }}
                  >
                    <DeleteOutlined fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
            </Stack>
          ))}
        </Box>
        {canEdit && (
          <Stack component="form" onSubmit={add} direction="row" spacing={1} sx={{ mt: 1.5, alignItems: 'flex-end' }}>
            <Autocomplete
              freeSolo
              fullWidth
              size="small"
              options={suggestions}
              inputValue={label}
              onInputChange={(_, v) => setLabel(v)}
              renderInput={(p) => <TextField {...p} label="Add a document" />}
            />
            <Button type="submit" variant="outlined" startIcon={<AddOutlined />} disabled={!label.trim() || run.isPending} sx={{ flexShrink: 0, minHeight: 40 }}>
              Add
            </Button>
          </Stack>
        )}
      </CardContent>
    </Card>
  );
}

// ═════════════ Review (Sales, after delivery) ═════════════

export function ReviewCard({ detail }: { detail: OrderDetail }) {
  const { order, permissions } = detail;
  const [editing, setEditing] = useState(false);
  const [rating, setRating] = useState<number | null>(order.reviewRating);
  const [text, setText] = useState(order.reviewText ?? '');
  const save = useSaveReview(order.id);
  const toast = useToast();
  const errors = fieldErrors(save.error);
  if (!order.reviewText && !permissions.canReview) return null;
  const showForm = permissions.canReview && (editing || !order.reviewText);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    save.mutate({ rating, text: text.trim() }, { onSuccess: () => { setEditing(false); toast('Review saved'); } });
  }

  return (
    <Card sx={permissions.canReview && !order.reviewText ? actionCardSx : undefined}>
      <CardContent>
        <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
          <Typography variant="subtitle1">Order review</Typography>
          {permissions.canReview && order.reviewText && !editing && (
            <Button size="small" startIcon={<EditOutlined />} onClick={() => setEditing(true)}>
              Edit
            </Button>
          )}
        </Stack>
        {showForm ? (
          <Box component="form" onSubmit={onSubmit} noValidate>
            <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
              How did this order go, now that the customer has received it?
            </Typography>
            {formError(save.error) && (
              <Alert severity="error" sx={{ mb: 2 }}>
                {formError(save.error)}
              </Alert>
            )}
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 2 }}>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                Rating
              </Typography>
              <Rating value={rating} onChange={(_, v) => setRating(v)} aria-label="Rating, 1 to 5" />
            </Stack>
            <TextField label="Review" required multiline minRows={3} value={text} onChange={(e) => setText(e.target.value)} error={!!errors.text} helperText={errors.text ?? "Customer's feedback, problems, and what to do differently next time."} />
            <Stack direction="row" spacing={1} sx={{ mt: 2 }}>
              <Button type="submit" variant="contained" loading={save.isPending} disabled={text.trim().length < 3}>
                Save review
              </Button>
              {editing && (
                <Button color="inherit" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              )}
            </Stack>
          </Box>
        ) : (
          <>
            {order.reviewRating && <Rating value={order.reviewRating} readOnly size="small" sx={{ mt: 0.5 }} aria-label={`Rating ${order.reviewRating} of 5`} />}
            <Typography sx={{ whiteSpace: 'pre-line', mt: 0.5 }}>{order.reviewText}</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.75 }}>
              {order.reviewedByName}, {formatDateTime(order.reviewedAt)}
            </Typography>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ═════════════ Amounts payable (Accounts / Sales, any time while the order is open) ═════════════

export function EditAmountsButton({ detail }: { detail: OrderDetail }) {
  const { order, permissions } = detail;
  const [open, setOpen] = useState(false);
  const num = (v?: string) => (Number(v ?? 0) ? String(Number(v)) : '0');
  const [v, setV] = useState({ advanceAmount: '', balanceAmount: '', shippingCharge: '', remarks: '' });
  const save = useSaveAmounts(order.id);
  const toast = useToast();
  const errors = fieldErrors(save.error);
  // Saved with the order, so it still holds after the incoterm is renamed or removed from the list.
  // Sea freight included (CIF, DAP, DDP): a shipping charge can be entered, it is optional. FOB has none;
  // an older order that already carries one can still have it corrected or taken off.
  const freightIncluded = order.freightIncluded;
  const showShipping = freightIncluded || Number(order.shippingCharge ?? 0) > 0;
  if (!permissions.canEditAmounts) return null;
  const symbol = currencySymbol(order.currency);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });
  const n = (s: string) => (Number.isNaN(parseNum(s)) ? (undefined as unknown as number) : parseNum(s));
  const products = Number(order.totalValue ?? 0) - Number(order.shippingCharge ?? 0);
  const newTotal = products + (Number.isNaN(parseNum(v.shippingCharge)) ? 0 : parseNum(v.shippingCharge));

  function start() {
    save.reset();
    setV({ advanceAmount: num(order.advanceAmount), balanceAmount: num(order.balanceAmount), shippingCharge: num(order.shippingCharge), remarks: '' });
    setOpen(true);
  }
  function onSubmit(e: FormEvent) {
    e.preventDefault();
    save.mutate(
      { advanceAmount: n(v.advanceAmount), balanceAmount: n(v.balanceAmount), shippingCharge: n(v.shippingCharge), remarks: v.remarks.trim() || null },
      { onSuccess: () => { setOpen(false); toast('Amounts updated'); } },
    );
  }
  const field = (k: 'advanceAmount' | 'balanceAmount' | 'shippingCharge', label: string, hint?: string) => (
    <TextField label={`${label} (${symbol})`} value={v[k]} onChange={set(k)} error={!!errors[k]} helperText={errors[k] ?? hint} slotProps={{ htmlInput: { inputMode: 'decimal' } }} />
  );

  return (
    <>
      <Button size="small" startIcon={<EditOutlined />} onClick={start} sx={{ ml: -0.5 }}>
        Change amounts
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="xs" fullWidth slotProps={{ paper: { component: 'form', onSubmit, noValidate: true } as object }}>
        <DialogTitle>Change amounts payable</DialogTitle>
        <DialogContent>
          <Typography sx={{ color: 'text.secondary', mb: 2 }}>
            Enter what the customer actually has to pay. The amounts do not have to add up to the order total. The change is recorded in the audit log.
            Raising an amount after its payment is approved shows as outstanding in reports.
          </Typography>
          {formError(save.error) && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {formError(save.error)}
            </Alert>
          )}
          <Grid container spacing={2}>
            <Grid size={12}>{field('advanceAmount', 'Advance payable')}</Grid>
            <Grid size={12}>{field('balanceAmount', 'Balance payable')}</Grid>
            {showShipping && (
              <Grid size={12}>
                {field(
                  'shippingCharge',
                  'Shipping charge',
                  `${freightIncluded ? 'Optional. ' : `${order.incoterm ?? 'This incoterm'} does not include sea freight: the charge can only be lowered or removed. `}Order total becomes ${formatMoney(newTotal, order.currency)} (products + shipping)`,
                )}
              </Grid>
            )}
            <Grid size={12}>
              <TextField label="Reason" multiline minRows={2} value={v.remarks} onChange={set('remarks')} placeholder="e.g. short shipment, bank charges, revised invoice" />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button color="inherit" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" loading={save.isPending}>
            Save amounts
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
