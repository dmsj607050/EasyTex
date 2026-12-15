/** Shared Tailwind class recipes for the Smart Table workspace. */

/** Standard 32px text input used for caption, label and grid cells (typography via smart-table.css). */
export const FIELD_CLASS =
  'st-field h-8 w-full rounded-md border border-line-strong bg-surface px-2.5 transition-colors hover:border-muted/60 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25';

/** Compact 28px input used inside column headers. */
export const COMPACT_INPUT_CLASS =
  'st-input-compact h-7 w-full min-w-0 rounded border border-line-strong bg-surface px-1.5 transition-colors hover:border-muted/60 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25';

/** Compact native select (chevron rendered separately with an icon). */
export const COMPACT_SELECT_CLASS =
  'st-select h-7 w-full appearance-none rounded border border-line-strong bg-surface pl-1.5 pr-5 transition-colors hover:border-muted/60 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25 disabled:cursor-not-allowed disabled:border-line disabled:bg-surface-2';

/** Card surface used by the toolbar, grid, preview and code panels. */
export const PANEL_CLASS = 'rounded-lg border border-line bg-surface shadow-sm';

/** Focus ring for the read-only code block (inset so it is not clipped by scroll). */
export const CODE_FOCUS_CLASS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60';
