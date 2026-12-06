# UI redesign brief (Dec 6, 2026)

Source of truth: `docs/ui-mockup.png` (open it with the Read tool and study the screen you own closely). John asked to "redo the UI exactly like this".

Already done by the lead (don't redo): design tokens (dark default, near-black slate + cyan `--brand`), `.bg-cta` gradient + `shadow-glow` for primary buttons (Button variants primary/accent use them), `.hero-backdrop` (atmospheric gradient + faint blueprint grid — used INSTEAD of photography), new LogoMark/Logo (`<Logo size="md|lg|xl" />`), bottom tab bar (Home, Projects, round cyan +, Reports, More).

Visual language from the mockup:
- Screens: dark (#090d10) background, cards `bg-surface` with `border-border`, radius ~14–16px, generous spacing, white bold titles, muted secondary text.
- Top bar per screen: back chevron (or X for modal-like screens) at left, centered semibold title, optional action icons at right (pencil, trash, bell).
- Primary CTA: full-width cyan pill/rounded button, dark text, with icon (e.g. camera, plus, export).
- List rows: icon at left (outline, muted), label, right-aligned meta in muted small text, chevron.
- Form fields: label above, dark input with 1px border, rounded 10–12px; select-like rows show value + chevron.
- Trade chips: small uppercase cyan-outlined pill (e.g. DRYWALL) above titles.
- Toggles: cyan switch.
- Imagery: the mockup's photos are placeholders. Use the user's real photos (project cover photo / scope item photos / thumbnails via signed URLs) where they exist; otherwise use `.hero-backdrop` or neutral icon tiles. Never ship stock or AI-generated images.

Constraints: keep all existing functionality reachable (pricing, punch list, change orders, documents, activity, settings); keep server logic, tenancy and tests intact; mobile-first, but desktop (lg) must still look good (sidebar layout remains). Follow docs/LANE_RULES.md verification rules (no next dev/build, no git, no npm install).
