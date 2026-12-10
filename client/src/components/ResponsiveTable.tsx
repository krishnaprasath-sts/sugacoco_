/** A table on desktop; on phones each row becomes a stacked block (title + amount on top, labelled fields below).
 *  Drop-in for <TableContainer> inside an existing <Card>. */
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router';
import {
  Box,
  Card,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
  useMediaQuery,
  useTheme,
  type SxProps,
} from '@mui/material';
import { ORDER_LINK_COLOR } from '../theme';

/** Order number link with the PI number under it. Used in most order tables. */
export function OrderLink({ id, no, pi, link = true }: { id: number; no: ReactNode; pi?: ReactNode; link?: boolean }) {
  return (
    <>
      <Typography
        component={link ? RouterLink : 'span'}
        to={`/orders/${id}`}
        onClick={(e: React.MouseEvent) => e.stopPropagation()}
        sx={{ fontWeight: 600, fontSize: 14, color: link ? ORDER_LINK_COLOR : 'text.primary', whiteSpace: 'nowrap' }}
      >
        {no}
      </Typography>
      {pi && <Typography variant="body2" sx={{ color: 'text.secondary', fontWeight: 400 }}>{pi}</Typography>}
    </>
  );
}

export type Column<T> = {
  label: string;
  render: (row: T) => ReactNode;
  align?: 'left' | 'right' | 'center';
  nowrap?: boolean;
  cellSx?: SxProps;
  /**
   * Where the column goes on phones:
   * title = top left (main identifier), end = top right (amount / time), sub = under the title,
   * field = label + value in a two-column grid (default), full = label + value across the width (long text), hide = not shown.
   */
  mobile?: 'title' | 'end' | 'sub' | 'field' | 'full' | 'hide';
  /** Phones: hide the small label above the value (e.g. for a button). */
  hideMobileLabel?: boolean;
};

type Props<T> = {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  loading?: boolean;
  /** Desktop table min width; narrower screens scroll the table sideways. */
  minWidth?: number;
  onRowClick?: (row: T) => void;
  ariaLabel?: string;
  /** Desktop only: extra row styles, e.g. highlight. */
  rowSx?: (row: T) => SxProps | undefined;
  size?: 'small' | 'medium';
  /** "Total" lines under the rows (reports): each value sits under the column with that label. */
  totals?: TotalLine[];
};

/** One "Total" line. `values`: column label → what to show under that column. */
export type TotalLine = { key: string; label: ReactNode; values: Record<string, ReactNode> };

const TOTAL_BG = (t: { palette: { mode: string } }) => (t.palette.mode === 'dark' ? 'rgba(245, 130, 32, 0.14)' : '#FBF1E8');

export default function ResponsiveTable<T>({ columns, rows, rowKey, loading, minWidth, onRowClick, ariaLabel, rowSx, size, totals }: Props<T>) {
  const theme = useTheme();
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'), { noSsr: true });

  if (!isDesktop) {
    const pick = (m: Column<T>['mobile']) => columns.filter((c) => (c.mobile ?? 'field') === m);
    const [titles, ends, subs, fields, fulls] = [pick('title'), pick('end'), pick('sub'), pick('field'), pick('full')];
    return (
      // Each row is its own card with a gap between them. `data-row-cards` tells the card
      // around this list (see MuiCard in theme.ts) to drop its own background and border.
      <Box
        role="list"
        aria-label={ariaLabel}
        data-row-cards={loading || rows.length > 0 ? '' : undefined}
        sx={{ display: 'grid', gap: 1.5, '* + &': { mt: 1.5 } }}
      >
        {loading &&
          Array.from({ length: 3 }).map((_, i) => (
            <Card key={i} sx={{ p: 2 }}>
              <Skeleton width="50%" />
              <Skeleton width="80%" />
            </Card>
          ))}
        {rows.map((row) => (
          <Card
            key={rowKey(row)}
            role="listitem"
            onClick={onRowClick ? () => onRowClick(row) : undefined}
            sx={{
              px: 2,
              py: 1.75,
              cursor: onRowClick ? 'pointer' : undefined,
              transition: 'background-color 180ms ease',
              '&:hover': onRowClick ? { bgcolor: (t) => t.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.05)' : '#FAFAFB' } : undefined,
              '&:active': onRowClick ? { bgcolor: (t) => t.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.08)' : '#F1F2F4' } : undefined,
            }}
          >
            {(titles.length > 0 || ends.length > 0) && (
              <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 1.5 }}>
                <Box sx={{ minWidth: 0, fontWeight: 600, wordBreak: 'break-word' }}>
                  {titles.map((c) => <Box key={c.label}>{c.render(row)}</Box>)}
                </Box>
                {ends.length > 0 && (
                  <Box sx={{ textAlign: 'right', flexShrink: 0, fontWeight: 600 }}>
                    {ends.map((c) => <Box key={c.label}>{c.render(row)}</Box>)}
                  </Box>
                )}
              </Stack>
            )}
            {subs.map((c) => (
              <Box key={c.label} sx={{ color: 'text.secondary', fontSize: 13, mt: 0.25, wordBreak: 'break-word' }}>{c.render(row)}</Box>
            ))}
            {fields.length > 0 && (
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(4, minmax(0, 1fr))' }, columnGap: 2, rowGap: 1, mt: 1.25 }}>
                {fields.map((c) => (
                  <Box key={c.label} sx={{ minWidth: 0 }}>
                    <Typography sx={{ fontSize: 11.5, color: 'text.secondary', lineHeight: 1.3 }}>{c.label}</Typography>
                    <Box sx={{ fontSize: 13.5, wordBreak: 'break-word' }}>{c.render(row)}</Box>
                  </Box>
                ))}
              </Box>
            )}
            {fulls.map((c) => (
              <Box key={c.label} sx={{ mt: 1.25 }}>
                {!c.hideMobileLabel && <Typography sx={{ fontSize: 11.5, color: 'text.secondary', lineHeight: 1.3 }}>{c.label}</Typography>}
                <Box sx={{ fontSize: 13.5, wordBreak: 'break-word' }}>{c.render(row)}</Box>
              </Box>
            ))}
          </Card>
        ))}
        {/* Totals: one shaded card each, label on top and the figures in the same two-column grid. */}
        {rows.length > 0 &&
          totals?.map((t) => (
            <Card key={`total-${t.key}`} role="listitem" sx={{ px: 2, py: 1.75, bgcolor: TOTAL_BG, borderColor: 'primary.main' }}>
              <Box sx={{ fontWeight: 700, color: 'primary.main' }}>{t.label}</Box>
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(4, minmax(0, 1fr))' }, columnGap: 2, rowGap: 1, mt: 1 }}>
                {columns
                  .filter((c) => t.values[c.label] !== undefined)
                  .map((c) => (
                    <Box key={c.label} sx={{ minWidth: 0 }}>
                      <Typography sx={{ fontSize: 11.5, color: 'text.secondary', lineHeight: 1.3 }}>{c.label}</Typography>
                      <Box sx={{ fontSize: 13.5, fontWeight: 700, wordBreak: 'break-word' }}>{t.values[c.label]}</Box>
                    </Box>
                  ))}
              </Box>
            </Card>
          ))}
      </Box>
    );
  }

  return (
    <TableContainer>
      <Table size={size} sx={{ minWidth }} aria-label={ariaLabel}>
        <TableHead>
          <TableRow>
            {columns.map((c) => (
              <TableCell key={c.label} align={c.align}>{c.label}</TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {loading &&
            Array.from({ length: 5 }).map((_, i) => (
              <TableRow key={i}>
                <TableCell colSpan={columns.length}><Skeleton height={32} /></TableCell>
              </TableRow>
            ))}
          {rows.map((row) => (
            <TableRow
              key={rowKey(row)}
              hover
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              sx={{ cursor: onRowClick ? 'pointer' : undefined, ...(rowSx?.(row) as object) }}
            >
              {columns.map((c) => (
                <TableCell key={c.label} align={c.align} sx={{ ...(c.nowrap ? { whiteSpace: 'nowrap' } : {}), ...(c.cellSx as object) }}>
                  {c.render(row)}
                </TableCell>
              ))}
            </TableRow>
          ))}
          {/* Totals: shaded, bold, with a coloured line above the first one so they stand apart from the rows. */}
          {rows.length > 0 &&
            totals?.map((t, ti) => {
              // The label runs across the empty columns before the first figure, so a longer label has room.
              const firstFigure = columns.findIndex((c) => t.values[c.label] !== undefined);
              const labelSpan = Math.max(1, firstFigure < 0 ? columns.length : firstFigure);
              return (
                <TableRow
                  key={`total-${t.key}`}
                  sx={{
                    bgcolor: TOTAL_BG,
                    '& td': { fontWeight: 700, color: 'primary.main', fontSize: '0.875rem', py: 1.5, borderBottom: 0, ...(ti === 0 ? { borderTop: '2px solid', borderTopColor: 'primary.main' } : {}) },
                  }}
                >
                  {firstFigure !== 0 && <TableCell colSpan={labelSpan}>{t.label}</TableCell>}
                  {columns.slice(firstFigure === 0 ? 0 : labelSpan).map((c) => (
                    <TableCell key={c.label} align={c.align} sx={{ whiteSpace: 'nowrap' }}>
                      {t.values[c.label] ?? ''}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
