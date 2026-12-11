import type { ComponentType, SVGAttributes } from 'react';
import { Box } from '@mui/material';
import IN from 'country-flag-icons/react/3x2/IN';
import LK from 'country-flag-icons/react/3x2/LK';
import TH from 'country-flag-icons/react/3x2/TH';
import ID from 'country-flag-icons/react/3x2/ID';

/** Official flags (3:2) for the countries Sugacoco manufactures in. Anything else gets its initials. */
const FLAGS: Record<string, ComponentType<SVGAttributes<SVGElement>>> = {
  india: IN,
  'sri lanka': LK,
  thailand: TH,
  indonesia: ID,
};

/** The whole flag in a small rounded rectangle, so no part of it is cropped away. `size` is the width. */
export default function UnitFlag({ unit, size = 46, color = '#9CA3AF' }: { unit: string; size?: number; color?: string }) {
  const Flag = FLAGS[unit.trim().toLowerCase()];
  const frame = {
    width: size,
    height: Math.round((size * 2) / 3),
    borderRadius: '5px',
    overflow: 'hidden',
    flexShrink: 0,
    // A hairline keeps white stripes visible on a white card.
    boxShadow: '0 0 0 1px rgba(17,24,39,0.14), 0 1px 3px rgba(17,24,39,0.10)',
  };
  if (!Flag) {
    const initials = unit.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    return (
      <Box aria-hidden sx={{ ...frame, bgcolor: color, color: '#1F1F1F', display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: size * 0.3 }}>
        {initials}
      </Box>
    );
  }
  return (
    <Box aria-hidden sx={{ ...frame, '& svg': { display: 'block', width: '100%', height: '100%' } }}>
      <Flag />
    </Box>
  );
}
