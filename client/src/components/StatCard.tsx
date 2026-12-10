import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router';
import { alpha, Box, ButtonBase, Skeleton, Typography, type Theme } from '@mui/material';
import { STAT_COLORS, type StatColor } from '../theme';

type Props = {
  label: string;
  value: ReactNode;
  icon: ReactNode;
  color: StatColor;
  to?: string;
  loading?: boolean;
  hint?: ReactNode;
};

/** The tile's colour for the current mode: the deep shade on white, the bright one on dark surfaces. */
const tone = (color: StatColor) => (t: Theme) => (t.palette.mode === 'dark' ? STAT_COLORS[color].glow : STAT_COLORS[color].ink);

/** Dashboard stat tile: soft tint of one colour, round icon, label, big number, optional line under it. */
export default function StatCard({ label, value, icon, color, to, loading, hint }: Props) {
  const long = typeof value === 'string' ? value.length : 0;
  const body = (
    <Box
      sx={{
        width: '100%',
        height: '100%',
        minHeight: { xs: 112, sm: 128 },
        p: { xs: 1.75, sm: 2 },
        borderRadius: '18px',
        textAlign: 'left',
        border: '1px solid',
        borderColor: (t) => alpha(tone(color)(t), t.palette.mode === 'dark' ? 0.28 : 0.16),
        // Tint over the card colour, so the tile stays readable in both modes.
        backgroundColor: 'background.paper',
        backgroundImage: (t) => {
          const c = alpha(tone(color)(t), t.palette.mode === 'dark' ? 0.1 : 0.07);
          return `linear-gradient(${c}, ${c})`;
        },
        transition: 'transform 240ms cubic-bezier(0.16, 1, 0.3, 1), box-shadow 240ms cubic-bezier(0.16, 1, 0.3, 1)',
        '&:hover': to ? { transform: 'translateY(-3px)', boxShadow: '0 12px 28px rgba(17,24,39,0.10)' } : undefined,
      }}
    >
      <Box
        sx={{
          width: 40,
          height: 40,
          borderRadius: '50%',
          bgcolor: (t) => alpha(tone(color)(t), t.palette.mode === 'dark' ? 0.22 : 0.15),
          color: tone(color),
          display: 'grid',
          placeItems: 'center',
          mb: 1.25,
          '& svg': { fontSize: 21 },
        }}
        aria-hidden
      >
        {icon}
      </Box>
      <Typography sx={{ fontSize: { xs: 12.5, sm: 13.5 }, fontWeight: 600, color: 'text.primary' }}>{label}</Typography>
      {loading ? (
        <Skeleton variant="text" width={60} sx={{ fontSize: 34 }} />
      ) : (
        <Typography
          sx={{
            fontSize: long > 11 ? { xs: 17, sm: 21 } : long > 8 ? { xs: 20, sm: 23 } : { xs: 24, sm: 28 },
            fontWeight: 800,
            whiteSpace: 'nowrap',
            lineHeight: 1.2,
            letterSpacing: '-0.02em',
            color: 'text.primary',
          }}
        >
          {value}
        </Typography>
      )}
      {hint && (
        <Typography component="div" sx={{ fontSize: 12.5, mt: 0.25, color: 'text.secondary' }}>
          {hint}
        </Typography>
      )}
    </Box>
  );

  if (!to) return body;
  return (
    <ButtonBase component={RouterLink} to={to} sx={{ display: 'block', width: '100%', height: '100%', borderRadius: '18px' }} aria-label={`${label}: ${typeof value === 'string' || typeof value === 'number' ? value : ''}`}>
      {body}
    </ButtonBase>
  );
}
