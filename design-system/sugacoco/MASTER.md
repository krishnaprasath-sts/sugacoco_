# Sugacoco Design System (Master)

Colours come from the **Sugacoco logo**: its orange and its charcoal background (client request, 2026-12-10).
The MD/Admin dashboard layout follows the mockup the client sent the same day (unit cards, soft stat tiles,
charts, recent orders, shipment tracker). Only the look is copied: every number on screen is real order data,
and the menu lists only screens that exist.
This replaces the plum "Chola CRM" style of 2026-10-28. Page-specific rules go in `pages/<page>.md`.
Tokens live in `client/src/theme.ts` (BRAND, SIDEBAR_GRADIENT, ACTIVE_PILL, STAT_COLORS).

## Product
Internal B2B order workflow (PI → payment → QC → packaging → documentation → closure) for 6 roles.
Daily desktop tool; MD/Admin also uses it on mobile.

## Size (compact, client request 2026-10-28)
- Base font 13px (MUI typography.fontSize 13); page title ~22px; nav items 40px tall, 13.5px text.
- Sidebar 236px, top bar 64px, page padding 24px desktop.
- Buttons 36px tall, inputs ~40px, table cells 10px/14px padding, stat cards ~116px tall with 28px numbers.
- Do not add hard-coded heights above 40px on desktop.

## Layout
- **Sidebar** (236px): charcoal #2B2B2B → #1F1F1F, white text. It starts in the logo's own background colour,
  so the logo sits in it without a box. Uppercase letter-spaced section labels.
  Active item = solid logo-orange pill (#F58220) with **dark** text (white on this orange is only 2.6:1).
  Hamburger hides the sidebar on desktop (remembered per browser) and opens a drawer on mobile.
- **Top bar** (64px, white, thin bottom border): hamburger, centred date-time pill, theme switch, bell,
  name + role and a charcoal avatar (orange in dark mode).
- **Background** #F5F6F8. Page padding 24px desktop, 16px mobile.
- **Page header**: bold title, grey line under it; primary action or filter on the right.
- **MD/Admin dashboard** (`pages/admin/AdminDashboard.tsx`): manufacturing-unit cards with flags (click = filter),
  five stat tiles, "Order progress" stacked columns (stage × unit), "Orders by unit" donut, recent orders,
  right column with notifications, shipment tracker and the brand panel, quick actions, then teams and money.

## Colour
| Token | Value | Use |
|---|---|---|
| brand orange | #F58220 | Active menu item, accents; primary in dark mode (dark text on it) |
| primary (deep orange) | #C2540A | Buttons, links, focus on white (white text 4.6:1; 4.6:1 as text on white) |
| primary.dark | #9A4208 | Hover, order-number links |
| ink (charcoal) | #2B2B2B / #1F1F1F | Sidebar, avatar, brand panel |
| background | #F5F6F8 | App background |
| paper | #FFFFFF | Cards |
| text | #111827 / #4B5563 | Body / secondary |
| error / warning / info / success | #DC2626 / #B45309 / #2563EB / #15803D | Status |
Dark mode: neutral charcoal surfaces (#141414 page, #1E1E1E cards), orange #F58220 as primary.
Stat tiles (`StatCard`): a soft tint of one colour (orange, green, olive, pink, slate, teal, blue) with a round icon;
numbers and labels stay in the text colours.
Chart series (`SERIES` in `components/Charts.tsx`): fixed order, one colour per manufacturing unit by its place in
the Dropdown Lists; "Not set" is grey. Never colour by rank.
Status chips always show a text label, never colour alone.

## Shape & surfaces
- Cards: 18px radius, white, soft neutral shadow, faint 1px border.
- Buttons: pill (999px). Primary is solid deep orange with an orange shadow; outlined is white with light border.
- Inputs: 12px radius, white, light border, orange focus ring. **Label above the input** (not floating).
- Tables: light grey header row (#F3F4F6) with dark grey bold text, rounded top corners, light row dividers.
  Row actions are tinted square icon buttons (edit = blue tint, destructive = red tint).
- Dialogs: 18px radius, large soft shadow.
- In `sx`, write radius as a px string ('18px'): numeric values are multiplied by the theme radius.
  The same goes for `width: 1` / `height: 1` (they mean 100%): write '1px'.

## Typography
- DM Sans (self-hosted via @fontsource-variable/dm-sans). Titles 700, body 400/500.
- Body 14–16px, never below 12px. Tabular numbers for money.

## Interaction
- Touch targets ≥ 44px. Async buttons show a loading state and are disabled while saving.
- Visible focus rings (sidebar items use a white outline).
- Errors under the field; required fields show a red asterisk.
- Transitions 150–250ms; prefers-reduced-motion respected.
