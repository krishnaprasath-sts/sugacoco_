import { Box } from '@mui/material';

/** Simple round flags for the countries Sugacoco manufactures in. Anything else gets its initials. */
const FLAGS: Record<string, React.ReactNode> = {
  india: (
    <>
      <rect width="40" height="13.4" fill="#FF9933" />
      <rect y="13.4" width="40" height="13.2" fill="#FFFFFF" />
      <rect y="26.6" width="40" height="13.4" fill="#138808" />
      <circle cx="20" cy="20" r="4.2" fill="none" stroke="#000080" strokeWidth="1.2" />
      <circle cx="20" cy="20" r="0.9" fill="#000080" />
    </>
  ),
  'sri lanka': (
    <>
      <rect width="40" height="40" fill="#FFBE29" />
      <rect x="5" y="6" width="5.5" height="28" fill="#00534E" />
      <rect x="10.5" y="6" width="5.5" height="28" fill="#FF7900" />
      <rect x="18" y="6" width="18" height="28" fill="#8D153A" />
    </>
  ),
  thailand: (
    <>
      <rect width="40" height="40" fill="#A51931" />
      <rect y="6.7" width="40" height="26.6" fill="#F4F5F8" />
      <rect y="13.3" width="40" height="13.4" fill="#2D2A4A" />
    </>
  ),
  indonesia: (
    <>
      <rect width="40" height="20" fill="#CE1126" />
      <rect y="20" width="40" height="20" fill="#FFFFFF" />
    </>
  ),
};

export default function UnitFlag({ unit, size = 40, color = '#9CA3AF' }: { unit: string; size?: number; color?: string }) {
  const flag = FLAGS[unit.trim().toLowerCase()];
  if (!flag) {
    const initials = unit.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    return (
      <Box aria-hidden sx={{ width: size, height: size, borderRadius: '50%', bgcolor: color, color: '#1F1F1F', display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: size * 0.36, flexShrink: 0 }}>
        {initials}
      </Box>
    );
  }
  return (
    <Box aria-hidden sx={{ width: size, height: size, borderRadius: '50%', overflow: 'hidden', flexShrink: 0, boxShadow: '0 0 0 1px rgba(17,24,39,0.12)' }}>
      <svg width={size} height={size} viewBox="0 0 40 40">{flag}</svg>
    </Box>
  );
}
