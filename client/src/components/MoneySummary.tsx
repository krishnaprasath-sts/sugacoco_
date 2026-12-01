import { useState } from 'react';
import { Chip, Grid, Stack } from '@mui/material';
import TodayOutlined from '@mui/icons-material/TodayOutlined';
import CalendarMonthOutlined from '@mui/icons-material/CalendarMonthOutlined';
import HourglassEmptyOutlined from '@mui/icons-material/HourglassEmptyOutlined';
import AccountBalanceWalletOutlined from '@mui/icons-material/AccountBalanceWalletOutlined';
import LocalShippingOutlined from '@mui/icons-material/LocalShippingOutlined';
import { useMoneySummary } from '../api/notifications';
import { formatMoneyWhole } from '../lib/format';
import { currencyLabel } from '../lib/money';
import StatCard from './StatCard';

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Money figures for one currency at a time (rupees, dollars and euros are never added together).
 * `currencies` lists the ones that have figures; the first is shown until the person picks another.
 */
export function useMoneyFigures(enabled = true) {
  const { data, isPending } = useMoneySummary(enabled);
  const [chosen, setChosen] = useState<string | null>(null);
  const all = data?.byCurrency ?? [];
  const money = all.find((m) => m.currency === chosen) ?? all[0];
  return { money, isPending, currency: money?.currency ?? 'INR', currencies: all.map((m) => m.currency), setCurrency: setChosen };
}

/** INR / USD / EUR choice for the money figures. Hidden while only one currency is in use. */
export function CurrencySwitch({ currencies, value, onChange }: { currencies: string[]; value: string; onChange: (currency: string) => void }) {
  if (currencies.length < 2) return null;
  return (
    <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }} role="group" aria-label="Show amounts in">
      {currencies.map((c) => (
        <Chip
          key={c}
          label={currencyLabel(c)}
          color={c === value ? 'primary' : 'default'}
          variant={c === value ? 'filled' : 'outlined'}
          onClick={() => onChange(c)}
          aria-pressed={c === value}
        />
      ))}
    </Stack>
  );
}

/** Received today / this month, waiting for verification, still to collect. Accounts and MD/Admin. */
export default function MoneySummary({ pendingLink }: { pendingLink?: string }) {
  const { money: data, isPending, currency, currencies, setCurrency } = useMoneyFigures();
  const amount = (v?: string | number) => formatMoneyWhole(v, currency);
  const pendingAmount = Number(data?.pendingAdvance.amount ?? 0) + Number(data?.pendingBalance.amount ?? 0);
  const pendingCount = (data?.pendingAdvance.count ?? 0) + (data?.pendingBalance.count ?? 0);
  const tiles = [
    { label: 'Received today', color: 'green' as const, icon: <TodayOutlined />, value: amount(data?.receivedToday.amount), hint: n(data?.receivedToday.count ?? 0, 'payment') },
    { label: 'Received this month', color: 'teal' as const, icon: <CalendarMonthOutlined />, value: amount(data?.receivedMonth.amount), hint: n(data?.receivedMonth.count ?? 0, 'payment') },
    {
      label: 'Waiting for verification',
      color: 'pink' as const,
      icon: <HourglassEmptyOutlined />,
      value: amount(pendingAmount),
      hint: `${n(data?.pendingAdvance.count ?? 0, 'advance', 'advances')} · ${n(data?.pendingBalance.count ?? 0, 'balance', 'balances')}`,
      to: pendingCount ? pendingLink : undefined,
    },
    { label: 'Balance to collect', color: 'olive' as const, icon: <LocalShippingOutlined />, value: amount(data?.balanceDue.amount), hint: `Loaded · ${n(data?.balanceDue.count ?? 0, 'order')}` },
    { label: 'Total outstanding', color: 'violet' as const, icon: <AccountBalanceWalletOutlined />, value: amount(data?.outstanding.amount), hint: `Open orders · ${n(data?.outstanding.count ?? 0, 'order')}` },
  ];
  return (
    <>
      {currencies.length > 1 && (
        <Stack sx={{ mb: 1.5 }}>
          <CurrencySwitch currencies={currencies} value={currency} onChange={setCurrency} />
        </Stack>
      )}
      <Grid container spacing={2.5} sx={{ mb: 3 }}>
        {/* Phones: two tiles per row (the last one full width) so the queue starts within the first screen. */}
        {tiles.map((t, i) => (
          <Grid key={t.label} size={{ xs: i === tiles.length - 1 ? 12 : 6, sm: 6, lg: 'grow' }}>
            <StatCard {...t} loading={isPending} />
          </Grid>
        ))}
      </Grid>
    </>
  );
}
