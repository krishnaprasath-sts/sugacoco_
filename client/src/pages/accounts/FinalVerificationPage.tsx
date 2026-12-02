import { Box, Card, Skeleton, Stack, Typography } from '@mui/material';
import TaskAltOutlined from '@mui/icons-material/TaskAltOutlined';
import { useFinalQueue, type FinalRow } from '../../api/stages';
import { formatDateTime, formatMoney } from '../../lib/format';
import PageHeader from '../../components/PageHeader';
import ListPagination from '../../components/ListPagination';
import { usePaged } from '../../lib/usePaged';
import EmptyState from '../../components/EmptyState';
import ErrorState from '../../components/ErrorState';
import StageOrderCard from '../../components/StageOrderCard';

/**
 * Accounts, after the BL is released:
 *  1. confirm the courier of documents (once Documentation has couriered them);
 *  2. complete the order after the customer has collected the shipment.
 */
export default function FinalVerificationPage() {
  const { data, isPending, error, refetch } = useFinalQueue();
  return (
    <Box>
      <PageHeader overline="Accounts" title="Completion" subtitle="Confirm the courier of documents, and complete orders once the customer has collected the shipment." />
      {error && <ErrorState error={error} onRetry={() => refetch()} />}
      {isPending && <Skeleton variant="rounded" height={110} />}
      {data && (
        <>
          <Section
            title="Courier to confirm"
            hint="Documentation has couriered the documents. Confirm the courier on the order."
            rows={data.courier}
            pageKey="courierPage"
            action="Confirm courier"
            empty="No courier waiting for confirmation"
          />
          <Section
            title="Ready for completion"
            hint="The customer has collected the shipment and every step is confirmed. Complete the order to close it."
            rows={data.orders}
            pageKey="page"
            action="Complete order"
            empty="No orders ready for completion"
          />
        </>
      )}
    </Box>
  );
}

function Section(props: { title: string; hint: string; rows: FinalRow[]; pageKey: string; action: string; empty: string }) {
  const paged = usePaged(props.rows, undefined, null, props.pageKey);
  return (
    <Box sx={{ mb: 4 }}>
      <Typography variant="h6" component="h2">
        {props.title} ({props.rows.length})
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
        {props.hint}
      </Typography>
      <ListPagination page={paged.page} pageSize={paged.pageSize} total={paged.total} onChange={paged.setPage} noun="orders" placement="top" />
      <Stack spacing={1.5}>
        {!props.rows.length && (
          <Card>
            <EmptyState icon={<TaskAltOutlined />} title={props.empty} />
          </Card>
        )}
        {paged.pageItems.map((o) => {
          const outstanding = Number(o.totalValue) - Number(o.received);
          return (
            <StageOrderCard
              key={o.id}
              row={o}
              meta={[
                { label: 'Order total', value: formatMoney(o.totalValue, o.currency) },
                { label: 'Received', value: formatMoney(o.received, o.currency) },
                { label: 'Difference', value: formatMoney(outstanding, o.currency), tone: Math.abs(outstanding) >= 0.005 ? 'warning' : 'success' },
                { label: 'Waiting since', value: formatDateTime(o.statusChangedAt) },
              ]}
              action={{ label: props.action, primary: true }}
            />
          );
        })}
        <ListPagination page={paged.page} pageSize={paged.pageSize} total={paged.total} onChange={paged.setPage} noun="orders" />
      </Stack>
    </Box>
  );
}
