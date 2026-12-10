/** MD/Admin screens: pending actions, cancellations. The overview (dashboard) is in AdminDashboard.tsx. */
import { useUrlPage, useUrlState } from '../../lib/useUrlState';
import { Box, Card, Chip, Skeleton, Stack, TextField, InputAdornment, Typography } from '@mui/material';
import SearchOutlined from '@mui/icons-material/SearchOutlined';
import BlockOutlined from '@mui/icons-material/BlockOutlined';
import { useMe } from '../../auth/useAuth';
import { DEPARTMENT_LABEL as ROLE_LABEL, type Department } from '../../auth/roles';
import { useMemo } from 'react';
import { useCancellations, usePendingActions, type CancellationRow } from '../../api/stages';
import ListPagination from '../../components/ListPagination';
import { usePaged } from '../../lib/usePaged';
import { usePageSize } from '../../lib/pageSize';
import { STATUS } from '../../workflow/statuses';
import { formatDateTime, formatMoney } from '../../lib/format';
import PageHeader from '../../components/PageHeader';
import StatusChip from '../../components/StatusChip';
import EmptyState from '../../components/EmptyState';
import ErrorState from '../../components/ErrorState';
import ResponsiveTable, { OrderLink } from '../../components/ResponsiveTable';

export { AdminOverviewPage } from './AdminDashboard';

const DEPTS: Department[] = ['SALES', 'ACCOUNTS', 'QC', 'PACKAGING', 'DOCUMENTATION'];

const waited = (h: number) => {
  if (h < 1) return 'Under 1 hour';
  if (h < 24) return `${h} hour${h > 1 ? 's' : ''}`;
  const d = Math.floor(h / 24);
  return `${d} day${d > 1 ? 's' : ''}${h % 24 ? ` ${h % 24} h` : ''}`;
};
const LATE_HOURS = 72;

/** One list of every open order: who must act, what stage, how long it has waited. Longest wait first. */
export function PendingActionsPage() {
  const { data, isPending, error, refetch } = usePendingActions();
  const all = useMemo(() => [...(data?.orders ?? [])].sort((a, b) => b.hoursWaiting - a.hoursWaiting), [data]);
  // Kept in the URL so Back from an order returns to the same filter, search and page.
  const [deptRaw, setDept] = useUrlState('dept', 'ALL');
  const dept = deptRaw as Department | 'ALL';
  const [lateRaw, setLateRaw] = useUrlState('late');
  const lateOnly = lateRaw === '1';
  const [search, setSearch] = useUrlState('q');
  const term = search.trim().toLowerCase();
  const shown = all.filter(
    (o) =>
      (dept === 'ALL' || o.owner === dept) &&
      (!lateOnly || o.hoursWaiting >= LATE_HOURS) &&
      (!term || [o.orderNo, o.piNumber, o.customerName].some((v) => v?.toLowerCase().includes(term))),
  );
  const { pageItems, page, setPage, total, pageSize } = usePaged(shown, undefined, `${dept}|${lateOnly}|${term}`);
  const count = (d: Department) => all.filter((o) => o.owner === d).length;
  const late = all.filter((o) => o.hoursWaiting >= LATE_HOURS).length;

  return (
    <Box>
      <PageHeader overline="MD / Admin" title="Pending Actions" subtitle="Open orders and which team must act next. Longest wait on top." />
      {error && <ErrorState error={error} onRetry={() => refetch()} />}

      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ mb: 2, alignItems: { md: 'center' }, justifyContent: 'space-between' }}>
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }} role="group" aria-label="Filter by team">
          <Chip label={`All (${all.length})`} color={dept === 'ALL' ? 'primary' : 'default'} variant={dept === 'ALL' ? 'filled' : 'outlined'} onClick={() => setDept('ALL')} aria-pressed={dept === 'ALL'} />
          {DEPTS.map((d) => (
            <Chip key={d} label={`${ROLE_LABEL[d]} (${count(d)})`} color={dept === d ? 'primary' : 'default'} variant={dept === d ? 'filled' : 'outlined'} onClick={() => setDept(d)} aria-pressed={dept === d} />
          ))}
          <Chip
            label={`Late, 3+ days (${late})`}
            color={lateOnly ? 'error' : late ? 'error' : 'default'}
            variant={lateOnly ? 'filled' : 'outlined'}
            onClick={() => setLateRaw(lateOnly ? '' : '1')}
            aria-pressed={lateOnly}
          />
        </Stack>
        <TextField
          size="small"
          placeholder="Search order, PI or customer"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          sx={{ width: { xs: '100%', md: 280 } }}
          slotProps={{
            htmlInput: { 'aria-label': 'Search pending orders' },
            input: { startAdornment: <InputAdornment position="start"><SearchOutlined fontSize="small" /></InputAdornment> },
          }}
        />
      </Stack>

      <ListPagination page={page} pageSize={pageSize} total={total} onChange={setPage} noun="orders" placement="top" />
      <Card>
        <ResponsiveTable
          ariaLabel="Pending orders"
          minWidth={640}
          loading={isPending}
          rows={pageItems}
          rowKey={(o) => o.id}
          columns={[
            { label: 'Order', mobile: 'title', render: (o) => <OrderLink id={o.id} no={o.orderNo} pi={`PI ${o.piNumber}`} /> },
            { label: 'Customer', mobile: 'sub', render: (o) => o.customerName },
            { label: 'Who must act', nowrap: true, cellSx: { fontWeight: 600 }, render: (o) => <Box component="span" sx={{ fontWeight: 600 }}>{o.owner ? ROLE_LABEL[o.owner] : '—'}</Box> },
            { label: 'Stage', mobile: 'full', render: (o) => <StatusChip status={o.status} /> },
            {
              label: 'Waiting',
              align: 'right',
              nowrap: true,
              mobile: 'end',
              render: (o) => (
                <Typography component="span" sx={{ fontWeight: 600, fontSize: 13.5, color: o.hoursWaiting >= LATE_HOURS ? 'error.main' : o.hoursWaiting >= 24 ? 'warning.dark' : 'text.primary' }}>
                  {waited(o.hoursWaiting)}
                </Typography>
              ),
            },
          ]}
        />
        {!isPending && !error && !shown.length && (
          <EmptyState title={all.length ? 'No orders match' : 'No open orders'} text={all.length ? 'Try another team, or clear the search.' : 'Every order is closed or cancelled.'} />
        )}
        <ListPagination page={page} pageSize={pageSize} total={total} onChange={setPage} noun="orders" inset />
      </Card>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1.5 }}>
        Waiting time: black under 1 day, orange 1–3 days, red 3+ days.
      </Typography>
    </Box>
  );
}

export function CancellationsPage() {
  const [page, setPage] = useUrlPage();
  const [pageSize] = usePageSize();
  const { data, isPending, error, refetch } = useCancellations(page, pageSize);
  const { data: me } = useMe();
  return (
    <Box>
      <PageHeader overline="MD / Admin" title="Cancellations" subtitle="Cancelled orders / PIs. Open an order and use Cancel order to add one." />
      <ListPagination page={page} pageSize={pageSize} total={data?.total ?? 0} onChange={setPage} noun="cancellations" placement="top" />
      <Card>
        {error ? <ErrorState error={error} onRetry={() => refetch()} compact /> : isPending ? <Skeleton height={120} /> : !data?.cancellations.length ? (
          <EmptyState icon={<BlockOutlined />} title="No cancelled orders" />
        ) : (
          <ResponsiveTable
            ariaLabel="Cancelled orders"
            minWidth={820}
            rows={data.cancellations}
            rowKey={(c) => c.id}
            columns={[
              { label: 'Order / PI', mobile: 'title', render: (c) => <OrderLink id={c.orderId} no={c.orderNo} pi={c.piNumber} /> },
              { label: 'Customer', mobile: 'sub', render: (c) => c.customerName },
              // Order value only for people who may see prices (the server leaves it out for the others).
              ...(me?.canViewPricing
                ? [{ label: 'Value', align: 'right' as const, nowrap: true, mobile: 'end' as const, render: (c: CancellationRow) => formatMoney(c.totalValue, c.currency) }]
                : []),
              { label: 'Stage when cancelled', render: (c) => STATUS[c.statusBefore].label },
              { label: 'Reason', mobile: 'full', cellSx: { maxWidth: 300 }, render: (c) => c.reason },
              {
                label: 'Cancelled',
                nowrap: true,
                render: (c) => (
                  <>
                    {c.cancelledByName}
                    <Typography variant="body2" sx={{ color: 'text.secondary' }}>{formatDateTime(c.cancelledAt)}</Typography>
                  </>
                ),
              },
            ]}
          />
        )}
      </Card>
      <ListPagination page={page} pageSize={pageSize} total={data?.total ?? 0} onChange={setPage} noun="cancellations" />
    </Box>
  );
}
