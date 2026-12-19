const raw = String.raw

// Compact above-the-fold critical CSS inlined in <head> (~6 KB raw / ~1.8 KB Brotli)
// Zero render-blocking stylesheet round-trips on cold load.
export const CRITICAL_STYLES = raw`
:root {
  color-scheme: light dark;
  --accent1: light-dark(#1a5552, #52b8b0);
  --accent2: light-dark(#d4e8e0, #142420);
  --bg: light-dark(#e8e6e0, #0a0b0d);
  --fg: light-dark(#141312, #eceae4);
  --muted: light-dark(#6b6660, #9c9890);
  --border: light-dark(#c8c4bc, #2a2c30);
  --surface: light-dark(#f3f1ec, #12141a);
  --surface-muted: light-dark(#dfdcd4, #1a1c22);
  --text-secondary: light-dark(#3d3a36, #c8c4bc);
  --btn-on-accent: light-dark(#fffaf7, #0a0b0d);
  --error: light-dark(#c62828, #ff8a80);
  --grid-line: light-dark(rgba(20, 19, 18, 0.055), rgba(236, 234, 228, 0.045));
  --header-h: 4.25rem;
  --footer-h: 3rem;
  --sidebar-w: 15.75rem;
  --radius-sm: 4px;
  --radius-md: 6px;
  --shadow-sm: 2px 2px 0 color-mix(in srgb, var(--fg) 7%, transparent);
  --shadow-md: 4px 6px 0 color-mix(in srgb, var(--fg) 9%, transparent);
  --font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --font-serif: ui-serif, "New York", "Iowan Old Style", Georgia, serif;
  --font-mono: ui-monospace, "IBM Plex Mono", "SFMono-Regular", Menlo, monospace;
}
:root:has(meta[name="color-scheme"][content="dark"]) { color-scheme: dark; }
:root:has(meta[name="color-scheme"][content="light"]) { color-scheme: light; }

*, *::before, *::after { box-sizing: border-box; }
html { background: var(--bg); color: var(--fg); font-family: var(--font-sans); line-height: 1.5; scrollbar-gutter: stable; }
body { margin: 0; min-height: 100dvh; display: flex; flex-direction: column; background: var(--bg); color: var(--fg); overflow-x: clip; }
a { color: inherit; }
img { display: block; max-width: 100%; }
h1, h2, h3, h4, p, ul, ol { margin: 0; }
button, input, select { font: inherit; color: inherit; }
:where(a, button, input, select, summary, [tabindex]):focus-visible { outline: 3px solid var(--accent1); outline-offset: 2px; }
html.persist-scroll-pending [data-persist-scroll] { visibility: hidden; }

.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.skip-link:focus { position: fixed; top: .5rem; left: .5rem; z-index: 1000; width: auto; height: auto; clip: auto; padding: .5rem 1rem; background: var(--accent1); color: var(--btn-on-accent); border-radius: var(--radius-sm); text-decoration: none; }

.site-header {
  position: sticky; top: 0; z-index: 40; min-height: var(--header-h);
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--border);
}
.header-bar {
  min-height: var(--header-h); padding: .55rem 1.25rem;
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 1rem;
}
.header-start { display: flex; align-items: center; gap: .6rem; flex-shrink: 0; }
.logo { display: inline-flex; align-items: center; gap: .45rem; text-decoration: none; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; font-size: 1.05rem; white-space: nowrap; }
.logo-mark { color: var(--accent1); font-size: 1.2rem; line-height: 1; }
.mobile-only { display: none !important; }

.header-search { width: 100%; max-width: 34rem; justify-self: center; position: relative; }
.search-wrap {
  display: flex; align-items: center; gap: .5rem; height: 2.55rem; padding: 0 .7rem;
  background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm);
  border-left: 3px solid var(--accent1);
}
.search-wrap:focus-within { outline: 2px solid var(--accent1); outline-offset: 1px; }
.search-icon { color: var(--muted); flex-shrink: 0; }
.search-input { flex: 1; min-width: 0; border: 0; background: transparent; outline: none; font-size: .925rem; }
.search-input::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
.search-clear { border: 0; background: transparent; cursor: pointer; color: var(--muted); padding: .2rem .35rem; border-radius: var(--radius-sm); font-size: .85rem; }
.search-clear:hover { color: var(--fg); background: var(--surface-muted); }
.search-results {
  position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 60;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md);
  box-shadow: var(--shadow-md); max-height: 24rem; overflow-y: auto;
}
.search-results:empty { display: none; }
.search-option { display: flex; align-items: center; gap: .7rem; padding: .55rem .8rem; text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent); }
.search-option:last-child { border-bottom: 0; }
.search-option:hover, .search-option.active { background: var(--accent2); }
.search-option img { width: 40px; height: 40px; border-radius: var(--radius-sm); flex-shrink: 0; object-fit: cover; }
.search-option-body { flex: 1; min-width: 0; }
.search-option-title { font-size: .875rem; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.search-option-sub { font-size: .75rem; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.search-option-price { font-family: var(--font-mono); font-size: .8rem; font-weight: 600; color: var(--accent1); }
.search-empty { padding: .85rem 1rem; font-size: .85rem; color: var(--muted); }

.header-actions { display: flex; align-items: center; gap: .3rem; flex-shrink: 0; }
.header-action {
  display: inline-flex; align-items: center; gap: .38rem; padding: .42rem .6rem;
  border-radius: var(--radius-sm); text-decoration: none; font-size: .875rem; font-weight: 500;
  border: 0; background: transparent; cursor: pointer; white-space: nowrap;
}
.header-action:hover { background: var(--surface-muted); }
.cart-badge {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 1.3rem; height: 1.3rem; padding: 0 .32rem; border-radius: 999px;
  background: var(--accent1); color: var(--btn-on-accent);
  font-family: var(--font-mono); font-size: .7rem; font-weight: 700; font-variant-numeric: tabular-nums;
}
.cart-badge[hidden] { display: none; }
@keyframes cart-badge-pulse { 0% { transform: scale(1); } 45% { transform: scale(1.24); } 100% { transform: scale(1); } }
.cart-badge--pulse { animation: cart-badge-pulse 260ms ease-out; }
.header-divider { width: 1px; height: 1.4rem; background: var(--border); margin: 0 .2rem; }
.auth-trigger { anchor-name: --auth-trigger; }
.auth-avatar {
  display: inline-flex; align-items: center; justify-content: center;
  width: 1.85rem; height: 1.85rem; border-radius: 999px;
  background: var(--accent1); color: var(--btn-on-accent);
  font-size: .75rem; font-weight: 700; letter-spacing: .04em; text-transform: uppercase;
}
.auth-panel {
  inset: auto; margin: 0; padding: 1.1rem; width: 19.5rem; max-width: calc(100vw - 1.5rem);
  background: var(--surface); color: var(--fg); border: 1px solid var(--border);
  border-radius: var(--radius-md); box-shadow: var(--shadow-md);
  position: fixed; top: calc(var(--header-h) + .4rem); right: 1rem;
}
@supports (position-anchor: --auth-trigger) {
  .auth-panel { position-anchor: --auth-trigger; top: anchor(bottom); right: anchor(right); left: auto; margin-top: .4rem; }
}

.btn-primary {
  display: inline-flex; align-items: center; justify-content: center; gap: .45rem;
  padding: .62rem 1.2rem; border: 1px solid var(--accent1); border-radius: var(--radius-sm);
  background: var(--accent1); color: var(--btn-on-accent); font-weight: 700;
  font-size: .85rem; letter-spacing: .04em; text-transform: uppercase; cursor: pointer; text-decoration: none;
}
.btn-primary:hover { filter: brightness(1.08); }
.btn-primary:disabled { opacity: .65; cursor: progress; }
.btn-outline {
  display: inline-flex; align-items: center; justify-content: center; gap: .4rem;
  padding: .52rem .95rem; border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--surface); color: var(--fg); font-weight: 600; font-size: .85rem; cursor: pointer; text-decoration: none;
}
.btn-outline:hover { border-color: var(--accent1); background: var(--accent2); }
.btn-icon {
  display: inline-flex; align-items: center; justify-content: center;
  width: 2.35rem; height: 2.35rem; border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--surface); color: var(--fg); cursor: pointer;
}
.btn-icon:hover { border-color: var(--accent1); background: var(--accent2); }
.btn-icon--active { border-color: var(--accent1); color: var(--accent1); background: var(--accent2); }

.app-shell {
  flex: 1; display: grid; grid-template-columns: var(--sidebar-w) minmax(0, 1fr);
  min-height: calc(100dvh - var(--header-h) - var(--footer-h));
}
.app-shell--no-sidebar { grid-template-columns: minmax(0, 1fr); }
.app-shell--no-sidebar > .sidebar { display: none; }
.sidebar-scrim { display: none; }
.sidebar {
  position: sticky; top: var(--header-h);
  height: calc(100dvh - var(--header-h) - var(--footer-h));
  overflow-y: auto; scrollbar-gutter: stable;
  background: var(--surface); border-right: 1px solid var(--border); padding: 1rem .75rem 1.5rem;
}
.sidebar h2 { font-family: var(--font-mono); font-size: .7rem; letter-spacing: .12em; text-transform: uppercase; color: var(--muted); padding: 0 .6rem .6rem; margin-bottom: .5rem; border-bottom: 1px solid var(--border); }
.sidebar ul { list-style: none; padding: 0; display: flex; flex-direction: column; gap: .12rem; }
.sidebar a { display: block; padding: .46rem .6rem; border-radius: var(--radius-sm); text-decoration: none; font-size: .875rem; color: var(--text-secondary); }
.sidebar a:hover { background: var(--surface-muted); color: var(--fg); }
.sidebar a[aria-current="page"], .sidebar a[aria-current="location"] {
  background: var(--accent2); color: var(--fg); font-weight: 600;
  border-left: 3px solid var(--accent1); padding-left: calc(.6rem - 3px);
}

.main-content {
  min-width: 0; padding: 1.25rem 1.65rem 4.5rem;
  background-color: var(--bg);
  background-image:
    linear-gradient(to right, var(--grid-line) 1px, transparent 1px),
    linear-gradient(to bottom, var(--grid-line) 1px, transparent 1px);
  background-size: 36px 36px;
}

.breadcrumb { margin-bottom: 1rem; font-size: .82rem; color: var(--muted); }
.breadcrumb ol { list-style: none; padding: 0; display: flex; flex-wrap: wrap; align-items: center; gap: .35rem; }
.breadcrumb li { display: inline-flex; align-items: center; gap: .35rem; }
.breadcrumb li + li::before { content: "›"; color: var(--muted); }
.breadcrumb a { display: inline-flex; align-items: center; gap: .3rem; text-decoration: underline; text-underline-offset: 2px; }
.breadcrumb a[aria-current="page"] { text-decoration: none; color: var(--fg); font-weight: 600; }

.hero-card {
  display: grid; grid-template-columns: minmax(0, 1fr) 16.5rem; gap: 2rem; align-items: center;
  padding: 1.85rem 2.15rem; margin-bottom: 2rem;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-sm); box-shadow: var(--shadow-sm);
}
.hero-eyebrow { font-family: var(--font-mono); font-size: .72rem; letter-spacing: .14em; text-transform: uppercase; color: var(--muted); margin-bottom: .6rem; }
.catalog-banner { font-family: var(--font-serif); font-size: clamp(2rem, 3.6vw, 3.05rem); font-weight: 700; line-height: 1.08; letter-spacing: -.015em; margin-bottom: .8rem; }
.catalog-banner em { font-style: normal; color: var(--accent1); }
.hero-lede { font-size: .95rem; color: var(--text-secondary); max-width: 36rem; }
.hero-stats { border-left: 1px solid var(--border); padding-left: 1.5rem; display: flex; flex-direction: column; gap: .8rem; }
.hero-stat { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; padding-bottom: .6rem; border-bottom: 1px dotted var(--border); }
.hero-stat:last-child { border-bottom: 0; padding-bottom: 0; }
.hero-stat-label { font-family: var(--font-mono); font-size: .7rem; letter-spacing: .12em; text-transform: uppercase; color: var(--muted); }
.hero-stat-val { font-family: var(--font-serif); font-size: 1.45rem; font-weight: 700; color: var(--accent1); font-variant-numeric: tabular-nums; }

.collection-section { margin-bottom: 2.2rem; contain: layout style; }
.collection-section--deferred { content-visibility: auto; contain-intrinsic-size: auto 340px; }
.collection-header { display: flex; align-items: baseline; gap: .55rem; padding-bottom: .45rem; margin-bottom: .95rem; border-bottom: 2px solid var(--fg); }
.collection-num { font-family: var(--font-mono); font-size: .78rem; color: var(--muted); white-space: nowrap; flex-shrink: 0; }
.collection-heading { font-size: 1rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; text-decoration: none; }
.collection-heading:hover { color: var(--accent1); }

.category-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(13.25rem, 1fr)); gap: .7rem; }
.category-tile {
  display: flex; align-items: center; gap: .7rem; padding: .55rem .7rem;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md);
  text-decoration: none; box-shadow: var(--shadow-sm); contain: layout style;
}
.category-tile:hover { border-color: var(--accent1); background: var(--accent2); }
.category-tile img { width: 48px; height: 48px; border-radius: var(--radius-sm); flex-shrink: 0; object-fit: cover; }
.category-tile span { font-size: .86rem; font-weight: 550; line-height: 1.25; }

.count-heading { font-family: var(--font-serif); font-size: clamp(1.9rem, 3vw, 2.55rem); font-weight: 700; margin-bottom: 1.2rem; }
.subcollection-section { margin-bottom: 1.9rem; contain: layout style; }
.subcollection-section h2 { font-size: .92rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; padding-bottom: .4rem; margin-bottom: .8rem; border-bottom: 1px solid var(--border); }
.subcategory-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(16.5rem, 1fr)); gap: .7rem; }
.subcategory-card {
  display: flex; align-items: center; gap: .8rem; padding: .65rem .8rem;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md);
  text-decoration: none; box-shadow: var(--shadow-sm); contain: layout style;
}
.subcategory-card:hover { border-color: var(--accent1); background: var(--accent2); }
.subcategory-card img { width: 48px; height: 48px; border-radius: var(--radius-sm); flex-shrink: 0; object-fit: cover; }
.subcategory-name { font-weight: 600; font-size: .88rem; }
.subcategory-meta { font-size: .75rem; color: var(--muted); font-family: var(--font-mono); }

.product-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr)); gap: .8rem; }
.product-card {
  display: flex; align-items: flex-start; gap: .75rem; padding: .8rem;
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md);
  text-decoration: none; box-shadow: var(--shadow-sm); contain: layout style;
}
.product-card:hover { border-color: var(--accent1); }
.product-card img { width: 48px; height: 48px; border-radius: var(--radius-sm); flex-shrink: 0; object-fit: cover; }
.product-card-body { min-width: 0; }
.product-card-name { font-weight: 650; font-size: .9rem; line-height: 1.28; margin-bottom: .22rem; }
.product-card-desc { font-size: .8rem; color: var(--text-secondary); line-height: 1.38; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.product-card-price { margin-top: .3rem; font-family: var(--font-mono); font-size: .8rem; font-weight: 700; color: var(--accent1); }

.product-detail h1 { font-size: clamp(1.4rem, 2.4vw, 1.85rem); font-weight: 700; color: var(--accent1); margin-bottom: 1rem; }
.product-detail-main { display: flex; flex-wrap: wrap; gap: 1.5rem; align-items: flex-start; margin-bottom: 1.2rem; }
.product-hero { width: 256px; height: 256px; border-radius: var(--radius-md); border: 1px solid var(--border); box-shadow: var(--shadow-sm); flex-shrink: 0; object-fit: cover; }
.product-description { font-size: 1rem; color: var(--text-secondary); max-width: 34rem; line-height: 1.6; }
.product-price { font-size: 1.45rem; font-weight: 800; margin-bottom: 1rem; font-variant-numeric: tabular-nums; }
.product-actions { display: flex; flex-wrap: wrap; align-items: center; gap: .7rem; margin-bottom: 2.2rem; }
.form-msg { font-size: .85rem; color: var(--accent1); font-weight: 600; min-height: 1.25em; }
.related-products h2 { font-size: .95rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--accent1); margin-bottom: 1rem; }
.muted { color: var(--muted); font-size: .9rem; }
.page-heading { margin-bottom: 1.2rem; }
.page-heading h1 { font-size: 1.65rem; font-weight: 800; }

.site-footer {
  height: var(--footer-h); background: var(--surface); border-top: 1px solid var(--border);
  position: sticky; bottom: 0; z-index: 45;
}
.footer-inner { height: 100%; padding: 0 1.25rem; display: flex; align-items: center; justify-content: space-between; gap: .75rem; font-size: .85rem; }
.footer-logo { display: inline-flex; align-items: center; gap: .35rem; font-family: var(--font-serif); font-weight: 700; text-decoration: none; white-space: nowrap; }
.footer-links { display: flex; align-items: center; gap: 1rem; }
.footer-links a { display: inline-flex; align-items: center; text-decoration: none; color: var(--text-secondary); white-space: nowrap; }
.footer-links a:hover { color: var(--accent1); text-decoration: underline; }
.theme-toggle {
  display: inline-flex; align-items: center; justify-content: center;
  width: 2.1rem; height: 2.1rem; border: 1px solid transparent; border-radius: var(--radius-sm);
  background: transparent; cursor: pointer; flex-shrink: 0;
}
.theme-toggle:hover { border-color: var(--border); background: var(--surface-muted); }

@media (max-width: 900px) {
  :root { --header-h: 7.25rem; }
  .desktop-only { display: none !important; }
  .mobile-only { display: inline-flex !important; align-items: center; justify-content: center; }
  .header-bar {
    grid-template-columns: auto 1fr auto;
    grid-template-rows: auto auto;
    gap: .45rem .6rem;
    padding: .5rem .85rem .6rem;
  }
  .header-start { grid-column: 1 / 2; grid-row: 1; }
  .header-actions { grid-column: 3 / 4; grid-row: 1; gap: .15rem; }
  .header-action { padding: .38rem .45rem; }
  .header-action-label { display: none; }
  .header-search { grid-column: 1 / -1; grid-row: 2; max-width: none; }
  .app-shell, .app-shell--no-sidebar { grid-template-columns: minmax(0, 1fr); }
  .app-shell--no-sidebar > .sidebar { display: block; }
  .sidebar {
    position: fixed; top: var(--header-h); left: 0; bottom: var(--footer-h); width: 17.5rem; height: auto;
    z-index: 55; transform: translateX(-100%); visibility: hidden; pointer-events: none;
    transition: transform .18s ease, visibility .18s ease;
  }
  .sidebar[data-open="true"] { transform: translateX(0); visibility: visible; pointer-events: auto; }
  .sidebar-scrim[data-open="true"] {
    display: block; position: fixed; inset: var(--header-h) 0 var(--footer-h) 0;
    background: rgba(0, 0, 0, 0.38); z-index: 50; border: 0; padding: 0; cursor: pointer;
  }
  .hero-card { grid-template-columns: 1fr; padding: 1.25rem; gap: 1rem; }
  .hero-stats { border-left: 0; border-top: 1px solid var(--border); padding-left: 0; padding-top: .9rem; }
  .category-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .55rem; }
  .category-tile { flex-direction: column; text-align: center; padding: .7rem .5rem; gap: .45rem; }
  .main-content { padding: 1rem .85rem 4.5rem; }
  .footer-inner { padding: 0 .85rem; }
  .footer-links { gap: .75rem; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.001ms !important; transition-duration: 0.001ms !important; scroll-behavior: auto !important; }
}
@media (forced-colors: active) {
  .category-tile, .subcategory-card, .product-card, .hero-card, .btn-primary, .btn-outline { border: 1px solid CanvasText; }
}
`

// Secondary/component CSS served as an immutable pre-compressed external stylesheet (/styles.css?v=1)
// Keeps warm HTML ~40% smaller while never blocking cold FCP/LCP on catalog pages.
export const DEFERRED_STYLES = raw`
.auth-title { font-size: .95rem; font-weight: 700; color: var(--accent1); margin-bottom: .7rem; }
.auth-form { display: flex; flex-direction: column; gap: .7rem; }
.field { display: flex; flex-direction: column; gap: .25rem; }
.field label { font-size: .8rem; font-weight: 600; color: var(--text-secondary); }
.field input { padding: .5rem .65rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--bg); font-size: .9rem; }
.field input[aria-invalid="true"] { border-color: var(--error); }
.form-error { font-size: .8rem; color: var(--error); min-height: 1.1em; }
.auth-switch { margin-top: .65rem; padding: 0; border: 0; background: transparent; color: var(--accent1); text-decoration: underline; cursor: pointer; font-size: .82rem; }
.auth-guest-nav, .auth-menu { display: flex; flex-direction: column; gap: .4rem; margin-top: .85rem; padding-top: .75rem; border-top: 1px solid var(--border); }
.auth-menu { margin-top: 0; padding-top: 0; border-top: 0; }
.auth-account-card { display: flex; align-items: center; gap: .75rem; padding-bottom: .7rem; border-bottom: 1px solid var(--border); margin-bottom: .35rem; }
.auth-avatar--lg { width: 2.5rem; height: 2.5rem; font-size: .95rem; }
.auth-account-name { font-weight: 700; font-size: .95rem; line-height: 1.2; }
.auth-account-sub { font-size: .75rem; color: var(--muted); }
.auth-menu-link { display: flex; align-items: center; justify-content: space-between; text-decoration: none; font-size: .875rem; padding: .4rem .55rem; border-radius: var(--radius-sm); }
.auth-menu-link:hover { background: var(--surface-muted); }

.btn-danger { display: inline-flex; align-items: center; justify-content: center; padding: .4rem .6rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: transparent; color: var(--error); cursor: pointer; font-size: .82rem; }
.btn-danger:hover { background: color-mix(in srgb, var(--error) 12%, transparent); }

/* Toast container */
#toast-container { position: fixed; top: calc(var(--header-h) + .75rem); right: 1rem; z-index: 90; display: flex; flex-direction: column; gap: .5rem; max-width: min(23rem, calc(100vw - 2rem)); pointer-events: none; }
@keyframes toast-in { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: translateY(0); } }
@keyframes toast-timer-shrink { from { transform: scaleX(1); } to { transform: scaleX(0); } }
.toast {
  position: relative; overflow: hidden; pointer-events: auto;
  padding: .75rem 1rem .9rem; background: var(--surface); color: var(--fg);
  border: 1px solid var(--accent1); border-radius: var(--radius-md); box-shadow: var(--shadow-md);
  font-size: .875rem; animation: toast-in 180ms ease-out;
}
.toast a { color: var(--accent1); font-weight: 700; text-decoration: underline; margin-left: .35rem; }
.toast::after {
  content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 3px;
  background: var(--accent1); transform-origin: left center;
  animation: toast-timer-shrink 4000ms linear forwards;
}

/* Cart / Order / Order History */
.order-grid { display: grid; grid-template-columns: minmax(0, 1fr) 22rem; gap: 1.5rem; align-items: start; }
.order-items { display: flex; flex-direction: column; gap: .85rem; }
.delivery-note { padding: .1rem 0 .25rem; }
.delivery-note-accent { font-weight: 700; color: var(--accent1); font-size: .95rem; }
.cart-item { display: flex; flex-direction: column; gap: .85rem; padding: 1rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md); box-shadow: var(--shadow-sm); }
.cart-item-link { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 1rem; text-decoration: none; align-items: start; }
.cart-item-link:hover h2 { color: var(--accent1); }
.cart-item-link img { width: 96px; height: 96px; border-radius: var(--radius-sm); object-fit: cover; }
.cart-item-link h2 { font-size: 1rem; font-weight: 700; margin-bottom: .25rem; }
.cart-item-controls { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding-top: .75rem; border-top: 1px solid var(--border); }
.qty-group { display: inline-flex; align-items: center; border: 1px solid var(--border); border-radius: var(--radius-sm); overflow: hidden; }
.qty-btn { width: 2.15rem; height: 2.15rem; border: 0; background: var(--surface); cursor: pointer; font-weight: 700; font-size: 1rem; }
.qty-btn:hover { background: var(--surface-muted); }
.qty-val { min-width: 2.25rem; text-align: center; font-family: var(--font-mono); font-weight: 600; background: var(--bg); line-height: 2.15rem; font-variant-numeric: tabular-nums; }
.cart-item-pricing { display: flex; align-items: center; gap: .85rem; }
.cart-item-unit { font-size: .78rem; color: var(--muted); text-align: right; }
.cart-item-line { font-weight: 800; color: var(--accent1); font-variant-numeric: tabular-nums; }
.summary-box { padding: 1.15rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md); box-shadow: var(--shadow-sm); margin-bottom: 1rem; }
.summary-total { display: flex; justify-content: space-between; font-weight: 800; font-size: 1.05rem; margin-bottom: .4rem; font-variant-numeric: tabular-nums; }
.empty-cart { padding: 2.25rem 1.5rem; background: var(--surface); border: 1px dashed var(--border); border-radius: var(--radius-md); display: flex; flex-direction: column; gap: .75rem; align-items: center; text-align: center; }

.history-order-disclosure { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md); box-shadow: var(--shadow-sm); margin-bottom: .9rem; overflow: hidden; }
.history-order-summary {
  list-style: none; cursor: pointer; padding: 1rem 1.15rem;
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: .75rem;
}
.history-order-summary::-webkit-details-marker { display: none; }
.history-order-summary:hover { background: color-mix(in srgb, var(--accent1) 5%, var(--surface)); }
.history-order-meta { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; }
.history-chevron { transition: transform 150ms ease; display: inline-block; }
.history-order-disclosure[open] .history-chevron { transform: rotate(90deg); }
.history-order-items { border-top: 1px solid var(--border); padding: .85rem 1.15rem; list-style: none; display: flex; flex-direction: column; gap: .75rem; }
.history-order-item { display: grid; grid-template-columns: 72px minmax(0, 1fr) auto; gap: .85rem; align-items: center; }
.history-order-item img { width: 72px; height: 72px; border-radius: var(--radius-sm); object-fit: cover; }
.history-order-item h3 { font-size: .92rem; font-weight: 650; }
.history-item-dl { display: flex; gap: 1.1rem; font-size: .82rem; font-variant-numeric: tabular-nums; margin: 0; }
.history-item-dl dt { font-size: .7rem; text-transform: uppercase; color: var(--muted); font-family: var(--font-mono); }
.history-item-dl dd { margin: 0; font-weight: 700; }
.pagination { display: flex; align-items: center; gap: .75rem; margin-top: 1.25rem; font-size: .875rem; }

/* Wishlist Kanban Board */
.wishlist-columns { display: flex; gap: 1rem; align-items: flex-start; overflow-x: auto; padding-bottom: 1rem; scrollbar-gutter: stable; }
.wishlist-col {
  flex: 0 0 18.5rem; background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius-md); padding: .9rem; min-height: 15rem; box-shadow: var(--shadow-sm);
}
.wishlist-col.drag-over { outline: 2px dashed var(--accent1); background: var(--accent2); }
.wishlist-col--add { border-style: dashed; background: color-mix(in srgb, var(--surface) 75%, transparent); }
.wishlist-col-head { display: flex; justify-content: space-between; align-items: center; gap: .5rem; padding-bottom: .55rem; margin-bottom: .75rem; border-bottom: 1px solid var(--border); }
.wishlist-col-title { font-weight: 700; font-size: .95rem; }
.wishlist-col-input {
  flex: 1; min-width: 0; border: 1px solid transparent; background: transparent; font-weight: 700;
  font-size: .95rem; padding: .2rem .35rem; border-radius: var(--radius-sm);
}
.wishlist-col-input:hover, .wishlist-col-input:focus { border-color: var(--border); background: var(--bg); }
.wishlist-card {
  display: flex; flex-direction: column; gap: .5rem; padding: .65rem; margin-bottom: .65rem;
  background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm);
}
.wishlist-card.drag-target-before { border-top: 3px solid var(--accent1); }
.wishlist-card-row { display: grid; grid-template-columns: auto 72px minmax(0, 1fr) auto; gap: .55rem; align-items: center; }
.wishlist-drag-handle { cursor: grab; color: var(--muted); padding: .25rem; border: 0; background: transparent; touch-action: none; }
.wishlist-drag-handle:active { cursor: grabbing; }
.wishlist-card-row img { width: 72px; height: 72px; border-radius: var(--radius-sm); object-fit: cover; }
.wishlist-card-link { text-decoration: none; display: block; min-width: 0; }
.wishlist-card-link:hover { color: var(--accent1); }
.wishlist-card-footer { display: flex; gap: .4rem; align-items: center; justify-content: space-between; }
.wishlist-select { padding: .25rem .45rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); font-size: .78rem; max-width: 100%; }

/* Architecture 4-tab showcase */
.arch-hero, .analytics-hero {
  display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 1.5rem;
  padding: 1.65rem 1.9rem; margin-bottom: 1.4rem; background: var(--surface);
  border: 1px solid var(--border); border-radius: var(--radius-md); box-shadow: var(--shadow-sm);
}
.arch-tags { list-style: none; padding: 0; display: flex; flex-wrap: wrap; gap: .45rem; margin-top: .85rem; }
.arch-tag { font-family: var(--font-mono); font-size: .75rem; padding: .2rem .55rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--bg); }
.arch-flow { display: flex; flex-wrap: wrap; align-items: center; gap: .45rem; font-family: var(--font-mono); font-size: .76rem; }
.arch-node { padding: .4rem .65rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--bg); font-weight: 600; }
.arch-node--accent { background: var(--accent1); color: var(--btn-on-accent); border-color: var(--accent1); }
.arch-tabs { display: flex; flex-wrap: wrap; gap: .45rem; margin-bottom: 1rem; border-bottom: 1px solid var(--border); padding-bottom: .65rem; }
.arch-tab { padding: .48rem .95rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); cursor: pointer; font-weight: 600; font-size: .86rem; }
.arch-tab[aria-selected="true"] { background: var(--accent1); color: var(--btn-on-accent); border-color: var(--accent1); }
.arch-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr)); gap: 1rem; margin-bottom: 1.25rem; }
.arch-card { padding: 1.2rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md); box-shadow: var(--shadow-sm); }
.arch-card h2, .arch-card h3 { font-size: 1rem; color: var(--accent1); margin-bottom: .5rem; }
.arch-card p { font-size: .88rem; color: var(--text-secondary); line-height: 1.55; }
.arch-code { margin-top: .65rem; padding: .85rem; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm); overflow-x: auto; font-family: var(--font-mono); font-size: .76rem; line-height: 1.5; }
.wire-bar-row { display: grid; grid-template-columns: 10rem minmax(0, 1fr) auto; gap: .75rem; align-items: center; margin-bottom: .65rem; font-size: .84rem; }
.wire-bar-track { height: 1.15rem; background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm); overflow: hidden; }
.wire-bar-fill { height: 100%; background: var(--accent1); }
.wire-bar-fill--muted { background: var(--muted); }
.table-scroll { overflow-x: auto; margin-top: .8rem; }
.compare-table, .perf-table { width: 100%; border-collapse: collapse; font-size: .84rem; font-variant-numeric: tabular-nums; }
.compare-table th, .compare-table td, .perf-table th, .perf-table td { padding: .55rem .8rem; border-bottom: 1px solid var(--border); text-align: left; }
.perf-table th:not(:first-child), .perf-table td:not(:first-child) { text-align: right; }
.compare-table thead, .perf-table thead { background: var(--surface-muted); }

/* Analytics dashboard + 3D Globe */
.status-pill { display: inline-flex; align-items: center; justify-content: center; gap: .45rem; min-width: 8.5rem; white-space: nowrap; padding: .32rem .8rem; border-radius: 999px; border: 1px solid var(--border); font-size: .8rem; font-weight: 600; }
.status-pill--live { background: var(--accent2); color: var(--accent1); border-color: var(--accent1); }
.status-pill--connecting { background: var(--surface-muted); color: var(--text-secondary); }
.status-pill--reconnecting { background: color-mix(in srgb, #c78a4b 18%, var(--surface)); color: var(--fg); }
.status-pill--offline { background: color-mix(in srgb, var(--error) 14%, var(--surface)); color: var(--error); border-color: var(--error); }
.status-dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(10.5rem, 1fr)); gap: .85rem; margin-bottom: 1.4rem; }
.kpi-card { padding: 1rem; background: var(--surface); border: 1px solid var(--border); border-top: 2px solid var(--border); border-radius: var(--radius-md); }
.kpi-card--lead { border-top: 3px solid var(--accent1); }
.kpi-eyebrow { font-family: var(--font-mono); font-size: .68rem; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); }
.kpi-title { font-weight: 700; font-size: .92rem; margin: .25rem 0 .15rem; }
.kpi-sub { font-size: .75rem; color: var(--muted); margin-bottom: .65rem; min-height: 2.1em; }
.kpi-val { font-size: 1.42rem; font-weight: 800; font-variant-numeric: tabular-nums; }
.kpi-unit { font-size: .78rem; font-weight: 600; color: var(--muted); margin-left: .2rem; }
.panel-card { padding: 1.25rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md); margin-bottom: 1.25rem; }
.panel-card h2 { font-family: var(--font-serif); font-size: 1.25rem; margin-bottom: .25rem; }
.chart-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: .9rem; margin-top: 1rem; }
.chart-card { padding: .9rem; border: 1px solid var(--border); border-left: 2px solid var(--accent1); border-radius: var(--radius-sm); background: var(--bg); }
.chart-head { display: flex; justify-content: space-between; font-size: .82rem; font-weight: 600; margin-bottom: .6rem; }
.chart-canvas { height: 5rem; width: 100%; }

.analytics-globe-split { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(15rem, .9fr); gap: 1.25rem; align-items: start; margin-top: 1rem; }
.analytics-globe-stage {
  position: relative; aspect-ratio: 1 / 1; max-width: 24rem; width: 100%; margin: 0 auto;
  background: radial-gradient(circle at center, color-mix(in srgb, var(--accent1) 14%, transparent), transparent 68%);
  border-radius: 50%; overflow: visible;
}
.analytics-globe-canvas { width: 100%; height: 100%; display: block; cursor: grab; border-radius: 50%; }
.analytics-globe-canvas.is-dragging { cursor: grabbing; }
.analytics-globe-reset { position: absolute; right: 0; bottom: 0; font-size: .75rem; padding: .3rem .65rem; }
.analytics-viewers-panel { background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: .95rem; }
.analytics-viewer-list { list-style: none; padding: 0; margin-top: .65rem; max-height: 18rem; overflow-y: auto; scrollbar-gutter: stable; }
.analytics-viewer-row { display: flex; justify-content: space-between; align-items: center; gap: .5rem; padding: .48rem 0; border-bottom: 1px solid color-mix(in srgb, var(--border) 70%, transparent); font-size: .82rem; }
.analytics-viewer-row:last-child { border-bottom: 0; }
.analytics-viewer-tab { font-family: var(--font-mono); font-size: .74rem; color: var(--muted); }

/* 404 Page */
.not-found-card { max-width: 28rem; margin: 2.5rem auto; padding: 2rem; text-align: center; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md); box-shadow: var(--shadow-sm); display: flex; flex-direction: column; align-items: center; gap: .85rem; }
.not-found-code { font-family: var(--font-serif); font-size: 3.5rem; font-weight: 700; color: var(--accent1); line-height: 1; }

@media (max-width: 900px) {
  .order-grid, .analytics-globe-split { grid-template-columns: 1fr; }
  .wire-bar-row { grid-template-columns: 7rem minmax(0, 1fr) auto; }
}
`
