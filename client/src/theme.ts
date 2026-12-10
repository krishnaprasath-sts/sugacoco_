import { createTheme, type Theme } from '@mui/material/styles';

// Colours come from the Sugacoco logo (client request, 2026-12-10): its orange and its charcoal background.
// Layout follows the dashboard mockup the client sent that day. Rules: design-system/sugacoco/MASTER.md.

export const BRAND = {
  orange: '#F58220', // the logo orange: active menu item, accents, primary colour in dark mode
  orangeDeep: '#C2540A', // primary on white: buttons, links, focus (white text on it passes 4.5:1, and it passes as text on white)
  orangeDark: '#9A4208',
  orangeLight: '#FFA04D',
  ink: '#2B2B2B', // the logo's own background: sidebar, avatar
  inkDeep: '#1F1F1F',
  // Dark mode surfaces: neutral charcoal
  darkBg: '#141414',
  darkPaper: '#1E1E1E',
  darkDivider: '#2E2E2E',
  darkBorder: '#303030',
};
/** Starts in the logo's background colour, so the logo sits in the sidebar without a visible box. */
export const SIDEBAR_GRADIENT = `linear-gradient(180deg, ${BRAND.ink} 0%, ${BRAND.inkDeep} 100%)`;
/** Current menu item. Dark text on it (6.3:1); white on this orange would be 2.6:1. */
export const ACTIVE_PILL = BRAND.orange;
export const ACTIVE_PILL_TEXT = BRAND.inkDeep;

/** Dashboard stat tiles: a soft tint of one colour with a round icon. `ink` is used on white, `glow` on dark surfaces. */
export const STAT_COLORS = {
  orange: { ink: '#C2540A', glow: '#F58220' },
  green: { ink: '#15803D', glow: '#4ADE80' },
  olive: { ink: '#A16207', glow: '#FACC15' },
  pink: { ink: '#BE185D', glow: '#F472B6' },
  slate: { ink: '#475569', glow: '#CBD5E1' },
  teal: { ink: '#0F766E', glow: '#2DD4BF' },
  blue: { ink: '#1D4ED8', glow: '#60A5FA' },
} as const;

/** Order-number links: deep orange on light backgrounds, light orange on dark ones. */
export const ORDER_LINK_COLOR = (t: Theme) => (t.palette.mode === 'dark' ? t.palette.primary.light : t.palette.primary.dark);
export type StatColor = keyof typeof STAT_COLORS;

/** Phone widths (below MUI's `sm` breakpoint). */
const PHONE = '@media (max-width:599.95px)';
const RADIUS = { sm: 8, md: 12, lg: 18 };

export type ThemeMode = 'light' | 'dark';

export function getTheme(mode: ThemeMode = 'light'): Theme {
  const isDark = mode === 'dark';
  // Lightweight shadows: fast GPU rendering without heavy blur lag
  const cardShadow = isDark
    ? '0 2px 8px rgba(0, 0, 0, 0.28)'
    : '0 6px 20px rgba(17, 24, 39, 0.06)';
  const dialogShadow = isDark
    ? '0 16px 36px rgba(0, 0, 0, 0.55)'
    : '0 24px 60px rgba(17, 24, 39, 0.18)';
  const popoverShadow = isDark
    ? '0 10px 24px rgba(0, 0, 0, 0.50)'
    : '0 12px 32px rgba(17, 24, 39, 0.14)';

  return createTheme({
    palette: {
      mode,
      primary: isDark
        ? { main: BRAND.orange, dark: '#DD6B10', light: BRAND.orangeLight, contrastText: BRAND.inkDeep }
        : { main: BRAND.orangeDeep, dark: BRAND.orangeDark, light: BRAND.orange, contrastText: '#FFFFFF' },
      secondary: isDark
        ? { main: '#E5E7EB', contrastText: BRAND.inkDeep }
        : { main: BRAND.ink, contrastText: '#FFFFFF' },
      error: { main: isDark ? '#F87171' : '#DC2626' },
      warning: { main: isDark ? '#FBBF24' : '#B45309' },
      info: { main: isDark ? '#60A5FA' : '#2563EB' },
      success: { main: isDark ? '#34D399' : '#15803D' },
      background: {
        default: isDark ? BRAND.darkBg : '#F5F6F8',
        paper: isDark ? BRAND.darkPaper : '#FFFFFF',
      },
      text: {
        primary: isDark ? '#F4F4F5' : '#111827',
        secondary: isDark ? '#A1A1AA' : '#4B5563',
      },
      divider: isDark ? BRAND.darkDivider : '#E9EAEE',
      action: {
        hover: isDark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(194, 84, 10, 0.04)',
        selected: isDark ? 'rgba(245, 130, 32, 0.16)' : 'rgba(194, 84, 10, 0.08)',
      },
    },
    shape: { borderRadius: RADIUS.md },
    typography: {
      fontSize: 13,
      fontFamily: '"DM Sans Variable", "DM Sans", "Segoe UI", system-ui, sans-serif',
      h4: { fontWeight: 700, letterSpacing: '-0.02em' },
      h5: { fontWeight: 700, letterSpacing: '-0.02em', fontSize: '1.35rem', [PHONE]: { fontSize: '1.2rem' } },
      h6: { fontWeight: 700, fontSize: '1.05rem' },
      subtitle1: { fontWeight: 700, fontSize: '0.95rem' },
      button: { textTransform: 'none', fontWeight: 600, fontSize: '0.85rem' },
    },
    components: {
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: {
            borderRadius: 999,
            paddingInline: 16,
            minHeight: 36,
            transition: 'background-color 150ms ease, box-shadow 150ms ease, border-color 150ms ease, color 150ms ease, transform 150ms ease',
            '&:active': { transform: 'scale(0.98)' },
            '@media (pointer: coarse)': { minHeight: 44 },
            variants: [
              {
                props: { variant: 'contained', color: 'primary' },
                style: {
                  boxShadow: isDark
                    ? '0 4px 14px rgba(245, 130, 32, 0.30)'
                    : '0 8px 20px rgba(194, 84, 10, 0.28)',
                  '&:hover': {
                    boxShadow: isDark
                      ? '0 6px 18px rgba(245, 130, 32, 0.40)'
                      : '0 10px 26px rgba(194, 84, 10, 0.38)',
                    transform: 'translateY(-1px)',
                  },
                  '&:active': {
                    transform: 'scale(0.98)',
                    boxShadow: isDark
                      ? '0 2px 8px rgba(245, 130, 32, 0.25)'
                      : '0 4px 12px rgba(194, 84, 10, 0.25)',
                  },
                },
              },
              {
                props: { variant: 'outlined', color: 'primary' },
                style: {
                  borderColor: isDark ? '#404040' : '#D9DBE1',
                  color: isDark ? '#F4F4F5' : '#111827',
                  '&:hover': {
                    borderColor: isDark ? BRAND.orange : BRAND.orangeDeep,
                    backgroundColor: isDark ? 'rgba(245, 130, 32, 0.12)' : 'rgba(194, 84, 10, 0.04)',
                    transform: 'translateY(-1px)',
                  },
                  '&:active': { transform: 'scale(0.98)' },
                },
              },
            ],
          },
        },
      },
      MuiIconButton: {
        styleOverrides: {
          root: {
            borderRadius: RADIUS.sm,
            transition: 'background-color 150ms ease, color 150ms ease, transform 150ms ease',
            '&:hover': { transform: 'scale(1.06)' },
            '&:active': { transform: 'scale(0.94)' },
            '@media (pointer: coarse)': { minWidth: 44, minHeight: 44 },
          },
        },
      },
      MuiPaper: { defaultProps: { elevation: 0 }, styleOverrides: { rounded: { borderRadius: RADIUS.lg } } },
      MuiCard: {
        defaultProps: { variant: 'elevation' },
        styleOverrides: {
          root: {
            borderRadius: RADIUS.lg,
            backgroundColor: isDark ? BRAND.darkPaper : '#FFFFFF',
            boxShadow: cardShadow,
            border: isDark ? `1px solid ${BRAND.darkBorder}` : '1px solid #EEEFF2',
            transition: 'box-shadow 180ms ease, transform 180ms ease, border-color 150ms ease',
            // Phones: ResponsiveTable draws every row as its own card, so the card around the list steps back.
            '&:has(> [data-row-cards])': {
              backgroundColor: 'transparent',
              boxShadow: 'none',
              border: 0,
              borderRadius: 0,
              overflow: 'visible',
              '& > .MuiCardContent-root': { paddingLeft: 0, paddingRight: 0, paddingTop: 0 },
            },
          },
        },
      },
      MuiCardContent: { styleOverrides: { root: { padding: 18, '&:last-child': { paddingBottom: 18 } } } },
      MuiCardActionArea: { styleOverrides: { root: { borderRadius: RADIUS.lg } } },
      MuiDialog: {
        styleOverrides: {
          paper: {
            borderRadius: RADIUS.lg,
            backgroundColor: isDark ? '#232323' : '#FFFFFF',
            boxShadow: dialogShadow,
            border: isDark ? `1px solid ${BRAND.darkBorder}` : 'none',
            [PHONE]: { margin: 12, width: 'calc(100% - 24px)', maxWidth: 'calc(100% - 24px) !important', maxHeight: 'calc(100% - 24px)' },
          },
        },
      },
      MuiDialogTitle: { styleOverrides: { root: { fontSize: '1.05rem', fontWeight: 700, [PHONE]: { paddingLeft: 16, paddingRight: 16 } } } },
      MuiDialogContent: { styleOverrides: { root: { [PHONE]: { paddingLeft: 16, paddingRight: 16 } } } },
      MuiDialogActions: {
        styleOverrides: {
          root: {
            [PHONE]: {
              paddingLeft: '16px !important',
              paddingRight: '16px !important',
              flexWrap: 'wrap-reverse',
              gap: 8,
              '& > *': { flex: '1 1 auto' },
              '& > :not(style) ~ :not(style)': { marginLeft: 0 },
            },
          },
        },
      },
      MuiMenu: {
        styleOverrides: {
          paper: {
            borderRadius: RADIUS.md,
            marginTop: 4,
            maxHeight: 320,
            backgroundColor: isDark ? '#232323' : '#FFFFFF',
            border: isDark ? `1px solid ${BRAND.darkBorder}` : '1px solid #E9EAEE',
            boxShadow: popoverShadow,
          },
        },
      },

      MuiTextField: { defaultProps: { fullWidth: true, slotProps: { inputLabel: { shrink: true } } } },
      MuiInputLabel: {
        styleOverrides: {
          root: {
            '&.MuiInputLabel-formControl': {
              position: 'static',
              transform: 'none',
              marginBottom: 4,
              fontSize: '0.8rem',
              fontWeight: 600,
              color: isDark ? '#E5E5E5' : '#111827',
              whiteSpace: 'normal',
              overflow: 'visible',
            },
            '&.Mui-focused': { color: isDark ? BRAND.orangeLight : BRAND.orangeDeep },
            '&.Mui-error': { color: isDark ? '#F87171' : '#DC2626' },
          },
          asterisk: { color: isDark ? '#F87171' : '#DC2626' },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: RADIUS.md,
            backgroundColor: isDark ? '#171717' : '#FFFFFF',
            transition: 'border-color 150ms ease, box-shadow 150ms ease',
            '& .MuiOutlinedInput-notchedOutline': {
              borderColor: isDark ? '#3A3A3A' : '#DFE1E6',
              top: 0,
              transition: 'border-color 150ms ease',
            },
            '& .MuiOutlinedInput-notchedOutline legend': { display: 'none' },
            '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: isDark ? '#5C5C5C' : '#BFC3CC' },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: isDark ? BRAND.orange : BRAND.orangeDeep,
              borderWidth: 1.5,
            },
            '&.Mui-focused': {
              boxShadow: isDark
                ? '0 0 0 3px rgba(245, 130, 32, 0.20)'
                : '0 0 0 3px rgba(194, 84, 10, 0.10)',
            },
            'label + &': { marginTop: 0 },
          },
          input: { paddingTop: 9.5, paddingBottom: 9.5, fontSize: '0.875rem' },
        },
      },
      MuiFormHelperText: { styleOverrides: { root: { marginLeft: 4 } } },
      MuiAutocomplete: {
        styleOverrides: {
          inputRoot: { paddingTop: 2, paddingBottom: 2 },
          paper: {
            marginTop: 4,
            borderRadius: RADIUS.md,
            backgroundColor: isDark ? '#232323' : '#FFFFFF',
            border: isDark ? `1px solid ${BRAND.darkBorder}` : '1px solid #E9EAEE',
            boxShadow: popoverShadow,
          },
          listbox: { maxHeight: 300, paddingTop: 4, paddingBottom: 4 },
          option: { fontSize: '0.875rem', minHeight: '36px !important' },
          noOptions: { fontSize: '0.84rem' },
          loading: { fontSize: '0.84rem' },
        },
      },
      MuiSelect: {
        defaultProps: {
          displayEmpty: true,
          MenuProps: { anchorOrigin: { vertical: 'bottom', horizontal: 'left' }, transformOrigin: { vertical: 'top', horizontal: 'left' } },
        },
        styleOverrides: { select: { paddingTop: 9.5, paddingBottom: 9.5, fontSize: '0.875rem' } },
      },
      MuiMenuItem: {
        styleOverrides: {
          root: {
            fontSize: '0.875rem',
            minHeight: 36,
            transition: 'background-color 120ms ease',
            '&:hover': {
              backgroundColor: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(194, 84, 10, 0.04)',
            },
            '&.Mui-selected': {
              backgroundColor: isDark ? 'rgba(245, 130, 32, 0.18)' : 'rgba(194, 84, 10, 0.08)',
              '&:hover': {
                backgroundColor: isDark ? 'rgba(245, 130, 32, 0.24)' : 'rgba(194, 84, 10, 0.12)',
              },
            },
          },
        },
      },

      MuiTableHead: {
        styleOverrides: {
          root: {
            '& .MuiTableCell-head': {
              // Light header row, as in the client's mockup.
              backgroundColor: isDark ? '#262626' : '#F3F4F6',
              color: isDark ? '#E5E7EB' : '#374151',
              fontWeight: 600,
              fontSize: '0.8rem',
              borderBottom: 'none',
              paddingTop: 10,
              paddingBottom: 10,
              whiteSpace: 'nowrap',
            },
            '& .MuiTableCell-head:first-of-type': { borderTopLeftRadius: RADIUS.md },
            '& .MuiTableCell-head:last-of-type': { borderTopRightRadius: RADIUS.md },
          },
        },
      },
      MuiTableRow: {
        styleOverrides: {
          root: {
            transition: 'background-color 120ms ease',
            '&.MuiTableRow-hover:hover': {
              backgroundColor: isDark ? '#262626' : '#FAFAFB',
            },
          },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: {
            borderColor: isDark ? '#2C2C2C' : '#EEEFF2',
            fontSize: '0.84rem',
            padding: '10px 14px',
          },
          sizeSmall: { padding: '7px 12px' },
        },
      },

      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: 999,
            fontWeight: 500,
            transition: 'background-color 150ms ease, color 150ms ease, box-shadow 150ms ease, transform 150ms ease',
            '&.MuiChip-clickable:hover': { transform: 'translateY(-1px)' },
            '&.MuiChip-clickable:active': { transform: 'scale(0.96)' },
          },
          sizeSmall: { height: 22, fontSize: '0.72rem' },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          root: {
            borderRadius: 999,
            textTransform: 'none',
            fontWeight: 600,
            transition: 'background-color 150ms ease, color 150ms ease',
          },
        },
      },
      MuiToggleButtonGroup: {
        styleOverrides: {
          root: {
            borderRadius: 999,
            backgroundColor: isDark ? BRAND.darkPaper : '#FFFFFF',
          },
        },
      },
      MuiSkeleton: { styleOverrides: { rounded: { borderRadius: RADIUS.lg } } },
      MuiTab: {
        styleOverrides: {
          root: {
            textTransform: 'none',
            fontWeight: 600,
            minHeight: 42,
            fontSize: '0.85rem',
            transition: 'color 150ms ease, opacity 150ms ease',
          },
        },
      },
      MuiTabs: { styleOverrides: { root: { minHeight: 42 } } },
      MuiAlert: { styleOverrides: { root: { borderRadius: RADIUS.md, fontSize: '0.84rem', paddingTop: 2, paddingBottom: 2 } } },
      MuiAppBar: { defaultProps: { elevation: 0, color: 'inherit' } },
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            fontVariantNumeric: 'tabular-nums',
          },
          '@media (prefers-reduced-motion: reduce)': {
            '*, *::before, *::after': { transitionDuration: '0.01ms !important', animationDuration: '0.01ms !important' },
          },
        },
      },
    },
  });
}

// One theme object per mode, so createTheme is never called on re-render.
// The dark theme is built the first time it is needed, not at start-up for everyone.
export const LIGHT_THEME = getTheme('light');
let darkTheme: Theme | null = null;
export function themeFor(mode: ThemeMode): Theme {
  if (mode === 'light') return LIGHT_THEME;
  darkTheme ??= getTheme('dark');
  return darkTheme;
}
export const theme = LIGHT_THEME;
