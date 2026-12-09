/**
 * Order-page cards for the change update of 2026-12-08:
 * part shipments, the invoice check before the BL release, refunds, and the booking details of a shipment
 * (freight forwarder, number of containers).
 */
import { useState, type FormEvent } from 'react';
import { Link as RouterLink } from 'react-router';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import AddOutlined from '@mui/icons-material/AddOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import { useRefundAction, type OrderDetail, type Refund } from '../../api/orders';
import { useSaveBooking } from '../../api/stages';
import { fieldErrors, formError } from '../../lib/formErrors';
import { formatDate, formatDateTime, formatMoney } from '../../lib/format';
import { currencySymbol, parseNum } from '../../lib/money';
import { useConfirm, useToast } from '../../components/useToast';
import StatusChip from '../../components/StatusChip';
import { ORDER_LINK_COLOR } from '../../theme';
import { StepRow } from './FlowCards';

const actionCardSx = { border: '2px solid', borderColor: 'primary.main' } as const;
const today = () => new Date().toLocaleDateString('en-CA');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ═════════════ Part shipments ═════════════

/** Every shipment of the order. Shown when the order goes in parts, or when containers are still to be planned. */
export function ShipmentsCard({ detail }: { detail: OrderDetail }) {
  const { order, shipment, permissions } = detail;
  const { list, containersTotal: total, containersPlanned: planned, containersShipped: shipped, containersLeft: left } = shipment;
  if (list.length < 2 && !left) return null;
  return (
    <Card id="shipments" sx={{ scrollMarginTop: 80 }}>
      <CardContent>
        <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', gap: 1, mb: 0.5 }}>
          <Typography variant="subtitle1">Shipments ({list.length})</Typography>
          {permissions.canAddShipment && (
            <Button startIcon={<AddOutlined />} component={RouterLink} to={`/sales/orders/new?shipmentOf=${order.id}`} sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
              Add next shipment
            </Button>
          )}
        </Stack>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
          {total != null ? `${plural(total, 'container')} on the order · ${shipped} sent · ` : ''}
          {left > 0 ? `${left} not in a shipment yet` : `all ${planned} planned`}. Each shipment goes through the full process on its own; the order is finished when
          every container is sent.
        </Typography>
        <Stack divider={<Divider />}>
          {list.map((s) => {
            const current = s.id === order.id;
            return (
              <Stack key={s.id} direction="row" spacing={1.25} sx={{ py: 1, alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
                <Typography sx={{ fontWeight: 600, minWidth: 92 }}>Shipment {s.shipmentNo}</Typography>
                {current ? (
                  <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{s.orderNo}</Typography>
                ) : (
                  <Typography component={RouterLink} to={`/orders/${s.id}`} sx={{ fontWeight: 600, fontSize: 14, color: ORDER_LINK_COLOR, textDecoration: 'none', '&:hover': { textDecoration: 'underline' } }}>
                    {s.orderNo}
                  </Typography>
                )}
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {s.containers != null ? plural(s.containers, 'container') : 'Containers not set'}
                  {s.booked ? ` · ${s.booked} booked` : ''}
                </Typography>
                <Box sx={{ ml: 'auto !important' }}>
                  <StatusChip status={s.status} />
                </Box>
                {current && <Chip size="small" variant="outlined" label="This one" />}
              </Stack>
            );
          })}
        </Stack>
      </CardContent>
    </Card>
  );
}

// ═════════════ Booking details of the shipment (Documentation) ═════════════

/** Freight forwarder and the number of containers in this shipment; shown at the top of the containers card. */
export function BookingDetails({ detail }: { detail: OrderDetail }) {
  const { order, permissions, containers } = detail;
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ forwarderName: '', shipmentContainers: '' });
  const save = useSaveBooking(order.id);
  const toast = useToast();
  const errors = fieldErrors(save.error);
  if (!permissions.canEditBooking && !order.forwarderName && order.shipmentContainers == null) return null;

  function start() {
    save.reset();
    setV({ forwarderName: order.forwarderName ?? '', shipmentContainers: order.shipmentContainers != null ? String(order.shipmentContainers) : '' });
    setOpen(true);
  }
  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const n = v.shipmentContainers.trim();
    save.mutate(
      { forwarderName: v.forwarderName.trim() || null, shipmentContainers: n ? (/^\d+$/.test(n) ? Number(n) : (n as unknown as number)) : null },
      { onSuccess: () => { setOpen(false); toast('Booking details saved'); } },
    );
  }

  return (
    <Box sx={{ bgcolor: 'background.default', borderRadius: '14px', p: 1.5, mb: 1.5 }}>
      <Stack direction="row" spacing={2} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.5, sm: 3 }} sx={{ minWidth: 0 }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              Freight forwarder
            </Typography>
            <Typography sx={{ fontWeight: 600, wordBreak: 'break-word', color: order.forwarderName ? 'text.primary' : 'text.disabled' }}>
              {order.forwarderName ?? 'Not entered yet'}
            </Typography>
          </Box>
          <Box>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              Containers in this shipment
            </Typography>
            <Typography sx={{ fontWeight: 600 }}>
              {order.shipmentContainers ?? '—'}
              {order.containersTotal != null && order.containersTotal !== order.shipmentContainers ? ` of ${order.containersTotal} on the order` : ''}
            </Typography>
          </Box>
        </Stack>
        {permissions.canEditBooking && (
          <Button size="small" startIcon={<EditOutlined />} onClick={start} sx={{ flexShrink: 0 }}>
            Edit
          </Button>
        )}
      </Stack>

      <Dialog open={open} onClose={() => setOpen(false)} maxWidth="xs" fullWidth slotProps={{ paper: { component: 'form', onSubmit, noValidate: true } as object }}>
        <DialogTitle>Booking details</DialogTitle>
        <DialogContent>
          {formError(save.error) && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {formError(save.error)}
            </Alert>
          )}
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            <TextField
              label="Freight forwarder (company name)"
              value={v.forwarderName}
              onChange={(e) => setV({ ...v, forwarderName: e.target.value })}
              error={!!errors.forwarderName}
              helperText={errors.forwarderName ?? 'Needed before the order moves on after the BL release'}
              slotProps={{ htmlInput: { maxLength: 150 } }}
            />
            <TextField
              label="Containers in this shipment"
              value={v.shipmentContainers}
              onChange={(e) => setV({ ...v, shipmentContainers: e.target.value })}
              error={!!errors.shipmentContainers}
              helperText={
                errors.shipmentContainers ??
                `One slot per container; ${containers.length} entered so far. If fewer go now than planned, the rest stays on the order for a later shipment that Sales registers.`
              }
              slotProps={{ htmlInput: { inputMode: 'numeric' } }}
            />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button color="inherit" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" loading={save.isPending}>
            Save
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

// ═════════════ Invoice check before the BL release ═════════════

/** Documentation checks the invoice, the sales associate confirms it; only then can the BL be released. */
export function InvoiceCheckCard({ detail }: { detail: OrderDetail }) {
  const steps = detail.checks.filter((c) => c.stage === 'release');
  if (!steps.length) return null;
  const atRelease = detail.order.status === 'AWAITING_DOCUMENT_RELEASE';
  if (!atRelease && !steps.some((s) => s.done || s.canToggle)) return null;
  const mine = steps.some((s) => !s.done && s.canToggle && !s.waitingFor);
  const allDone = steps.every((s) => s.done);
  return (
    <Card id="invoice-check" sx={{ scrollMarginTop: 80, ...(mine ? actionCardSx : {}) }}>
      <CardContent sx={{ pb: '12px !important' }}>
        <Typography variant="subtitle1">Invoice check</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 0.5 }}>
          {allDone
            ? 'The invoice is checked and confirmed. The Bill of Lading can be released.'
            : 'Documentation checks the invoice, then the sales associate confirms it. The Bill of Lading can be released only after that.'}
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

// ═════════════ Refund ═════════════

const REFUND_CHIP: Record<Refund['status'], { label: string; color: 'warning' | 'info' | 'success' | 'error' | 'default' }> = {
  REQUESTED: { label: 'Waiting for Accounts', color: 'warning' },
  APPROVED: { label: 'Approved · to be paid', color: 'info' },
  REJECTED: { label: 'Rejected', color: 'error' },
  REFUNDED: { label: 'Paid · Sales to close', color: 'success' },
  CLOSED: { label: 'Closed', color: 'default' },
};
const OPEN_REFUND: Refund['status'][] = ['REQUESTED', 'APPROVED', 'REFUNDED'];

type RefundDialog = 'request' | 'APPROVED' | 'REJECTED' | 'refunded' | null;

/**
 * Sales enters the refund amount → Accounts approves → Accounts confirms it was paid → Sales closes it.
 * While a refund is open the order cannot be completed.
 */
export function RefundCard({ detail }: { detail: OrderDetail }) {
  const { order, refunds, permissions: p } = detail;
  const [dialog, setDialog] = useState<RefundDialog>(null);
  const [v, setV] = useState({ amount: '', reason: '', remarks: '', refundedOn: today(), reference: '' });
  const run = useRefundAction(order.id);
  const toast = useToast();
  const confirm = useConfirm();
  const errors = fieldErrors(run.error);
  const open = refunds.find((r) => OPEN_REFUND.includes(r.status));
  // Sales can ask once money has come in on the order.
  const canAsk = p.canRequestRefund && Number(order.receivedAmount ?? 0) > 0;
  if (!refunds.length && !canAsk) return null;
  const m = (x?: string | number | null) => formatMoney(x, order.currency);
  const myTurn = p.canDecideRefund || p.canConfirmRefund || p.canCloseRefund;
  const paid = refunds.filter((r) => r.status === 'REFUNDED' || r.status === 'CLOSED').reduce((n, r) => n + Number(r.amount), 0);

  function show(d: RefundDialog) {
    run.reset();
    setV({ amount: '', reason: '', remarks: '', refundedOn: today(), reference: '' });
    setDialog(d);
  }
  const done = (message: string) => ({ onSuccess: () => { setDialog(null); toast(message); } });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (dialog === 'request') {
      const amount = parseNum(v.amount);
      run.mutate({ action: 'request', amount: Number.isNaN(amount) ? (undefined as unknown as number) : amount, reason: v.reason.trim() }, done('Refund sent to Accounts for approval'));
    } else if (dialog === 'refunded' && open) {
      run.mutate({ action: 'refunded', id: open.id, refundedOn: v.refundedOn || null, reference: v.reference.trim() || null }, done('Refund marked as paid. Sales can close it.'));
    } else if ((dialog === 'APPROVED' || dialog === 'REJECTED') && open) {
      run.mutate({ action: 'decide', id: open.id, decision: dialog, remarks: v.remarks.trim() || null }, done(dialog === 'APPROVED' ? 'Refund approved' : 'Refund rejected'));
    }
  }
  async function close() {
    if (!open) return;
    if (await confirm({ title: 'Close this refund?', message: `${m(open.amount)} has been paid back to the customer. Closing it finishes the refund.`, confirmLabel: 'Close refund' })) {
      run.mutate({ action: 'close', id: open.id }, { onSuccess: () => toast('Refund closed'), onError: (e) => toast(formError(e) ?? 'Could not close the refund', 'error') });
    }
  }

  return (
    <Card id="refund" sx={{ scrollMarginTop: 80, ...(myTurn ? actionCardSx : {}) }}>
      <CardContent>
        <Typography variant="subtitle1">Refund</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
          {open
            ? 'Sales asks, Accounts approves and pays, Sales closes. The order cannot be completed while a refund is open.'
            : paid > 0
              ? `Refunded so far: ${m(paid)}.`
              : 'Sales enters the refund amount, Accounts approves it and confirms the payment, then Sales closes it.'}
        </Typography>
        <Stack spacing={1.5}>
          {refunds.map((r) => (
            <Box key={r.id} sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '14px', p: 1.5 }}>
              <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <Typography sx={{ fontWeight: 600 }}>{formatMoney(r.amount, r.currency)}</Typography>
                <Chip size="small" variant="outlined" label={REFUND_CHIP[r.status].label} color={REFUND_CHIP[r.status].color} />
              </Stack>
              <Typography variant="body2" sx={{ mt: 0.5, whiteSpace: 'pre-line', wordBreak: 'break-word' }}>
                {r.reason}
              </Typography>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                Asked by {r.requestedByName}, {formatDateTime(r.requestedAt)}
              </Typography>
              {r.decidedAt && (
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {r.status === 'REJECTED' ? 'Rejected' : 'Approved'} by {r.decidedByName}, {formatDateTime(r.decidedAt)}
                  {r.decisionRemarks ? ` · ${r.decisionRemarks}` : ''}
                </Typography>
              )}
              {r.refundedAt && (
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  Paid on {formatDate(r.refundedOn)}
                  {r.refundReference ? ` · Ref ${r.refundReference}` : ''} · confirmed by {r.refundedByName}
                </Typography>
              )}
              {r.closedAt && (
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  Closed by {r.closedByName}, {formatDateTime(r.closedAt)}
                </Typography>
              )}
            </Box>
          ))}
        </Stack>

        {p.canDecideRefund && (
          <Stack direction="row" spacing={1.5} sx={{ mt: 2 }}>
            <Button variant="outlined" color="error" onClick={() => show('REJECTED')} sx={{ flex: 1, minHeight: 38 }}>
              Reject
            </Button>
            <Button variant="contained" onClick={() => show('APPROVED')} sx={{ flex: 1, minHeight: 38 }}>
              Approve refund
            </Button>
          </Stack>
        )}
        {p.canConfirmRefund && (
          <Button variant="contained" fullWidth onClick={() => show('refunded')} sx={{ mt: 2, minHeight: 38 }}>
            Confirm refund paid
          </Button>
        )}
        {p.canCloseRefund && (
          <Button variant="contained" fullWidth onClick={close} loading={run.isPending && !dialog} sx={{ mt: 2, minHeight: 38 }}>
            Close refund
          </Button>
        )}
        {canAsk && (
          <Button variant="outlined" fullWidth onClick={() => show('request')} sx={{ mt: refunds.length ? 2 : 0, minHeight: 38 }}>
            {refunds.length ? 'Ask for another refund' : 'Ask for a refund'}
          </Button>
        )}
      </CardContent>

      <Dialog open={!!dialog} onClose={() => setDialog(null)} maxWidth="xs" fullWidth slotProps={{ paper: { component: 'form', onSubmit, noValidate: true } as object }}>
        <DialogTitle>
          {dialog === 'request' ? 'Ask for a refund' : dialog === 'refunded' ? 'Confirm refund paid' : dialog === 'APPROVED' ? 'Approve refund?' : 'Reject refund?'}
        </DialogTitle>
        <DialogContent>
          {formError(run.error) && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {formError(run.error)}
            </Alert>
          )}
          {dialog === 'request' && (
            <Stack spacing={2} sx={{ pt: 0.5 }}>
              <Typography sx={{ color: 'text.secondary' }}>
                Received on this order: {m(order.receivedAmount)}
                {paid > 0 ? ` · already refunded ${m(paid)}` : ''}. Accounts approves the refund before it is paid.
              </Typography>
              <TextField
                label={`Refund amount (${currencySymbol(order.currency)})`}
                required
                autoFocus
                value={v.amount}
                onChange={(e) => setV({ ...v, amount: e.target.value })}
                error={!!errors.amount}
                helperText={errors.amount}
                slotProps={{ htmlInput: { inputMode: 'decimal' } }}
              />
              <TextField label="Reason" required multiline minRows={2} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} error={!!errors.reason} helperText={errors.reason} />
            </Stack>
          )}
          {(dialog === 'APPROVED' || dialog === 'REJECTED') && open && (
            <Stack spacing={2} sx={{ pt: 0.5 }}>
              <Typography>
                {dialog === 'APPROVED'
                  ? `${m(open.amount)} will be paid back to the customer. After paying it, come back and confirm the refund.`
                  : `The refund of ${m(open.amount)} is refused. Sales sees your reason.`}
              </Typography>
              <TextField
                label={dialog === 'REJECTED' ? 'Reason' : 'Remarks'}
                required={dialog === 'REJECTED'}
                multiline
                minRows={2}
                value={v.remarks}
                onChange={(e) => setV({ ...v, remarks: e.target.value })}
                error={!!errors.remarks}
                helperText={errors.remarks}
              />
            </Stack>
          )}
          {dialog === 'refunded' && open && (
            <Stack spacing={2} sx={{ pt: 0.5 }}>
              <Typography>Confirm that {m(open.amount)} has been paid back to the customer.</Typography>
              <TextField label="Refunded on" type="date" required value={v.refundedOn} onChange={(e) => setV({ ...v, refundedOn: e.target.value })} error={!!errors.refundedOn} helperText={errors.refundedOn} />
              <TextField label="Bank reference" value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} slotProps={{ htmlInput: { maxLength: 100 } }} />
            </Stack>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button color="inherit" onClick={() => setDialog(null)}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" color={dialog === 'REJECTED' ? 'error' : 'primary'} loading={run.isPending}>
            {dialog === 'request' ? 'Send to Accounts' : dialog === 'refunded' ? 'Confirm paid' : dialog === 'APPROVED' ? 'Yes, approve' : 'Yes, reject'}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}
