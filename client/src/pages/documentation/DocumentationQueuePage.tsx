import { useSearchParams } from 'react-router';
import { Alert, Box, Card, Chip, Grid, Skeleton, Stack, Tab, Tabs } from '@mui/material';
import PlaylistAddOutlined from '@mui/icons-material/PlaylistAddOutlined';
import LocalShippingOutlined from '@mui/icons-material/LocalShippingOutlined';
import AccountBalanceOutlined from '@mui/icons-material/AccountBalanceOutlined';
import DescriptionOutlined from '@mui/icons-material/DescriptionOutlined';
import { useMe } from '../../auth/useAuth';
import { useDocumentationQueue, type StageRow } from '../../api/stages';
import { formatDateTime } from '../../lib/format';
import { QC_STATUS_LABEL, type OrderStatus, type QcStatus } from '../../workflow/statuses';
import PageHeader from '../../components/PageHeader';
import ListPagination from '../../components/ListPagination';
import { usePaged } from '../../lib/usePaged';
import StatCard from '../../components/StatCard';
import EmptyState from '../../components/EmptyState';
import ErrorState from '../../components/ErrorState';
import StageOrderCard from '../../components/StageOrderCard';

// Flow: book (can start during production) → load → gate-in → balance approved by Accounts → BL release → courier & email.
const GROUPS: { key: string; label: string; statuses: OrderStatus[]; empty: string }[] = [
  { key: 'start', label: 'To start', statuses: ['READY_FOR_DOCUMENTATION'], empty: 'No packed orders waiting for loading.' },
  { key: 'loading', label: 'Loading & gate-in', statuses: ['DOCUMENTATION_IN_PROGRESS'], empty: 'No orders being loaded.' },
  { key: 'balance', label: 'Waiting for balance', statuses: ['AWAITING_BALANCE_VERIFICATION', 'BALANCE_REJECTED'], empty: 'No orders waiting for balance payment.' },
  { key: 'release', label: 'BL release', statuses: ['AWAITING_DOCUMENT_RELEASE'], empty: 'No orders ready for the Bill of Lading release.' },
  { key: 'delivery', label: 'Courier & email', statuses: ['AWAITING_DELIVERY'], empty: 'No shipped orders waiting for documents courier or delivery.' },
  {
    key: 'production',
    label: 'In production',
    statuses: ['AWAITING_QC', 'QC_IN_PROGRESS', 'WAITING_FOR_MATERIALS', 'AWAITING_QUALITY_CHECK', 'AWAITING_PACKAGING', 'PACKAGING_IN_PROGRESS', 'PACKAGING_ON_HOLD', 'PACKAGING_ISSUE'],
    empty: 'No orders in production.',
  },
];

/** `defaultTab` lets the "Bill Release" menu item open the release tab directly. */
export default function DocumentationQueuePage({ defaultTab = 'start' }: { defaultTab?: string }) {
  const { data: me } = useMe();
  const [params, setParams] = useSearchParams();
  const tab = GROUPS.some((g) => g.key === params.get('tab')) ? params.get('tab')! : defaultTab;
  const { data, isPending, error, refetch } = useDocumentationQueue();
  const orders = data?.orders ?? [];
  const inGroup = (key: string) => orders.filter((o) => GROUPS.find((g) => g.key === key)!.statuses.includes(o.status));
  const group = GROUPS.find((g) => g.key === tab)!;
  const tabPaged = usePaged(inGroup(tab), undefined, tab);

  const meta = (r: StageRow) => [
    // Production (QC) status first, so Documentation can plan the booking (client change D1).
    { label: 'Production (QC)', value: r.qcStatus ? (QC_STATUS_LABEL[r.qcStatus as QcStatus] ?? r.qcStatus) : 'Not started' },
    { label: 'Containers', value: r.shipmentContainers != null ? `${r.containerCount ?? 0} of ${r.shipmentContainers}` : (r.containerCount ?? 0) },
    { label: 'Loaded', value: `${r.loadedCount ?? 0}/${r.containerCount ?? 0}` },
    { label: 'Gate-in', value: `${r.gatedCount ?? 0}/${r.containerCount ?? 0}` },
    { label: 'Released docs', value: r.releasedCount ?? 0 },
    { label: 'Last update', value: formatDateTime(r.statusChangedAt) },
  ];

  return (
    <Box>
      <PageHeader overline={`Welcome back, ${me?.name ?? ''}`} title={defaultTab === 'release' ? 'BL Release' : 'Documentation Queue'} subtitle="Container booking, loading, gate-in, BL release, then documents courier and email." />
      <Grid container spacing={2.5} sx={{ mb: 3 }}>
        {[
          { key: 'start', color: 'violet' as const, icon: <PlaylistAddOutlined /> },
          { key: 'loading', color: 'teal' as const, icon: <LocalShippingOutlined /> },
          { key: 'release', color: 'pink' as const, icon: <DescriptionOutlined /> },
          { key: 'delivery', color: 'olive' as const, icon: <AccountBalanceOutlined /> },
        ].map((t) => (
          <Grid key={t.key} size={{ xs: 6, md: 3 }}>
            <StatCard label={GROUPS.find((g) => g.key === t.key)!.label} value={inGroup(t.key).length} icon={t.icon} color={t.color} loading={isPending} to={`?tab=${t.key}`} />
          </Grid>
        ))}
      </Grid>
      <Tabs value={tab} onChange={(_, v) => setParams({ tab: v }, { replace: true })} variant="scrollable" allowScrollButtonsMobile sx={{ mb: 2 }}>
        {GROUPS.map((g) => (
          <Tab key={g.key} value={g.key} label={`${g.label} (${inGroup(g.key).length})`} />
        ))}
      </Tabs>
      {error && <ErrorState error={error} onRetry={() => refetch()} />}
      {tab === 'balance' && <Alert severity="info" sx={{ mb: 2 }}>Gate-in is done. The Bill of Lading can be released once Accounts approves the balance payment.</Alert>}
      {tab === 'production' && <Alert severity="info" sx={{ mb: 2 }}>Containers can be booked while production is going on. Loading and gate-in start after packaging is completed.</Alert>}
      {tab === 'delivery' && <Alert severity="info" sx={{ mb: 2 }}>The BL is released. Mark the documents as couriered and emailed; the order stays open until the customer collects the shipment.</Alert>}
      <ListPagination page={tabPaged.page} pageSize={tabPaged.pageSize} total={tabPaged.total} onChange={tabPaged.setPage} noun="orders" placement="top" />
      <Stack spacing={1.5}>
        {isPending && Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} variant="rounded" height={110} />)}
        {!error && !isPending && !inGroup(tab).length && (
          <Card>
            <EmptyState icon={<LocalShippingOutlined />} title={group.empty} />
          </Card>
        )}
        {tabPaged.pageItems.map((r) => {
          // Every container gated in: nothing left for Documentation until Sales records the balance.
          const waitingForSales =
            r.status === 'DOCUMENTATION_IN_PROGRESS' &&
            (r.containerCount ?? 0) > 0 &&
            r.gatedCount === r.containerCount &&
            (r.shipmentContainers == null || (r.containerCount ?? 0) >= r.shipmentContainers);
          // After the BL: Documentation's own steps are courier and email; the rest is with Accounts and Sales.
          const docsDone = tab === 'delivery' && !!r.couriered && !!r.emailed;
          // Before the BL: Documentation checks the invoice, then waits for the sales associate to confirm it.
          const invoiceWithSales = tab === 'release' && !!r.invoiceChecked && !r.invoiceConfirmed;
          return (
            <StageOrderCard
              key={r.id}
              row={r}
              meta={meta(r)}
              chips={
                waitingForSales ? (
                  <Chip size="small" variant="outlined" label="Gated in · waiting for balance" />
                ) : tab === 'release' ? (
                  <Chip
                    size="small"
                    variant="outlined"
                    color={r.invoiceConfirmed ? 'success' : 'warning'}
                    label={r.invoiceConfirmed ? 'Invoice confirmed' : r.invoiceChecked ? 'Invoice: waiting for Sales' : 'Invoice to check'}
                  />
                ) : tab === 'delivery' ? (
                  <>
                    <Chip size="small" variant="outlined" color={r.couriered ? 'success' : 'warning'} label={r.couriered ? 'Couriered' : 'Courier pending'} />
                    <Chip size="small" variant="outlined" color={r.emailed ? 'success' : 'warning'} label={r.emailed ? 'Emailed' : 'Email pending'} />
                  </>
                ) : undefined
              }
              action={{
                label: tab === 'start' ? 'Start loading' : tab === 'production' ? 'Book container' : tab === 'balance' || waitingForSales || docsDone || invoiceWithSales ? 'View' : 'Open',
                primary: tab !== 'balance' && tab !== 'production' && !waitingForSales && !docsDone && !invoiceWithSales,
              }}
            />
          );
        })}
        <ListPagination page={tabPaged.page} pageSize={tabPaged.pageSize} total={tabPaged.total} onChange={tabPaged.setPage} noun="orders" />
      </Stack>
    </Box>
  );
}
