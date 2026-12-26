# Vercel Geist UI/UX Full Redesign — Design Specification

**Date:** 2026-12-26  
**Scope:** Full UI/UX redesign of all 12 pages and shared chrome in `copart-admin` (`Next.js 15 + React 19`).  
**Status:** Proposed (awaiting user approval)

---

## 1. Intent & Why
Replace the current minimal custom-CSS sidebar console with an authentic **Vercel Geist-style UI/UX** across the entire Copart application. The goal is razor-sharp visual hierarchy, ultra-fast scannability for 400k+ auction lots and real-time infrastructure telemetry, first-class keyboard/command workflows, interactive charts, and cohesive dark/light polish across every page.

## 2. Goals, Non-Goals & Anti-Goals
- **Goals:**
  - Authentic Vercel Geist aesthetic: pure `#000000` / `#0A0A0A` / `#111111` dark canvas and `#FFFFFF` / `#FAFAFA` light canvas, `1px` hairline borders, `Geist Sans` + `Geist Mono` typography, inverted high-contrast primary buttons, restrained semantic status dots.
  - Signature **2-tier Vercel Dashboard Chrome**: 56px top global header (`▲ Copart / Production` breadcrumb + live status dot, `⌘K` search pill, theme switcher, user avatar menu) + 44px sticky horizontal tab bar with crisp 2px active bottom indicator (and mobile drawer on `< 768px`).
  - Reusable Geist UI primitives built on **Tailwind CSS v4 + Radix UI / shadcn patterns + Lucide icons + Recharts + Sonner** so every page shares identical spacing, focus rings, motion, and accessibility.
  - Complete coverage of all **12 pages**: `/`, `/dashboard`, `/deals`, `/lots`, `/watchlist`, `/alerts`, `/jobs`, `/api-keys`, `/settings`, `/users`, `/audit`, and `/docs`.
- **Non-Goals:**
  - Changing backend REST/GraphQL/MCP API contracts, database schema, auth/RBAC rules, or scraper worker behavior.
  - Rewriting existing working business logic inside lot inspection, fee calculation, AI Vision analysis, or job dispatching.
- **Anti-Goals:**
  - Muddy dark-navy backgrounds, glowing neon effects, heavy drop shadows in dark mode, or generic gradient SaaS cards.
  - Breaking any existing form controls, filters, role checks (`viewer` / `operator` / `admin`), or the 37 Node tests.

## 3. Constraints
- **Stack:** Next.js `15.5.x`, React `19.0.x`, TypeScript `5.7.x` in `copart-admin/`.
- **Theme persistence:** Preserve `localStorage["copart-theme"]` and `<html data-theme="dark|light">` (plus `.dark` class sync for Tailwind v4) with zero FOUC via inline boot script in `src/app/layout.tsx`.
- **Verification:** `npx tsc --noEmit`, `npm test`, `npm run build`, and live Render deploy verification must all pass cleanly.

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **Approach A (Selected)** | **Tailwind CSS v4 + `next/font` Geist/Geist Mono + Radix UI primitives (`dialog`, `tabs`, `switch`, `dropdown-menu`, `tooltip`) + Lucide + Recharts + Sonner** | Adds ~45 KB gzipped of modern UI dependencies; delivers true Vercel Geist components, accessible focus trapping, interactive charts, and crisp toast feedback across all 12 pages. | **Picked by user** |
| **Approach B** | Pure custom CSS Geist restyle (zero new packages) | Minimal dependencies, but lacks interactive charts, accessible Radix primitives, and clean toast notifications; harder to maintain consistently as pages grow. | Rejected |

## 5. Design Architecture

### 5.1 Design Tokens & Typography
- **Fonts:** `Geist` (`--font-geist-sans`) and `Geist_Mono` (`--font-geist-mono`) via `next/font/google`. Headings use tight tracking (`-0.025em` to `-0.04em`), numbers use `tabular-nums`.
- **Dark Palette (Default):**
  - Canvas `#000000`, Surface 1 `#0A0A0A`, Surface 2 `#111111`, Hover `#171717`
  - Hairline Border `#1F1F1F` / `rgba(255,255,255,0.1)`, Strong Border `#333333`
  - Primary Ink `#EDEDED`, Secondary `#A1A1A1`, Muted `#666666`
  - Primary CTA: `#FFFFFF` bg / `#000000` text (hover `#E5E5E5`)
- **Light Palette:**
  - Canvas `#FFFFFF`, Surface 1 `#FAFAFA`, Surface 2 `#FFFFFF`, Hover `#F5F5F5`
  - Hairline Border `#EAEAEA`, Strong Border `#CCCCCC`
  - Primary Ink `#171717`, Secondary `#666666`, Muted `#888888`
  - Primary CTA: `#000000` bg / `#FFFFFF` text (hover `#222222`)
- **Semantic Accents (Restrained):**
  - Ready / Live / Buy: `#45D483` (dark) / `#0D9448` (light)
  - Building / Caution / Active: `#F5A623`
  - Error / Failed / Pass: `#EE0000` / `#FF4545`
  - Info / Accent: `#0070F3` / `#3291FF`

### 5.2 Application Chrome (`src/components/shell.tsx`)
- **Global Top Bar (56px, border-b):**
  - Left: Crisp geometric triangle emblem (`▲`) + `/` + **Copart** + `/` + **Production** pill with live emerald pulse dot (sourced from lightweight worker/health status).
  - Right: `Search lots… ⌘K` Geist pill button, quick link to `/docs` & `/api/graphql`, Theme toggle icon button, and User Avatar dropdown (email, role badge, Sign out).
- **Horizontal Sub-Nav Bar (44px, sticky top-0, backdrop-blur, border-b):**
  - Role-filtered tabs: `Overview`, `Catalog`, `Deals`, `Watchlist`, `Alerts`, `Jobs`, `API Keys`, `Settings`, `Users`, `Audit`, `Docs`, `GraphQL`.
  - Active tab has high-contrast primary ink + crisp `2px` solid bottom bar.
  - On `< 768px`: top bar shows hamburger button opening a clean Geist slide-over navigation sheet + quick `⌘K` icon.
- **Centered Max-Width Content Container:** `max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 py-6` (matches Vercel's balanced page rhythm rather than edge-to-edge stretched tables).

### 5.3 Reusable Geist Component Library (`src/components/geist/`)
- `primitives.tsx`: `Button` (`primary`, `secondary`, `ghost`, `danger`, sizes `sm`/`md`/`icon`), `Card` (`Card`, `CardHeader`, `CardBody`, `CardFooter`), `SettingsCard` (Vercel's signature bordered card with descriptive footer + right-aligned Save CTA), `Badge`, `StatusDot`, `Input`, `Select`, `SegmentedControl`, `Kbd`.
- Updated `ui.tsx`: Geist-styled `Drawer` (clean right-hand sheet with hairline border & subtle backdrop blur), `EmptyState`, `Alert`, `SkeletonRows`, `ThemeToggle`, and `useToast` bridged to **Sonner** (`toast.success` / `toast.error`) so all existing callers automatically emit sleek Vercel toasts.
- Updated `command-palette.tsx`: True Geist `⌘K` modal with backdrop blur, instant Meilisearch lot/make suggestions, keyboard shortcut hints (`↑↓`, `↵`, `ESC`), and quick jumps.

### 5.4 Page-by-Page Redesign (All 12 Pages)
1. **Sign-in (`/`):** Centered minimal Geist card over a subtle architectural hairline grid background, clean triangle emblem, tight heading, crisp inputs, inverted Sign in CTA.
2. **Overview (`/dashboard`):**
   - Live Infrastructure Health Strip (Postgres, Redis latency, Meilisearch doc count, R2 status, Worker heartbeat) as sleek inline status cards.
   - 4 Vercel Metric Cards (Lots, Open Bid Value, Enriched %, Image Coverage %) with monochrome hairline progress bars.
   - **Interactive Recharts Analytics** (`dashboard-charts.tsx`): Top Yard States horizontal bar chart + Catalog Coverage / Bid breakdown chart with minimal dotted gridlines and Geist dark/light tooltips.
   - Recent Job Runs formatted as **Vercel Deployment Rows** (status dot, job name, duration, relative time, lots count) + real-time **SSE Activity Feed** terminal card.
3. **Catalog (`/lots`):**
   - Sticky Geist filter toolbar (search input, Make/State/Damage/Title/Source dropdowns, Run & Drive / Buy Now / Enriched toggles, active filter pills, segmented `Table | Grid` switcher, CSV export).
   - High-density Vercel Data Table with tabular numbers, auction countdown pills, source badges, checkbox compare selector, and Photo Grid card view.
   - Floating bottom **Compare Tray** (up to 3 lots) + side-by-side Compare Drawer.
   - Polished **5-tab Lot Inspector Sheet** (`Overview`, `AI Vision`, `Fee Calc`, `Comps`, `VIN & Recalls`) with R2 CDN badge, gallery lightbox, Recharts bid/comps mini-chart, and one-click Archive to R2 / Live Refresh actions.
4. **Deals Finder (`/deals`):**
   - Crisp filter strip + 3-column photo-first Deal Cards with high-contrast Deal Score pill (`0–100`), discount %, estimated equity, out-the-door estimate, Watch toggle, and slide-over AI Vision / Fee Calculator inspector.
5. **Jobs (`/jobs`):**
   - Worker telemetry banner with live green dot + queue controls.
   - 4 trigger cards with shard/yard targeting popover/bar.
   - Run history styled like **Vercel Deployments list** (status dot, job type, trigger, duration, lots written, instant click-to-open **live SSE streaming terminal log viewer**).
6. **Settings (`/settings`):**
   - **Signature Vercel Settings layout**: sticky left category sidebar (`General & Crawl`, `Browser & Proxies`, `Enrichment`, `Schedules`) paired with stacked `SettingsCard` sections on the right, each with a bordered footer bar explaining the setting and a high-contrast `Save` button.
7. **Watchlist (`/watchlist`), Alerts (`/alerts`), API Keys (`/api-keys`), Users (`/users`), Audit Log (`/audit`), API Docs (`/docs`):**
   - Unified on the same Geist container, hairline cards, segmented filters, crisp badges, copy-to-clipboard code blocks with `Geist Mono`, and Sonner toast confirmations.

## 6. Left to Builder
- Exact responsive breakpoint tuning for narrow mobile screens and Recharts custom tooltip styling.
- Keeping legacy CSS compatibility shims during the transition so no component renders unstyled, then pruning dead legacy CSS at the end.
