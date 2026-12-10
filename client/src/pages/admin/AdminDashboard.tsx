/** MD/Admin dashboard. Layout follows the client's mockup of 2026-12-10; every number comes from real orders. */
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router';
import {
  alpha,
  Box,
  ButtonBase,
  Card,
  CardContent,
  Chip,
  Grid,
  LinearProgress,
  Link,
  MenuItem,
  Skeleton,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import ReceiptLongOutlined from '@mui/icons-material/ReceiptLongOutlined';
import PrecisionManufacturingOutlined from '@mui/icons-material/PrecisionManufacturingOutlined';
import Inventory2Outlined from '@mui/icons-material/Inventory2Outlined';
import PaymentsOutlined from '@mui/icons-material/PaymentsOutlined';
import DirectionsBoatOutlined from '@mui/icons-material/DirectionsBoatOutlined';
import NotificationsNoneOutlined from '@mui/icons-material/NotificationsNoneOutlined';
import AddRounded from '@mui/icons-material/AddRounded';
import ListAltOutlined from '@mui/icons-material/ListAltOutlined';
import PendingActionsOutlined from '@mui/icons-material/PendingActionsOutlined';
import FactCheckOutlined from '@mui/icons-material/FactCheckOutlined';
import AssessmentOutlined from '@mui/icons-material/AssessmentOutlined';
import ManageAccountsOutlined from '@mui/icons-material/ManageAccountsOutlined';
import LocationOnOutlined from '@mui/icons-material/LocationOnOutlined';
import TrendingUpRounded from '@mui/icons-material/TrendingUpRounded';
import TrendingDownRounded from '@mui/icons-material/TrendingDownRounded';
import InsightsOutlined from '@mui/icons-material/InsightsOutlined';
import DonutLargeOutlined from '@mui/icons-material/DonutLargeOutlined';
import { useMe } from '../../auth/useAuth';
import { can, DEPARTMENT_LABEL as ROLE_LABEL, type Department, type Permission } from '../../auth/roles';
import { useAdminDashboard, useAdminSummary, type AdminDashboard } from '../../api/stages';
import { useNotifications } from '../../api/notifications';
import { useOptions } from '../../api/orders';
import type { OrderStatus } from '../../workflow/statuses';
import { formatDate, formatMoney, formatMoneyWhole } from '../../lib/format';
import { currencySymbol } from '../../lib/money';
import { useUrlState } from '../../lib/useUrlState';
import PageHeader from '../../components/PageHeader';
import { CurrencySwitch, useMoneyFigures } from '../../components/MoneySummary';
import { BarList, DonutChart, SERIES, StackedColumns } from '../../components/Charts';
import StatCard from '../../components/StatCard';
import StatusChip from '../../components/StatusChip';
import ErrorState from '../../components/ErrorState';
import Logo from '../../components/Logo';
import UnitFlag from '../../components/UnitFlag';
import ResponsiveTable, { OrderLink } from '../../components/ResponsiveTable';
import { BRAND, STAT_COLORS, type StatColor } from '../../theme';

const DEPTS: Department[] = ['SALES', 'ACCOUNTS', 'QC', 'PACKAGING', 'DOCUMENTATION'];
/** The order's path, left to right. Completed and cancelled orders are not in the chart. */
const STAGES: { label: string; statuses: OrderStatus[] }[] = [
  { label: 'Advance payment', statuses: ['AWAITING_ADVANCE_VERIFICATION', 'ADVANCE_REJECTED'] },
  { label: 'Production', statuses: ['AWAITING_QC', 'QC_IN_PROGRESS', 'WAITING_FOR_MATERIALS', 'AWAITING_QUALITY_CHECK'] },
  { label: 'Packaging', statuses: ['AWAITING_PACKAGING', 'PACKAGING_IN_PROGRESS', 'PACKAGING_ON_HOLD', 'PACKAGING_ISSUE'] },
  { label: 'Documents', statuses: ['READY_FOR_DOCUMENTATION', 'DOCUMENTATION_IN_PROGRESS'] },
  { label: 'Balance payment', statuses: ['AWAITING_BALANCE_VERIFICATION', 'BALANCE_REJECTED'] },
  { label: 'Shipped', statuses: ['AWAITING_DOCUMENT_RELEASE', 'AWAITING_DELIVERY', 'AWAITING_FINAL_VERIFICATION'] },
];
const PAYMENT_STAGES: OrderStatus[] = ['AWAITING_ADVANCE_VERIFICATION', 'AWAITING_BALANCE_VERIFICATION'];
const TRANSIT_STAGES: OrderStatus[] = ['AWAITING_DOCUMENT_RELEASE', 'AWAITING_DELIVERY'];
/** Orders saved before the manufacturing unit became a field. */
const NO_UNIT = 'Not set';
const NO_UNIT_COLOR = '#9CA3AF';
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function timeAgo(iso: string) {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} hour${h > 1 ? 's' : ''} ago`;
  const d = Math.round(h / 24);
  return d < 30 ? `${d} day${d > 1 ? 's' : ''} ago` : formatDate(iso);
}

/** Card heading with an icon on the left and an optional "View all" link on the right. */
function CardTitle({ icon, title, to }: { icon: ReactNode; title: string; to?: string }) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 2 }}>
      <Box aria-hidden sx={{ display: 'grid', color: 'text.primary', '& svg': { fontSize: 20 } }}>{icon}</Box>
      <Typography variant="subtitle1" component="h2" sx={{ flex: 1 }}>{title}</Typography>
      {to && (
        <Link component={RouterLink} to={to} underline="hover" sx={{ fontSize: 12.5, fontWeight: 600 }}>
          View all
        </Link>
      )}
    </Stack>
  );
}

/** Up or down against last month. Shown only when last month had orders to compare with. */
function Trend({ now, before }: { now: number; before: number }) {
  if (!before) return <>{plural(now, 'new order')} this month</>;
  const pct = Math.round(((now - before) / before) * 100);
  const up = pct >= 0;
  return (
    <Box title={`${now} new this month, ${before} last month`}>
      <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25, mr: 0.5, verticalAlign: 'bottom', fontWeight: 700, color: up ? 'success.main' : 'error.main' }}>
        {up ? <TrendingUpRounded sx={{ fontSize: 16 }} /> : <TrendingDownRounded sx={{ fontSize: 16 }} />}
        {Math.abs(pct)}%
      </Box>
      new vs. last month
    </Box>
  );
}

const ACTIONS: { perm: Permission; to: string; title: string; text: string; icon: ReactNode; color: StatColor }[] = [
  { perm: 'orders.create', to: '/sales/orders/new', title: 'Add new order', text: 'Register an approved PI', icon: <AddRounded />, color: 'orange' },
  { perm: 'orders.view_all', to: '/admin/orders', title: 'All orders', text: 'Every order and its stage', icon: <ListAltOutlined />, color: 'blue' },
  { perm: 'overview.view', to: '/admin/pending', title: 'Pending actions', text: 'Which team must act next', icon: <PendingActionsOutlined />, color: 'olive' },
  { perm: 'payments.verify', to: '/accounts', title: 'Verify payments', text: 'Advance and balance payments', icon: <FactCheckOutlined />, color: 'green' },
  { perm: 'reports.view', to: '/reports', title: 'Reports', text: 'Orders, balances, downloads', icon: <AssessmentOutlined />, color: 'slate' },
  { perm: 'users.manage', to: '/admin/users', title: 'Users', text: 'Staff, roles and units', icon: <ManageAccountsOutlined />, color: 'teal' },
];

const TRANSIT_CHIP: Partial<Record<OrderStatus, { label: string; color: 'info' | 'warning' }>> = {
  AWAITING_DOCUMENT_RELEASE: { label: 'BL to release', color: 'warning' },
  AWAITING_DELIVERY: { label: 'In transit', color: 'info' },
};

function ShipmentTracker({ rows, loading, viewAll }: { rows: AdminDashboard['transit']; loading: boolean; viewAll?: string }) {
  return (
    <Card>
      <CardContent>
        <CardTitle icon={<DirectionsBoatOutlined />} title="Shipment tracker" to={viewAll} />
        {loading ? (
          <Skeleton variant="rounded" height={160} />
        ) : !rows.length ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>No shipments on the way right now.</Typography>
        ) : (
          <Box component="ol" sx={{ listStyle: 'none', m: 0, p: 0, position: 'relative' }}>
            {rows.map((s, i) => {
              const from = s.portOfLoading ?? s.unit;
              const to = s.portOfDischarge ?? s.destinationPort ?? s.destinationCountry;
              const chip = TRANSIT_CHIP[s.status];
              return (
                <Box component="li" key={s.id} sx={{ position: 'relative', pl: 5.5, pb: i === rows.length - 1 ? 0 : 2 }}>
                  {/* Line down to the next shipment */}
                  {i < rows.length - 1 && <Box aria-hidden sx={{ position: 'absolute', left: 16, top: 34, bottom: 0, borderLeft: '2px solid', borderColor: 'divider' }} />}
                  <Box aria-hidden sx={{ position: 'absolute', left: 0, top: 0, width: 34, height: 34, borderRadius: '50%', display: 'grid', placeItems: 'center', bgcolor: (t) => alpha(t.palette.primary.main, 0.12), color: 'primary.main', '& svg': { fontSize: 18 } }}>
                    <DirectionsBoatOutlined />
                  </Box>
                  <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 0.5 }}>
                    <Box sx={{ minWidth: 0 }}>
                      <Link component={RouterLink} to={`/orders/${s.id}`} underline="hover" color="text.primary" sx={{ fontWeight: 700, fontSize: 13.5, whiteSpace: 'nowrap' }}>
                        {s.vessel ?? s.orderNo}
                      </Link>
                      <Typography variant="body2" sx={{ color: 'text.secondary', wordBreak: 'break-word' }}>
                        {[from, to].filter(Boolean).join(' → ') || s.customerName}
                      </Typography>
                      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                        {s.vessel ? `${s.orderNo} · ` : ''}
                        {s.gateInDate ? `Gate-in ${formatDate(s.gateInDate)}` : plural(s.containers, 'container')}
                      </Typography>
                    </Box>
                    {chip && <Chip size="small" variant="outlined" color={chip.color} label={chip.label} sx={{ flexShrink: 0 }} />}
                  </Stack>
                </Box>
              );
            })}
          </Box>
        )}
      </CardContent>
    </Card>
  );
}

function RecentNotifications() {
  const { data, isPending } = useNotifications();
  const rows = (data?.notifications ?? []).slice(0, 5);
  return (
    <Card>
      <CardContent>
        <CardTitle icon={<NotificationsNoneOutlined />} title="Recent notifications" />
        {isPending ? (
          <Skeleton variant="rounded" height={160} />
        ) : !rows.length ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>Nothing new. Order updates will show here.</Typography>
        ) : (
          <Stack spacing={1.5}>
            {rows.map((n) => {
              const body = (
                <Stack direction="row" spacing={1.25} sx={{ alignItems: 'flex-start', width: '100%', textAlign: 'left' }}>
                  <Box aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', mt: 0.75, flexShrink: 0, bgcolor: n.readAt ? 'divider' : 'primary.main' }} />
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Typography sx={{ fontSize: 13, fontWeight: n.readAt ? 500 : 700, wordBreak: 'break-word' }}>{n.title}</Typography>
                    {n.message && (
                      <Typography variant="body2" sx={{ color: 'text.secondary', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                        {n.message}
                      </Typography>
                    )}
                  </Box>
                  <Typography sx={{ fontSize: 12, color: 'text.secondary', whiteSpace: 'nowrap', flexShrink: 0 }}>{timeAgo(n.createdAt)}</Typography>
                </Stack>
              );
              return n.link ? (
                <ButtonBase key={n.id} component={RouterLink} to={n.link} sx={{ borderRadius: '8px', display: 'block', '&:hover': { bgcolor: 'action.hover' } }}>
                  {body}
                </ButtonBase>
              ) : (
                <Box key={n.id}>{body}</Box>
              );
            })}
          </Stack>
        )}
      </CardContent>
    </Card>
  );
}

export function AdminOverviewPage() {
  const { data: me } = useMe();
  const [unit, setUnit] = useUrlState('unit');
  const summary = useAdminSummary();
  const dash = useAdminDashboard(unit);
  const options = useOptions();
  const showMoney = !!me?.canViewPricing;
  const { money, isPending: moneyPending, currency, currencies, setCurrency } = useMoneyFigures(showMoney);
  const rupees = (v?: string) => formatMoneyWhole(v, currency);
  const pendingAmount = Number(money?.pendingAdvance.amount ?? 0) + Number(money?.pendingBalance.amount ?? 0);

  const byUnit = dash.data?.byUnit ?? [];
  const loading = dash.isPending;
  // Units in the order MD/Admin gave them in Dropdown Lists, then any other unit that still has orders.
  const named = [...new Set([...options.MANUFACTURING_UNIT, ...byUnit.map((r) => r.unit).filter((u): u is string => !!u)])];
  const hasUnset = byUnit.some((r) => !r.unit);
  // Colour belongs to the unit (its place in the list), so it never changes when a filter is on.
  const colorOf = (u: string) => (u === NO_UNIT ? NO_UNIT_COLOR : (SERIES[named.indexOf(u)] ?? NO_UNIT_COLOR));
  const unitOf = (r: { unit: string | null }) => r.unit ?? NO_UNIT;
  const inScope = (r: { unit: string | null }) => !unit || r.unit === unit;
  const count = (rows: typeof byUnit, statuses?: OrderStatus[]) =>
    rows.filter((r) => (statuses ? statuses.includes(r.status) : r.status !== 'CANCELLED')).reduce((n, r) => n + r.n, 0);
  const open = (rows: typeof byUnit) => rows.filter((r) => r.status !== 'CANCELLED' && r.status !== 'CLOSED').reduce((n, r) => n + r.n, 0);

  const scoped = byUnit.filter(inScope);
  const month = (dash.data?.monthly ?? []).filter(inScope).reduce((a, r) => ({ now: a.now + r.thisMonth, before: a.before + r.lastMonth }), { now: 0, before: 0 });
  const chartUnits = unit ? [unit] : [...named, ...(hasUnset ? [NO_UNIT] : [])];
  const allUnits = [...named, ...(hasUnset ? [NO_UNIT] : [])];
  const viewAll = can(me, 'orders.view_all') ? `/admin/orders${unit ? `?unit=${encodeURIComponent(unit)}` : ''}` : undefined;
  const actions = ACTIONS.filter((a) => can(me, a.perm)).slice(0, 5);

  const tiles: { label: string; color: StatColor; icon: ReactNode; value: number; hint?: ReactNode; to?: string }[] = [
    { label: 'Total orders', color: 'orange', icon: <ReceiptLongOutlined />, value: count(scoped), hint: <Trend now={month.now} before={month.before} />, to: viewAll },
    { label: 'In production', color: 'green', icon: <PrecisionManufacturingOutlined />, value: count(scoped, STAGES[1].statuses), hint: 'QC / production' },
    { label: 'In packaging', color: 'slate', icon: <Inventory2Outlined />, value: count(scoped, STAGES[2].statuses), hint: 'Packaging team' },
    { label: 'Payments pending', color: 'olive', icon: <PaymentsOutlined />, value: count(scoped, PAYMENT_STAGES), hint: 'Waiting for Accounts', to: '/admin/pending?dept=ACCOUNTS' },
    { label: 'In transit', color: 'blue', icon: <DirectionsBoatOutlined />, value: count(scoped, TRANSIT_STAGES), hint: 'Shipped, not delivered' },
  ];

  return (
    <Box>
      <PageHeader
        title={`Welcome, ${me?.name ?? ''}`}
        subtitle="Here's what's happening with your business today."
        actions={
          <TextField
            select
            size="small"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            sx={{ minWidth: 190 }}
            slotProps={{
              htmlInput: { 'aria-label': 'Manufacturing unit' },
              select: { renderValue: (v) => (<Stack direction="row" spacing={0.75} sx={{ alignItems: 'center' }}><LocationOnOutlined sx={{ fontSize: 18 }} /><span>{(v as string) || 'All units'}</span></Stack>) },
            }}
          >
            <MenuItem value="">All units</MenuItem>
            {named.map((u) => <MenuItem key={u} value={u}>{u}</MenuItem>)}
          </TextField>
        }
      />
      {(dash.error || summary.error) && <ErrorState error={(dash.error ?? summary.error)!} onRetry={() => { dash.refetch(); summary.refetch(); }} />}

      {/* Manufacturing units: click one to see only its orders, click it again for all. */}
      <Box sx={{ display: 'grid', gap: 2, mb: 2.5, gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: `repeat(${Math.min(Math.max(named.length, 1), 4)}, minmax(0, 1fr))` } }}>
        {named.map((u) => {
          const n = open(byUnit.filter((r) => r.unit === u));
          const on = unit === u;
          return (
            <ButtonBase
              key={u}
              onClick={() => setUnit(on ? '' : u)}
              aria-pressed={on}
              sx={{
                justifyContent: 'flex-start',
                textAlign: 'left',
                gap: 1.5,
                p: 1.75,
                borderRadius: '18px',
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: on ? 'primary.main' : 'divider',
                boxShadow: on ? (t) => `0 0 0 3px ${alpha(t.palette.primary.main, 0.16)}` : 'none',
                transition: 'border-color 150ms ease, box-shadow 150ms ease, transform 150ms ease',
                '&:hover': { transform: 'translateY(-2px)', borderColor: on ? 'primary.main' : 'text.disabled' },
              }}
            >
              <UnitFlag unit={u} color={colorOf(u)} />
              <Box sx={{ minWidth: 0 }}>
                <Typography sx={{ fontWeight: 700, fontSize: 14, wordBreak: 'break-word' }}>{u}</Typography>
                <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>Manufacturing unit</Typography>
                {loading ? (
                  <Skeleton width={90} sx={{ fontSize: 12 }} />
                ) : (
                  <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', mt: 0.25 }}>
                    <Box aria-hidden sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: n ? 'success.main' : 'text.disabled' }} />
                    <Typography sx={{ fontSize: 12, fontWeight: 600, color: n ? 'success.main' : 'text.secondary' }}>{n ? plural(n, 'open order') : 'No open orders'}</Typography>
                  </Stack>
                )}
              </Box>
            </ButtonBase>
          );
        })}
      </Box>

      <Grid container spacing={2} sx={{ mb: 2.5 }}>
        {tiles.map((t, i) => (
          // Phones show two per row; the first one takes the whole row so none is left alone.
          <Grid key={t.label} size={{ xs: i === 0 ? 12 : 6, sm: 4, md: 2.4 }}>
            <StatCard {...t} loading={loading} />
          </Grid>
        ))}
      </Grid>

      <Grid container spacing={2.5} sx={{ mb: 2.5 }}>
        <Grid size={{ xs: 12, lg: 8.4, xl: 9 }}>
          <Grid container spacing={2.5}>
            <Grid size={{ xs: 12, md: 8 }}>
              <Card sx={{ height: '100%' }}>
                <CardContent>
                  <CardTitle icon={<InsightsOutlined />} title={`Order progress${unit ? `: ${unit}` : ''}`} />
                  <StackedColumns
                    loading={loading}
                    categories={STAGES.map((s) => s.label)}
                    series={chartUnits.map((u) => ({
                      label: u,
                      color: colorOf(u),
                      values: STAGES.map((s) => count(byUnit.filter((r) => unitOf(r) === u), s.statuses)),
                    }))}
                  />
                  <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>Open orders at each stage. Completed and cancelled orders are not counted.</Typography>
                </CardContent>
              </Card>
            </Grid>
            <Grid size={{ xs: 12, md: 4 }}>
              <Card sx={{ height: '100%' }}>
                <CardContent>
                  <CardTitle icon={<DonutLargeOutlined />} title="Orders by unit" />
                  <DonutChart vertical loading={loading} centerLabel="Total orders" data={allUnits.map((u) => ({ label: u, value: count(byUnit.filter((r) => unitOf(r) === u)), color: colorOf(u) }))} />
                </CardContent>
              </Card>
            </Grid>
          </Grid>

          <Card sx={{ mt: 2.5 }}>
            <CardContent sx={{ pb: '8px !important' }}>
              <CardTitle icon={<ReceiptLongOutlined />} title={`Recent orders${unit ? `: ${unit}` : ''}`} to={viewAll} />
            </CardContent>
            <ResponsiveTable
              ariaLabel="Recent orders"
              minWidth={660}
              loading={loading}
              rows={dash.data?.recent ?? []}
              rowKey={(o) => o.id}
              columns={[
                { label: 'Order no.', mobile: 'title', nowrap: true, render: (o) => <OrderLink id={o.id} no={o.orderNo} /> },
                { label: 'Customer', mobile: 'sub', cellSx: { minWidth: 130 }, render: (o) => o.customerName },
                { label: 'Unit', nowrap: true, render: (o) => o.unit ?? '—' },
                { label: 'Product', cellSx: { minWidth: 120 }, render: (o) => (o.product ? `${o.product}${o.items > 1 ? ` +${o.items - 1} more` : ''}` : '—') },
                { label: 'Status', mobile: 'full', render: (o) => <StatusChip status={o.status} /> },
                { label: 'Ready by', nowrap: true, mobile: 'end', render: (o) => formatDate(o.expectedReadyDate) },
              ]}
            />
            {!loading && !dash.data?.recent.length && (
              <Typography variant="body2" sx={{ color: 'text.secondary', px: 2.25, pb: 2.25 }}>No orders yet{unit ? ` for ${unit}` : ''}.</Typography>
            )}
          </Card>

        </Grid>

        <Grid size={{ xs: 12, lg: 3.6, xl: 3 }}>
          <Box sx={{ display: 'grid', gap: 2.5, gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', lg: '1fr' }, alignItems: 'start' }}>
            <RecentNotifications />
            <ShipmentTracker rows={dash.data?.transit ?? []} loading={loading} viewAll={viewAll} />
            {/* Brand panel, as in the mockup */}
            <Box sx={{ position: 'relative', overflow: 'hidden', borderRadius: '18px', bgcolor: BRAND.ink, p: 2.5, minHeight: 120, display: 'grid', placeItems: 'center', gridColumn: { sm: '1 / -1', lg: 'auto' } }}>
              <Box aria-hidden sx={{ position: 'absolute', width: 260, height: 260, borderRadius: '50%', border: `10px solid ${BRAND.orange}`, right: -150, bottom: -190 }} />
              <Logo height={64} />
            </Box>
          </Box>
        </Grid>
      </Grid>

      {actions.length > 0 && (
        <Box sx={{ display: 'grid', gap: 2, mb: 3, gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: `repeat(${actions.length}, minmax(0, 1fr))` } }}>
          {actions.map((a) => (
            <ButtonBase
              key={a.to}
              component={RouterLink}
              to={a.to}
              sx={{
                justifyContent: 'flex-start',
                textAlign: 'left',
                gap: 1.5,
                p: 1.75,
                borderRadius: '18px',
                bgcolor: 'background.paper',
                border: '1px solid',
                borderColor: 'divider',
                transition: 'border-color 150ms ease, transform 150ms ease, box-shadow 150ms ease',
                '&:hover': { transform: 'translateY(-2px)', boxShadow: '0 10px 24px rgba(17,24,39,0.08)' },
              }}
            >
              <Box
                aria-hidden
                sx={{
                  width: 40,
                  height: 40,
                  borderRadius: '50%',
                  flexShrink: 0,
                  display: 'grid',
                  placeItems: 'center',
                  color: (t) => (t.palette.mode === 'dark' ? STAT_COLORS[a.color].glow : STAT_COLORS[a.color].ink),
                  bgcolor: (t) => alpha(t.palette.mode === 'dark' ? STAT_COLORS[a.color].glow : STAT_COLORS[a.color].ink, 0.14),
                  '& svg': { fontSize: 21 },
                }}
              >
                {a.icon}
              </Box>
              <Box sx={{ minWidth: 0 }}>
                <Typography sx={{ fontWeight: 700, fontSize: 13.5 }}>{a.title}</Typography>
                <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>{a.text}</Typography>
              </Box>
            </ButtonBase>
          ))}
        </Box>
      )}

      {/* Teams and money: these cover every unit. */}
      <Stack direction="row" spacing={1.5} sx={{ mt: 1, mb: 1.5, alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
        <Typography variant="h6" component="h2" sx={{ flex: 1, minWidth: 200 }}>Teams and payments</Typography>
        {unit && <Typography variant="body2" sx={{ color: 'text.secondary' }}>These figures cover all units.</Typography>}
        {showMoney && currencies.length > 1 && <CurrencySwitch currencies={currencies} value={currency} onChange={setCurrency} />}
      </Stack>
      <Grid container spacing={2.5} sx={{ mb: 4 }}>
        <Grid size={{ xs: 12, md: showMoney ? 4 : 12 }}>
          <Card sx={{ height: '100%' }}>
            <CardContent>
              <Typography variant="subtitle1" component="h3" sx={{ mb: 2 }}>Waiting on each department</Typography>
              <BarList
                loading={summary.isPending}
                data={DEPTS.map((d) => ({ label: ROLE_LABEL[d], value: summary.data?.pendingByDept[d] ?? 0, hint: plural(summary.data?.pendingByDept[d] ?? 0, 'order') }))}
              />
            </CardContent>
          </Card>
        </Grid>
        {showMoney && (
          <Grid size={{ xs: 12, md: 4 }}>
            <Card sx={{ height: '100%' }}>
              <CardContent>
                <Typography variant="subtitle1" component="h3" sx={{ mb: 2 }}>Money in and due ({currencySymbol(currency)})</Typography>
                <BarList
                  loading={moneyPending}
                  color="#1baf7a"
                  data={[
                    { label: 'Received today', value: Number(money?.receivedToday.amount ?? 0), display: rupees(money?.receivedToday.amount), hint: plural(money?.receivedToday.count ?? 0, 'payment') },
                    { label: 'Received this month', value: Number(money?.receivedMonth.amount ?? 0), display: rupees(money?.receivedMonth.amount), hint: plural(money?.receivedMonth.count ?? 0, 'payment') },
                    { label: 'Waiting for verification', value: pendingAmount, display: rupees(String(pendingAmount)), hint: `${plural(money?.pendingAdvance.count ?? 0, 'advance')} · ${plural(money?.pendingBalance.count ?? 0, 'balance')}` },
                    { label: 'Balance to collect (loaded)', value: Number(money?.balanceDue.amount ?? 0), display: rupees(money?.balanceDue.amount), hint: plural(money?.balanceDue.count ?? 0, 'order') },
                    { label: 'Total outstanding', value: Number(money?.outstanding.amount ?? 0), display: rupees(money?.outstanding.amount), hint: plural(money?.outstanding.count ?? 0, 'open order') },
                  ]}
                />
              </CardContent>
            </Card>
          </Grid>
        )}
        {showMoney && (
          <Grid size={{ xs: 12, md: 4 }}>
            <Card sx={{ height: '100%' }}>
              <CardContent>
                <Typography variant="subtitle1" component="h3" sx={{ mb: 2 }}>Open orders: payments & outstanding</Typography>
                {summary.isPending ? (
                  <Skeleton height={100} />
                ) : !summary.data?.money.length ? (
                  <Typography sx={{ color: 'text.secondary' }}>No orders yet.</Typography>
                ) : (
                  <Stack spacing={2}>
                    {summary.data.money.map((m) => {
                      const pct = Number(m.totalValue) ? (Number(m.received) / Number(m.totalValue)) * 100 : 0;
                      return (
                        <Box key={m.currency}>
                          {[
                            ['Order value (after credit)', m.totalValue],
                            ['Received', m.received],
                            ['Outstanding', m.outstanding],
                          ].map(([l, v]) => (
                            <Stack key={l} direction="row" spacing={2} sx={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
                              <Typography variant="body2" sx={{ color: 'text.secondary' }}>{l}</Typography>
                              <Typography sx={{ fontWeight: 700, fontSize: 15, whiteSpace: 'nowrap' }}>{formatMoney(v, m.currency)}</Typography>
                            </Stack>
                          ))}
                          <LinearProgress variant="determinate" value={Math.min(100, pct)} color="success" sx={{ height: 8, borderRadius: 4, mt: 1, bgcolor: (t) => (t.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.08)' : '#F1F2F4') }} aria-label={`${Math.round(pct)}% received`} />
                          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{Math.round(pct)}% received across {m.orders} open orders</Typography>
                        </Box>
                      );
                    })}
                    {summary.data.pendingVerification.map((p) => (
                      <Typography key={`${p.currency}-${p.type}`} variant="body2">
                        {p.n} {p.type.toLowerCase()} payment{p.n > 1 ? 's' : ''} ({formatMoney(p.amount, p.currency)}) waiting for Accounts
                      </Typography>
                    ))}
                  </Stack>
                )}
              </CardContent>
            </Card>
          </Grid>
        )}
      </Grid>
    </Box>
  );
}
