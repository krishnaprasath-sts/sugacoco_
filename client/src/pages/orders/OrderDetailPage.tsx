import { useEffect, useState } from 'react';
import { Link as RouterLink, useNavigate, useParams } from 'react-router';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Divider,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import EditOutlined from '@mui/icons-material/EditOutlined';
import LinkOutlined from '@mui/icons-material/LinkOutlined';
import PaymentsOutlined from '@mui/icons-material/PaymentsOutlined';
import LockOutlined from '@mui/icons-material/LockOutlined';
import DescriptionOutlined from '@mui/icons-material/DescriptionOutlined';
import { useOrder, type OrderDetail, type Payment } from '../../api/orders';
import { useMe } from '../../auth/useAuth';
import { can, DEPARTMENT_LABEL, type Department } from '../../auth/roles';
import { homePath, ordersListFor } from '../../nav/navConfig';
import { STATUS, PACKAGING_STATUS_LABEL, QC_STATUS_LABEL, isLocked } from '../../workflow/statuses';
import { formatDate, formatDateTime, formatMoney } from '../../lib/format';
import { formError } from '../../lib/formErrors';
import { apiUrl } from '../../lib/api';
import StatusChip from '../../components/StatusChip';
import PageHeader from '../../components/PageHeader';
import DocumentsCard from './DocumentsCard';
import PdfDownloadButton from './PdfDownloadButton';
import RecordAdvanceDialog from './RecordAdvanceDialog';
import VerifyPaymentCard from './VerifyPaymentCard';
import QcUpdateCard from './QcUpdateCard';
import QcHistoryCard from './QcHistoryCard';
import {
  ApplyCreditButton,
  BillReleaseCard,
  CancelOrderButton,
  ClosureCard,
  ConfirmNoPaymentCard,
  ContainersCard,
  PackagingHistoryCard,
  PackagingUpdateCard,
  TrackingLinkCard,
} from './StageCards';
import { DeliveryStepsCard, DocumentChecklistCard, EditAmountsButton, LabReportsCard, ReviewCard } from './FlowCards';
import { InvoiceCheckCard, RefundCard, ShipmentsCard } from './ShipmentCards';

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <Stack direction="row" sx={{ justifyContent: 'space-between', gap: 2 }}>
      <Typography sx={{ color: 'text.secondary' }}>{label}</Typography>
      <Typography component="div" sx={{ textAlign: 'right', fontWeight: 500 }}>
        {value ?? '—'}
      </Typography>
    </Stack>
  );
}

/** Every container of the shipment is entered and has gated in: Documentation's part is done until the balance is in. */
const allGated = (d: OrderDetail) =>
  d.containers.length > 0 && d.containers.every((c) => c.gateInDate) && (d.order.shipmentContainers == null || d.containers.length >= d.order.shipmentContainers);
/** Containers of this shipment that are not entered yet (one slot per container). */
const emptySlots = (d: OrderDetail) => (d.order.shipmentContainers == null ? 0 : Math.max(0, d.order.shipmentContainers - d.containers.length));
/** Waiting on Sales for the balance (or on Accounts when no balance is due) although Documentation owns the stage. */
const balanceHandoff = (d: OrderDetail) => d.order.status === 'DOCUMENTATION_IN_PROGRESS' && allGated(d);
/** After the BL is released: the delivery steps still open, in the order they are usually done. */
const openDeliverySteps = (d: OrderDetail) => d.checks.filter((c) => c.delivery && !c.done);

/** Which department acts next. */
function waitingOn(d: OrderDetail): Department {
  // The server works this out (it knows the amounts even when this user may not see them).
  return d.nextTeam ?? STATUS[d.order.status].owner!;
}

/** Shown to people who are waiting on another department, when the stage name alone does not say why. */
function handoffNote(d: OrderDetail): string | null {
  if (d.advanceWaitingForSales) {
    return 'Sales has not recorded the advance payment yet. The Approve option appears here once Sales records it with the SWIFT copy.';
  }
  if (balanceHandoff(d)) {
    return d.nextTeam === 'ACCOUNTS'
      ? 'All containers have gated in and no balance is payable. Accounts confirms it, then the Bill of Lading can be released.'
      : 'All containers have gated in. The Bill of Lading is released once the balance payment is approved.';
  }
  if ((d.order.status === 'ADVANCE_REJECTED' || d.order.status === 'BALANCE_REJECTED') && d.nextTeam === 'ACCOUNTS') {
    return 'Nothing is payable any more. Accounts confirms it so the order can move on.';
  }
  if (d.order.status === 'DOCUMENTATION_IN_PROGRESS') return 'Documentation is loading the containers and recording gate-in.';
  if (d.order.status === 'AWAITING_DOCUMENT_RELEASE') {
    return d.nextTeam === 'SALES'
      ? 'Documentation has checked the invoice. The sales associate confirms it, then the Bill of Lading is released.'
      : 'The balance is approved. Documentation checks the invoice and, once Sales confirms it, releases the Bill of Lading.';
  }
  if (d.order.status === 'AWAITING_DELIVERY') {
    const open = openDeliverySteps(d).map((c) => c.label.toLowerCase());
    return `The order stays open until delivery. Still to do: ${open.join('; ')}.`;
  }
  if (d.order.status === 'AWAITING_FINAL_VERIFICATION') return 'The customer has collected the shipment. Accounts completes the order.';
  return null;
}

/** What the person whose turn it is should do next, in plain words. */
function nextStep(d: OrderDetail): string | null {
  const { order, permissions: p } = d;
  switch (order.status) {
    case 'AWAITING_ADVANCE_VERIFICATION':
      if (d.advanceWaitingForSales) return 'Record the advance payment and attach the SWIFT copy. Accounts can approve it only after that.';
      if (d.missingAtAdvance.length && !p.uploadCategories.includes('PI')) return `Sales still has to attach: ${d.missingAtAdvance.join(', ')}. Then the advance can be approved.`;
      return p.confirmNoPaymentType === 'ADVANCE' ? 'No advance is payable. Confirm it to send the order to QC.' : 'Check the advance in the bank, then approve or reject it.';
    case 'AWAITING_QC':
      return 'Start QC: record the sourcing and quality status.';
    case 'QC_IN_PROGRESS':
    case 'WAITING_FOR_MATERIALS':
    case 'AWAITING_QUALITY_CHECK':
      return 'Update QC progress. Mark it Ready once materials are sourced and quality has passed.';
    case 'AWAITING_PACKAGING':
      return 'Start packaging and record the start date.';
    case 'PACKAGING_IN_PROGRESS':
    case 'PACKAGING_ON_HOLD':
    case 'PACKAGING_ISSUE':
      return 'Update packaging progress. Mark it Completed with the packed quantity when done.';
    case 'READY_FOR_DOCUMENTATION':
      if (d.containers.length && emptySlots(d)) return `Packaging is done. ${emptySlots(d)} of this shipment's ${d.order.shipmentContainers} containers are not entered yet. Add them, then the loading and gate-in dates.`;
      return d.containers.length
        ? 'Packaging is done. Add the loading date, then the gate-in date, for each container.'
        : 'Add the container booking. Then add the loading date and the gate-in date.';
    case 'DOCUMENTATION_IN_PROGRESS':
      if (p.canRecordBalance) return 'All containers have gated in. Record the balance payment.';
      if (p.confirmNoPaymentType === 'BALANCE') return 'All containers have gated in and no balance is payable. Confirm it so the BL can be released.';
      if (emptySlots(d)) return `${emptySlots(d)} of this shipment's ${d.order.shipmentContainers} containers are not entered yet. Add them with their loading and gate-in dates, or lower “Containers in this shipment” if fewer are going.`;
      return 'Add the loading date and the gate-in date for every container (edit a container to add them). Sales records the balance once all have gated in.';
    case 'AWAITING_BALANCE_VERIFICATION':
      return 'Check the balance payment in the bank, then approve or reject it.';
    case 'ADVANCE_REJECTED':
    case 'BALANCE_REJECTED':
      return p.confirmNoPaymentType ? 'Nothing is payable any more. Confirm it to move the order on.' : null;
    case 'AWAITING_DOCUMENT_RELEASE': {
      const gated = allGated(d);
      const released = d.billReleases.some((b) => b.releaseStatus === 'RELEASED');
      // Invoice check first: Documentation checks it, the sales associate confirms it.
      const checked = d.checks.find((c) => c.key === 'INVOICE_CHECKED');
      const confirmed = d.checks.find((c) => c.key === 'INVOICE_CONFIRMED');
      if (checked && !checked.done) return 'Check the invoice and mark it under “Invoice check”. The Bill of Lading can be released after the sales associate confirms it.';
      if (confirmed && !confirmed.done) {
        return confirmed.canToggle
          ? 'Documentation has checked the invoice. Confirm it under “Invoice check” so the Bill of Lading can be released.'
          : 'The invoice is checked. Waiting for the sales associate to confirm it.';
      }
      if (gated && released && !d.order.forwarderName) return 'The Bill of Lading is released. Enter the freight forwarder under Container booking, then move the order on.';
      if (gated && released) return 'The Bill of Lading is released. Move the order on to courier and delivery.';
      if (gated) return 'The balance is approved. Record the Bill of Lading release (with the BL type).';
      return 'Add the gate-in date for each container, then record the Bill of Lading release.';
    }
    case 'AWAITING_DELIVERY': {
      const mine = openDeliverySteps(d).filter((c) => c.canToggle).map((c) => c.label.toLowerCase());
      return mine.length ? `Mark when done: ${mine.join('; ')}.` : null;
    }
    case 'AWAITING_FINAL_VERIFICATION':
      return 'The customer has collected the shipment. Go through the list, then switch on “Order completed”.';
    default:
      return null;
  }
}

const PAYMENT_CHIP: Record<Payment['status'], { label: string; color: 'warning' | 'success' | 'error' }> = {
  PENDING: { label: 'Waiting for Accounts', color: 'warning' },
  APPROVED: { label: 'Verified', color: 'success' },
  REJECTED: { label: 'Rejected', color: 'error' },
};

export default function OrderDetailPage() {
  const id = Number(useParams().id);
  const validId = Number.isInteger(id) && id > 0;
  const { data, isPending, error, refetch } = useOrder(validId ? id : 0);
  const { data: me } = useMe();
  const navigate = useNavigate();
  const [recording, setRecording] = useState<'ADVANCE' | 'BALANCE' | null>(null);
  // Links like /orders/5#documents jump to that card once the order has loaded.
  const loaded = !!data;
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (loaded && hash) setTimeout(() => document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' }), 100);
  }, [loaded]);
  const home = me ? homePath(me) : '/';

  if (!validId) {
    return (
      <Alert severity="warning" action={<Button color="inherit" size="small" component={RouterLink} to={home}>Go to my dashboard</Button>}>
        This order link is not valid.
      </Alert>
    );
  }
  if (error) {
    return (
      <Alert
        severity="error"
        action={
          <Stack direction="row" spacing={1}>
            <Button color="inherit" size="small" onClick={() => refetch()}>Retry</Button>
            <Button color="inherit" size="small" component={RouterLink} to={home}>Dashboard</Button>
          </Stack>
        }
      >
        {formError(error)}
      </Alert>
    );
  }
  if (isPending || !data) return <Skeleton variant="rounded" height={420} />;

  const { order, customer, items, history, permissions } = data;
  const status = STATUS[order.status];
  const locked = isLocked(order.status);
  // Came here from another screen in the app? "Back" returns there (keeps filters/search). Otherwise go to the role's list.
  const cameFromApp = ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0;
  const roleBack = ordersListFor(me);
  const back = cameFromApp ? { to: roleBack.to, label: 'Back', onClick: () => navigate(-1) } : roleBack;
  const atRelease = permissions.canRelease && order.status === 'AWAITING_DOCUMENT_RELEASE';
  const deliveryTurn = order.status === 'AWAITING_DELIVERY' && permissions.yourTurn;
  // Invoice check waiting for this user; a refund this user has to approve, pay or close.
  const invoiceTurn = data.checks.some((c) => c.stage === 'release' && !c.done && c.canToggle && !c.waitingFor);
  const refundTurn = permissions.canDecideRefund || permissions.canConfirmRefund || permissions.canCloseRefund;
  const shipments = data.shipment.list;
  const actionCardFirst =
    invoiceTurn ||
    refundTurn ||
    !!permissions.verifyPaymentId ||
    !!permissions.confirmNoPaymentType ||
    permissions.canUpdateQc ||
    permissions.canUpdatePackaging ||
    atRelease ||
    deliveryTurn ||
    permissions.canClose;
  // Sales: what Accounts is waiting for before the advance can be approved.
  const attachFirst = data.missingAtAdvance.length > 0 && permissions.uploadCategories.includes('PI');
  // Latest rejection, shown to Sales so they know what to fix.
  const rejected = order.status === 'ADVANCE_REJECTED' || order.status === 'BALANCE_REJECTED';
  const lastRejection = rejected ? data.payments.find((p) => p.status === 'REJECTED') : undefined;

  return (
    <Box sx={order.status === 'CANCELLED' ? { '& .MuiCard-root': { bgcolor: 'action.hover' } } : undefined}>
      <PageHeader
        back={back}
        title={
          <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
            <span>{order.orderNo}</span>
            <StatusChip status={order.status} size="medium" />
          </Stack>
        }
        subtitle={`PI no: ${order.piNumber} · ${customer.companyName}${shipments.length > 1 ? ` · Shipment ${order.shipmentNo} of ${shipments.length}` : ''}`}
        actions={
          (
            <>
              {permissions.canViewPricing ? (
                <PdfDownloadButton orderId={order.id} />
              ) : (
                // The PI details without prices, for QC, Packaging and Documentation to check against.
                <Button variant="outlined" startIcon={<DescriptionOutlined />} component="a" href={apiUrl(`/orders/${order.id}/pdf/order-sheet`)} download>
                  Order sheet (PDF)
                </Button>
              )}
              {permissions.canManageTracking && (
                <Button
                  variant="outlined"
                  startIcon={<LinkOutlined />}
                  onClick={() => document.getElementById('tracking-link')?.scrollIntoView({ behavior: 'smooth' })}
                >
                  Customer link
                </Button>
              )}
              {permissions.canEdit && (
                <Button variant="outlined" startIcon={<EditOutlined />} component={RouterLink} to={`/sales/orders/${order.id}/edit`}>
                  Edit order
                </Button>
              )}
              <CancelOrderButton detail={data} />
            </>
          )
        }
      />

      {locked && (
        <Alert severity={order.status === 'CANCELLED' ? 'warning' : 'success'} icon={<LockOutlined />} sx={{ mb: 2 }}>
          {order.status === 'CANCELLED'
            ? `Cancelled by ${data.cancellation?.cancelledByName ?? 'MD/Admin'}${data.cancellation ? ` on ${formatDateTime(data.cancellation.cancelledAt)}` : ''}. Reason: ${data.cancellation?.reason ?? '—'}. The order is read-only for everyone.`
            : `Completed${order.closedAt ? ` on ${formatDateTime(order.closedAt)}` : ''}. The order is read-only.`}
        </Alert>
      )}
      {attachFirst && (
        <Alert
          severity="warning"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={() => document.getElementById('documents')?.scrollIntoView({ behavior: 'smooth' })} sx={{ whiteSpace: 'nowrap' }}>
              Upload
            </Button>
          }
        >
          <strong>Attach {data.missingAtAdvance.join(', ')}.</strong> Accounts cannot approve the advance until {data.missingAtAdvance.length > 1 ? 'these are' : 'this is'} on the order.
        </Alert>
      )}
      {rejected && can(me, 'payments.record') ? (
        <Alert
          severity="error"
          sx={{ mb: 2 }}
          action={
            permissions.canRecordAdvance || permissions.canRecordBalance ? (
              <Button color="inherit" size="small" onClick={() => setRecording(order.status === 'BALANCE_REJECTED' ? 'BALANCE' : 'ADVANCE')} sx={{ whiteSpace: 'nowrap' }}>
                Record again
              </Button>
            ) : undefined
          }
        >
          <strong>Accounts rejected the payment.</strong>{' '}
          {lastRejection?.verificationRemarks ? `Reason: ${lastRejection.verificationRemarks.replace(/[.\s]+$/, '')}. ` : ''}
          Check with the customer, correct the order if needed, then record the payment again.
        </Alert>
      ) : (
        !locked &&
        status.owner && (
          <Alert
            severity={status.color === 'error' ? 'error' : 'info'}
            sx={{ mb: 2 }}
            action={
              permissions.canRecordBalance ? (
                <Button color="inherit" size="small" onClick={() => setRecording('BALANCE')} sx={{ whiteSpace: 'nowrap' }}>
                  Record balance
                </Button>
              ) : data.advanceWaitingForSales && permissions.canRecordAdvance ? (
                <Button color="inherit" size="small" onClick={() => setRecording('ADVANCE')} sx={{ whiteSpace: 'nowrap' }}>
                  Record advance
                </Button>
              ) : undefined
            }
          >
            {permissions.yourTurn ? (
              <>
                <strong>Your turn.</strong> {nextStep(data) ?? `Current stage: ${status.label}.`}
              </>
            ) : (
              <>
                Waiting for {DEPARTMENT_LABEL[waitingOn(data)]}. {handoffNote(data) ?? `Current stage: ${status.label}.`}
              </>
            )}
          </Alert>
        )
      )}

      {/* Desktop: main + histories on the left, summary column on the right.
          Phones: action card (if any) → main → summary → histories, so key facts come before long history. */}
      <Box
        sx={{
          display: 'grid',
          gap: 2,
          alignItems: 'start',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 2fr) minmax(0, 1fr)' },
          // Row 1 hugs its content; row 2 takes the rest, so a tall right column never opens a gap on the left.
          gridTemplateRows: { md: 'auto 1fr' },
          gridTemplateAreas: {
            xs: actionCardFirst ? '"side" "main" "hist"' : '"main" "side" "hist"',
            md: '"main side" "hist side"',
          },
        }}
      >
        <Stack spacing={2} sx={{ gridArea: 'main', minWidth: 0 }}>
          <ProductsCard items={items} currency={order.currency} showPricing={permissions.canViewPricing} total={order.totalValue} shipping={order.shippingCharge} />
          {order.preProductionRemarks && (
            <Card sx={{ borderLeft: '4px solid', borderLeftColor: 'warning.main' }}>
              <CardContent>
                <Typography variant="subtitle1">Pre-production remarks / instructions</Typography>
                <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
                  From Sales, for the QC / Production and Packaging teams.
                </Typography>
                <Typography sx={{ whiteSpace: 'pre-line' }}>{order.preProductionRemarks}</Typography>
              </CardContent>
            </Card>
          )}
          <ShipmentsCard detail={data} />
          <ContainersCard detail={data} />
          <DocumentChecklistCard detail={data} />
          {!atRelease && <BillReleaseCard detail={data} />}
          <DocumentsCard detail={data} />
        </Stack>
        <Stack spacing={2} sx={{ gridArea: 'hist', minWidth: 0 }}>
          <PackagingHistoryCard updates={data.packagingUpdates} />
          <QcHistoryCard updates={data.qcUpdates} />
          <HistoryCard history={history} />
        </Stack>

        <Box sx={{ gridArea: 'side', minWidth: 0, gridRow: { md: 'span 2' } }}>
          <Stack spacing={2}>
            {permissions.verifyPaymentId && <VerifyPaymentCard key={permissions.verifyPaymentId} detail={data} />}
            {permissions.confirmNoPaymentType && <ConfirmNoPaymentCard detail={data} />}
            {permissions.canUpdateQc && <QcUpdateCard key={data.qcUpdates[0]?.id ?? 0} detail={data} />}
            {permissions.canUpdatePackaging && <PackagingUpdateCard key={data.packagingUpdates[0]?.id ?? 0} detail={data} />}
            {refundTurn && <RefundCard detail={data} />}
            <InvoiceCheckCard detail={data} />
            {atRelease && <BillReleaseCard detail={data} />}
            <DeliveryStepsCard detail={data} />
            <ClosureCard detail={data} />
            <ReviewCard key={order.reviewedAt ?? 'new'} detail={data} />
            <TrackingLinkCard detail={data} />
            <Card>
              <CardContent>
                <Typography variant="subtitle1" sx={{ mb: 2 }}>
                  Order
                </Typography>
                <Stack spacing={1.25}>
                  <Info label="PI date" value={formatDate(order.piDate)} />
                  <Info label="Registered by" value={order.createdByName} />
                  <Info label="Registered on" value={formatDateTime(order.createdAt)} />
                  {order.qcStatus && <Info label="QC status" value={QC_STATUS_LABEL[order.qcStatus]} />}
                  {order.expectedReadyDate && <Info label="Expected ready" value={formatDate(order.expectedReadyDate)} />}
                  {order.packagingStatus && <Info label="Packaging" value={PACKAGING_STATUS_LABEL[order.packagingStatus]} />}
                  {order.packagingTypes.length > 0 && <Info label="Packaging type" value={order.packagingTypes.join(', ')} />}
                  {order.incoterm && <Info label="Incoterm" value={order.incoterm} />}
                  {order.manufacturingUnit && <Info label="Manufacturing unit" value={order.manufacturingUnit} />}
                  {order.containersTotal != null && (
                    <Info
                      label="Containers"
                      value={
                        order.shipmentContainers != null && order.shipmentContainers !== order.containersTotal
                          ? `${order.shipmentContainers} in this shipment · ${order.containersTotal} on the order`
                          : order.containersTotal
                      }
                    />
                  )}
                  {order.forwarderName && <Info label="Freight forwarder" value={order.forwarderName} />}
                  {(order.destinationPort || order.destinationCountry) && (
                    <Info label="Destination" value={[order.destinationPort, order.destinationCountry].filter(Boolean).join(', ')} />
                  )}
                </Stack>
                {order.remarks && (
                  <>
                    <Divider sx={{ my: 2 }} />
                    <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                      Remarks
                    </Typography>
                    <Typography sx={{ whiteSpace: 'pre-line' }}>{order.remarks}</Typography>
                  </>
                )}
              </CardContent>
            </Card>

            {permissions.canViewPricing && <PaymentCard detail={data} onRecord={setRecording} />}
            {permissions.canViewPricing && !refundTurn && <RefundCard detail={data} />}
            <LabReportsCard detail={data} />

            <Card>
              <CardContent>
                <Typography variant="subtitle1" sx={{ mb: 1 }}>
                  Customer
                </Typography>
                <Typography sx={{ fontWeight: 600 }}>{customer.companyName}</Typography>
                <Typography sx={{ color: 'text.secondary' }}>
                  {[customer.contactPerson, [customer.city, customer.country].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
                </Typography>
                {(customer.email || customer.phone) && (
                  <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, wordBreak: 'break-all' }}>
                    {[customer.email, customer.phone].filter(Boolean).join(' · ')}
                  </Typography>
                )}
                {can(me, 'customers.manage', 'customers.view') && (
                  <Button
                    component={RouterLink}
                    to={`${can(me, 'customers.manage') ? '/sales/customers' : '/admin/customers'}/${customer.id}`}
                    size="small"
                    sx={{ mt: 1, ml: -1 }}
                  >
                    Customer history
                  </Button>
                )}
              </CardContent>
            </Card>
          </Stack>
        </Box>
      </Box>

      {recording && <RecordAdvanceDialog detail={data} type={recording} onClose={() => setRecording(null)} />}
    </Box>
  );
}

function ProductsCard({ items, currency, showPricing, total, shipping }: { items: OrderDetail['items']; currency: string; showPricing: boolean; total?: string; shipping?: string }) {
  const qty = (v: string) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 3 });
  const hasShipping = showPricing && Number(shipping ?? 0) > 0;
  return (
    <Card>
      <CardContent sx={{ pb: 1 }}>
        <Typography variant="subtitle1">Products</Typography>
      </CardContent>
      {/* Phones: stacked list so prices are never hidden off-screen */}
      <Stack divider={<Divider />} sx={{ display: { xs: 'flex', sm: 'none' }, px: 2, pb: 2 }}>
        {items.map((i) => (
          <Box key={i.id} sx={{ py: 1.5 }}>
            <Typography sx={{ fontWeight: 600 }}>{i.productName}</Typography>
            {i.hsnCode && (
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                HSN {i.hsnCode}
              </Typography>
            )}
            {i.specification && (
              <Typography variant="body2" sx={{ color: 'text.secondary', whiteSpace: 'pre-line' }}>
                {i.specification}
              </Typography>
            )}
            <Stack direction="row" sx={{ justifyContent: 'space-between', mt: 0.5, gap: 1 }}>
              <Typography variant="body2">
                {qty(i.quantity)} {i.unit}
                {i.quantityMt && i.unit !== 'MT' ? ` (${qty(i.quantityMt)} MT)` : ''}
                {showPricing && ` × ${formatMoney(i.unitPrice, currency)}`}
              </Typography>
              {showPricing && <Typography sx={{ fontWeight: 600 }}>{formatMoney(i.lineTotal, currency)}</Typography>}
            </Stack>
          </Box>
        ))}
        {hasShipping && (
          <Stack direction="row" sx={{ justifyContent: 'space-between', pt: 1.5 }}>
            <Typography>Shipping charge</Typography>
            <Typography sx={{ fontWeight: 600 }}>{formatMoney(shipping, currency)}</Typography>
          </Stack>
        )}
        {showPricing && (
          <Stack direction="row" sx={{ justifyContent: 'space-between', pt: 1.5 }}>
            <Typography sx={{ fontWeight: 600 }}>Order total</Typography>
            <Typography sx={{ fontWeight: 700 }}>{formatMoney(total, currency)}</Typography>
          </Stack>
        )}
      </Stack>
      <TableContainer sx={{ display: { xs: 'none', sm: 'block' } }}>
        <Table size="small" sx={{ minWidth: showPricing ? 680 : 480 }} aria-label="Products">
          <TableHead>
            <TableRow>
              <TableCell>Product</TableCell>
              <TableCell>HSN code</TableCell>
              <TableCell align="right">Quantity</TableCell>
              {showPricing && <TableCell align="right">Unit price</TableCell>}
              {showPricing && <TableCell align="right">Total</TableCell>}
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((i) => (
              <TableRow key={i.id}>
                <TableCell>
                  <Typography sx={{ fontWeight: 500, fontSize: 14 }}>{i.productName}</Typography>
                  {i.specification && (
                    <Typography variant="body2" sx={{ color: 'text.secondary', whiteSpace: 'pre-line' }}>
                      {i.specification}
                    </Typography>
                  )}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{i.hsnCode ?? '—'}</TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  {qty(i.quantity)} {i.unit}
                  {i.quantityMt && i.unit !== 'MT' && (
                    <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                      {qty(i.quantityMt)} MT
                    </Typography>
                  )}
                </TableCell>
                {showPricing && <TableCell align="right">{formatMoney(i.unitPrice, currency)}</TableCell>}
                {showPricing && <TableCell align="right">{formatMoney(i.lineTotal, currency)}</TableCell>}
              </TableRow>
            ))}
            {hasShipping && (
              <TableRow>
                <TableCell colSpan={4} align="right">
                  Shipping charge
                </TableCell>
                <TableCell align="right">{formatMoney(shipping, currency)}</TableCell>
              </TableRow>
            )}
            {showPricing && (
              <TableRow sx={{ '& td': { borderBottom: 0 } }}>
                <TableCell colSpan={4} align="right" sx={{ fontWeight: 600 }}>
                  Order total
                </TableCell>
                <TableCell align="right" sx={{ fontWeight: 700 }}>
                  {formatMoney(total, currency)}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </TableContainer>
    </Card>
  );
}

function PaymentCard({ detail, onRecord }: { detail: OrderDetail; onRecord: (type: 'ADVANCE' | 'BALANCE') => void }) {
  const { order, payments, permissions } = detail;
  const m = (v?: string | number | null) => formatMoney(v, order.currency);
  // What the banks deducted from the approved payments, entered by Accounts.
  const bankCharges = payments.filter((p) => p.status === 'APPROVED').reduce((n, p) => n + Number(p.bankCharges ?? 0), 0);
  const refunded = detail.refunds.filter((r) => r.status === 'REFUNDED' || r.status === 'CLOSED').reduce((n, r) => n + Number(r.amount), 0);
  return (
    <Card>
      <CardContent>
        <Typography variant="subtitle1" sx={{ mb: 2 }}>
          Payment
        </Typography>
        <Stack spacing={1.25}>
          <Info label="Order total" value={m(order.totalValue)} />
          {Number(order.shippingCharge ?? 0) > 0 && <Info label="of which shipping charge" value={m(order.shippingCharge)} />}
          <Info
            label={Number(order.advancePercent) > 0 ? `Advance payable (${Number(order.advancePercent)}%)` : 'Advance payable'}
            value={Number(order.advanceAmount) > 0 ? m(order.advanceAmount) : 'None'}
          />
          {Number(order.creditAppliedAmount ?? 0) > 0 && <Info label="Customer credit used" value={m(order.creditAppliedAmount)} />}
          <Info label="Balance payable" value={m(order.balanceAmount)} />
          <Info label="Received so far" value={m(order.receivedAmount)} />
          {bankCharges > 0 && <Info label="Bank charges" value={m(bankCharges)} />}
          {refunded > 0 && <Info label="Refunded" value={m(refunded)} />}
        </Stack>
        <EditAmountsButton detail={detail} />
        {detail.credits.filter((c) => c.status === 'PENDING').map((c) => (
          <Alert key={c.id} severity="info" sx={{ mt: 1.5 }}>
            Credit use of {m(c.amount)} is waiting for Accounts.
          </Alert>
        ))}
        {order.paymentTerms && (
          <>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 2 }}>
              Payment terms
            </Typography>
            <Typography sx={{ whiteSpace: 'pre-line' }}>{order.paymentTerms}</Typography>
          </>
        )}

        <ApplyCreditButton detail={detail} />
        <Divider sx={{ my: 2 }} />
        <Typography variant="body2" sx={{ color: 'text.secondary', fontWeight: 600, mb: 1 }}>
          Payments received
        </Typography>
        {payments.length === 0 && <Typography sx={{ color: 'text.secondary' }}>No payment recorded yet.</Typography>}
        <Stack spacing={1.5}>
          {payments.map((p) => (
            <Box key={p.id} sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '14px', p: 1.5 }}>
              <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <Typography sx={{ fontWeight: 600 }}>
                  {p.paymentType === 'ADVANCE' ? 'Advance' : 'Balance'} · {formatMoney(p.amount, p.currency)}
                </Typography>
                <Chip size="small" variant="outlined" label={PAYMENT_CHIP[p.status].label} color={PAYMENT_CHIP[p.status].color} />
              </Stack>
              <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
                {[p.paymentDate && `Paid ${formatDate(p.paymentDate)}`, p.bankReference && `Ref ${p.bankReference}`, p.payerBank]
                  .filter(Boolean)
                  .join(' · ') || 'No bank details'}
              </Typography>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                Recorded by {p.recordedByName}, {formatDateTime(p.recordedAt)}
              </Typography>
              {p.decision && (
                <Alert severity={p.status === 'REJECTED' ? 'error' : 'success'} sx={{ mt: 1 }}>
                  {p.status === 'REJECTED' ? 'Rejected' : 'Verified'} by {p.verifiedByName}, {formatDateTime(p.verifiedAt)}
                  {p.amountReceived && ` · Bank credit ${formatMoney(p.amountReceived, p.currency)}`}
                  {p.bankCharges != null && ` · Bank charges ${formatMoney(p.bankCharges, p.currency)}`}
                  {p.bankCreditDate && ` on ${formatDate(p.bankCreditDate)}`}
                  {p.bankCreditReference && ` · Ref ${p.bankCreditReference}`}
                  {p.verificationRemarks && (
                    <>
                      <br />
                      {p.verificationRemarks}
                    </>
                  )}
                </Alert>
              )}
            </Box>
          ))}
        </Stack>
        {permissions.canRecordAdvance && (
          <Button variant="contained" startIcon={<PaymentsOutlined />} onClick={() => onRecord('ADVANCE')} fullWidth sx={{ mt: 2, minHeight: 38 }}>
            {payments.some((p) => p.paymentType === 'ADVANCE' && p.status === 'REJECTED') ? 'Record advance payment again' : 'Record advance payment'}
          </Button>
        )}
        {permissions.canRecordBalance && (
          <Button variant="contained" startIcon={<PaymentsOutlined />} onClick={() => onRecord('BALANCE')} fullWidth sx={{ mt: 2, minHeight: 38 }}>
            {payments.some((p) => p.paymentType === 'BALANCE' && p.status === 'REJECTED') ? 'Record balance payment again' : 'Record balance payment'}
          </Button>
        )}
        {permissions.balanceWaitingForGateIn && (
          <Alert severity="info" sx={{ mt: 2 }}>
            Balance payment can be recorded once Documentation records gate-in for all containers.
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

const HISTORY_PREVIEW = 5;
function HistoryCard({ history }: { history: OrderDetail['history'] }) {
  const [showAll, setShowAll] = useState(false);
  const newestFirst = [...history].reverse();
  const visible = showAll ? newestFirst : newestFirst.slice(0, HISTORY_PREVIEW);
  return (
    <Card>
      <CardContent>
        <Typography variant="subtitle1" sx={{ mb: 2 }}>
          Status history
        </Typography>
        <Box component="ol" sx={{ m: 0, p: 0, listStyle: 'none' }}>
          {visible.map((h, i) => (
            <Box component="li" key={h.id} sx={{ display: 'flex', gap: 1.5, pb: i === visible.length - 1 ? 0 : 2, position: 'relative' }}>
              <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', pt: 0.75 }}>
                <Box sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: i === 0 ? 'primary.main' : 'divider', flexShrink: 0 }} />
                {i < visible.length - 1 && <Box sx={{ width: 2, flex: 1, bgcolor: 'divider', mt: 0.5 }} />}
              </Box>
              <Box sx={{ minWidth: 0 }}>
                <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{STATUS[h.toStatus].label}</Typography>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {h.changedByName} ({h.changedByRole}) · {formatDateTime(h.changedAt)}
                </Typography>
                {h.remarks && <Typography variant="body2" sx={{ mt: 0.25 }}>{h.remarks}</Typography>}
              </Box>
            </Box>
          ))}
        </Box>
        {newestFirst.length > HISTORY_PREVIEW && (
          <Button size="small" onClick={() => setShowAll((v) => !v)} sx={{ mt: 1.5, ml: -1 }}>
            {showAll ? 'Show latest only' : `Show all ${newestFirst.length} changes`}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
