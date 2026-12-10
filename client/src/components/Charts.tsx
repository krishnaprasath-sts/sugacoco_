/** Small dependency-free charts for dashboards: a donut with legend and a horizontal bar list. */
import { useState } from 'react';
import { Box, Skeleton, Stack, Tooltip, Typography } from '@mui/material';

/** Fixed categorical order (validated palette). Assign by position, never cycle. */
export const SERIES = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#5c8a00'];

export type Slice = { label: string; value: number; color: string };

/** Donut with the total in the middle and a legend listing every slice with its count and share.
 *  `vertical` puts the legend under the donut, for narrow cards. */
export function DonutChart({ data, loading, centerLabel = 'Total', vertical }: { data: Slice[]; loading?: boolean; centerLabel?: string; vertical?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = data.reduce((n, d) => n + d.value, 0);
  const size = 180;
  const r = 70;
  const stroke = 24;
  const C = 2 * Math.PI * r;
  const gap = data.filter((d) => d.value > 0).length > 1 ? 2 : 0; // 2px surface gap between segments

  if (loading) return <Skeleton variant="circular" width={size} height={size} sx={{ mx: 'auto' }} />;

  let offset = 0;
  const active = hover !== null ? data[hover] : null;
  return (
    <Stack direction={vertical ? 'column' : { xs: 'column', sm: 'row' }} spacing={vertical ? 2 : 3} sx={{ alignItems: 'center' }}>
      <Box sx={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={data.map((d) => `${d.label}: ${d.value}`).join(', ')}>
          <Box component="circle" cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} sx={{ stroke: (t) => (t.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.08)' : '#F1F2F4') }} />
          {total > 0 &&
            data.map((d, i) => {
              const len = (d.value / total) * C;
              const dash = Math.max(0, len - gap);
              const el = d.value > 0 && (
                <circle
                  key={d.label}
                  cx={size / 2}
                  cy={size / 2}
                  r={r}
                  fill="none"
                  stroke={d.color}
                  strokeWidth={hover === i ? stroke + 4 : stroke}
                  strokeDasharray={`${dash} ${C - dash}`}
                  strokeDashoffset={-offset}
                  transform={`rotate(-90 ${size / 2} ${size / 2})`}
                  style={{ cursor: 'pointer', transition: 'stroke-width 120ms ease', opacity: hover === null || hover === i ? 1 : 0.45 }}
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                />
              );
              offset += len;
              return el;
            })}
        </svg>
        <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', textAlign: 'center', pointerEvents: 'none' }}>
          <Box>
            <Typography sx={{ fontSize: 26, fontWeight: 800, lineHeight: 1.1 }}>{active ? active.value : total}</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', maxWidth: 100 }}>{active ? active.label : centerLabel}</Typography>
          </Box>
        </Box>
      </Box>
      <Stack spacing={vertical ? 0.25 : 1} sx={{ flex: 1, width: '100%' }}>
        {data.map((d, i) => (
          <Stack
            key={d.label}
            direction="row"
            spacing={1.25}
            sx={{
              alignItems: 'center',
              px: 1,
              py: 0.5,
              borderRadius: 1,
              bgcolor: (t) => hover === i
                ? (t.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.06)' : '#F4F5F7')
                : 'transparent',
              cursor: 'default',
            }}
            onMouseEnter={() => setHover(i)}
            onMouseLeave={() => setHover(null)}
          >
            <Box sx={{ width: 12, height: 12, borderRadius: '3px', bgcolor: d.color, flexShrink: 0 }} />
            <Typography sx={{ flex: 1 }}>{d.label}</Typography>
            <Typography sx={{ fontWeight: 700 }}>{d.value}</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', width: 40, textAlign: 'right' }}>
              {total ? Math.round((d.value / total) * 100) : 0}%
            </Typography>
          </Stack>
        ))}
      </Stack>
    </Stack>
  );
}

export type Bar = { label: string; value: number; display?: string; hint?: string };

/** Horizontal single-series bars, value labelled at the end. Hover shows the hint. */
export function BarList({ data, loading, color = 'primary.main' }: { data: Bar[]; loading?: boolean; color?: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  if (loading) return <Stack spacing={1.5}>{data.map((d) => <Skeleton key={d.label} height={28} />)}</Stack>;
  return (
    <Stack spacing={1.5}>
      {data.map((d) => (
        <Tooltip key={d.label} title={d.hint ?? ''} placement="top" disableHoverListener={!d.hint} arrow>
          <Box sx={{ '&:hover .bar': { filter: 'brightness(1.12)' } }}>
            <Stack direction="row" sx={{ justifyContent: 'space-between', mb: 0.5, gap: 1 }}>
              <Typography variant="body2">{d.label}</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}>{d.display ?? d.value}</Typography>
            </Stack>
            <Box sx={{ height: 12, borderRadius: '6px', bgcolor: (theme) => theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.08)' : '#F1F2F4', overflow: 'hidden' }} role="img" aria-label={`${d.label}: ${d.display ?? d.value}`}>
              <Box className="bar" sx={{ height: '100%', width: `${(d.value / max) * 100}%`, minWidth: d.value > 0 ? 6 : 0, bgcolor: color, borderRadius: '0 4px 4px 0', transition: 'width 300ms ease' }} />
            </Box>
          </Box>
        </Tooltip>
      ))}
    </Stack>
  );
}

export type StackSeries = { label: string; color: string; values: number[] };

/** Rounds the top of the scale up to 1, 2 or 5 times a power of ten (at least 4), so the grid lines are whole numbers. */
function niceMax(v: number) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

/**
 * Stacked columns: one column per category (a stage), one segment per series (a manufacturing unit).
 * The total stands above each column; hover a segment for its own number. Screen readers get the same data as a table.
 */
export function StackedColumns({ categories, series, loading, height = 210, unit = 'orders' }: { categories: string[]; series: StackSeries[]; loading?: boolean; height?: number; unit?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (loading) return <Skeleton variant="rounded" height={height + 56} />;
  const totals = categories.map((_, ci) => series.reduce((n, s) => n + (s.values[ci] ?? 0), 0));
  const top = niceMax(Math.max(0, ...totals));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => top * f);
  const px = (v: number) => (v / top) * height;
  return (
    <Box>
      {series.length > 1 && (
        <Stack direction="row" useFlexGap spacing={2} sx={{ flexWrap: 'wrap', rowGap: 0.5, mb: 1.5 }}>
          {series.map((s, i) => (
            <Stack key={s.label} direction="row" spacing={0.75} sx={{ alignItems: 'center', cursor: 'default', opacity: hover === null || hover === i ? 1 : 0.45 }} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <Box sx={{ width: 10, height: 10, borderRadius: '3px', bgcolor: s.color }} />
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>{s.label}</Typography>
            </Stack>
          ))}
        </Stack>
      )}
      {/* Phones: the plot keeps a readable width and scrolls sideways instead of squeezing the labels together. */}
      <Box sx={{ overflowX: 'auto' }}>
      <Box sx={{ display: 'flex', gap: 1, minWidth: categories.length * 64 + 34 }} aria-hidden>
        {/* y axis: whole-number ticks */}
        <Box sx={{ position: 'relative', width: 26, height, mt: '20px', flexShrink: 0 }}>
          {ticks.map((t) => (
            <Typography key={t} sx={{ position: 'absolute', right: 0, bottom: px(t) - 8, fontSize: 11, lineHeight: '16px', color: 'text.secondary' }}>
              {Number.isInteger(t) ? t : ''}
            </Typography>
          ))}
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Box sx={{ position: 'relative', height: height + 20 }}>
            {ticks.map((t) => (
              <Box key={t} sx={{ position: 'absolute', left: 0, right: 0, bottom: px(t), borderTop: '1px solid', borderColor: 'divider', opacity: t === 0 ? 1 : 0.7 }} />
            ))}
            <Box sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'flex-end' }}>
              {categories.map((c, ci) => {
                const shown = series.map((s, si) => ({ s, si, v: s.values[ci] ?? 0 })).filter((x) => x.v > 0);
                return (
                  <Box key={c} sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%' }}>
                    <Typography sx={{ fontSize: 12, fontWeight: 700, lineHeight: '18px', color: totals[ci] ? 'text.primary' : 'text.disabled' }}>{totals[ci]}</Typography>
                    <Box sx={{ width: '56%', maxWidth: 46, minWidth: 14, display: 'flex', flexDirection: 'column-reverse', gap: '2px' }}>
                      {shown.map(({ s, si, v }, k) => (
                        <Tooltip key={s.label} title={`${s.label} · ${c}: ${v} ${unit}`} placement="top" arrow>
                          <Box
                            onMouseEnter={() => setHover(si)}
                            onMouseLeave={() => setHover(null)}
                            sx={{
                              // 2px gaps are taken out of the segment, so the column height still equals the total.
                              height: Math.max(3, px(v) - (k > 0 ? 2 : 0)),
                              bgcolor: s.color,
                              borderRadius: k === shown.length - 1 ? '4px 4px 0 0' : 0,
                              opacity: hover === null || hover === si ? 1 : 0.4,
                              transition: 'opacity 120ms ease, height 300ms ease',
                            }}
                          />
                        </Tooltip>
                      ))}
                    </Box>
                  </Box>
                );
              })}
            </Box>
          </Box>
          <Box sx={{ display: 'flex', mt: 0.75 }}>
            {categories.map((c) => (
              <Typography key={c} sx={{ flex: 1, minWidth: 0, textAlign: 'center', fontSize: 11.5, color: 'text.secondary', px: 0.25, lineHeight: 1.25 }}>
                {c}
              </Typography>
            ))}
          </Box>
        </Box>
      </Box>
      </Box>
      {/* Same numbers for screen readers. */}
      <Box component="table" sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>
        <thead>
          <tr>
            <th scope="col">Stage</th>
            {series.map((s) => <th key={s.label} scope="col">{s.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {categories.map((c, ci) => (
            <tr key={c}>
              <th scope="row">{c}</th>
              {series.map((s) => <td key={s.label}>{s.values[ci] ?? 0}</td>)}
            </tr>
          ))}
        </tbody>
      </Box>
    </Box>
  );
}
