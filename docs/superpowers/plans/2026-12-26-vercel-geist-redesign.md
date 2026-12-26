# Vercel Geist UI/UX Full Redesign Implementation Plan

> **For agentic workers:** Native execution in current session. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the entire 12-page `copart-admin` interface in authentic Vercel Geist UI/UX (pure black/white canvas, 1px hairline borders, Geist Sans/Mono typography, 2-tier top header + horizontal sub-nav tabs, Lucide icons, Recharts analytics, Sonner toasts).

**Architecture:** Install Tailwind CSS v4 (`@tailwindcss/postcss`), `lucide-react`, `recharts`, `sonner`, `clsx`, and `tailwind-merge`. Load `Geist` and `Geist_Mono` via `next/font/google`, rewrite `globals.css` with Geist design tokens and Tailwind v4 theme mappings, replace `shell.tsx` with Vercel's 2-tier header + tab bar, upgrade shared `ui.tsx`/`icons.tsx`/`command-palette.tsx`, and modernize all 12 pages while keeping all existing API routes, RBAC checks, and business logic intact.

**Tech Stack:** Next.js 15.5, React 19, TypeScript 5.7, Tailwind CSS v4, `next/font/google` (`Geist`, `Geist_Mono`), `lucide-react`, `recharts`, `sonner`, `clsx`, `tailwind-merge`.

**Spec:** `docs/superpowers/specs/2026-12-26-vercel-geist-redesign-design.md`

## Global Constraints
- Preserve all existing API routes, role checks (`viewer`, `operator`, `admin`), and 37 Node tests.
- Keep `localStorage["copart-theme"]` and `<html data-theme="dark|light">` synced with `.dark` class with zero FOUC.
- Zero TypeScript errors (`npx tsc --noEmit`), clean `npm run build`, and verified live Render deployment.

## Review Focus
- Dark/light theme switching without flash or broken chart/toast contrast.
- Mobile responsiveness (`< 768px`) for the horizontal tab bar, filter bars, and Settings category nav.
- Recharts SSR hydration safety (client-only mounting or fixed container heights so zero console warnings).
- Preserving every form field, action, and role gate across `/settings`, `/jobs`, `/lots`, `/deals`, `/api-keys`, `/users`, `/audit`.
- Ensuring `/docs` (outside `(app)` group) also renders cleanly in Vercel Geist styling.

---

### Tasks
- [ ] **Task 1:** Install `tailwindcss`, `@tailwindcss/postcss`, `lucide-react`, `recharts`, `sonner`, `clsx`, `tailwind-merge`; configure `postcss.config.mjs`, `next/font` Geist fonts in `layout.tsx`, `toaster-provider.tsx`, and complete Vercel Geist `globals.css`.
- [ ] **Task 2:** Build `src/components/geist/primitives.tsx`, migrate `icons.tsx` to `lucide-react`, wire `ui.tsx` to Sonner + Geist Drawer/EmptyState/Alert/ThemeToggle, rewrite `shell.tsx` into Vercel 2-tier top bar + sticky horizontal tabs + mobile drawer, and polish `command-palette.tsx`.
- [ ] **Task 3:** Redesign Login (`/`, `login-form.tsx`) with architectural grid canvas; add Recharts `dashboard-charts.tsx` and redesign `/dashboard` + `live-telemetry.tsx`.
- [ ] **Task 4:** Upgrade `/lots`, `/deals`, and `lot-inspector-tabs.tsx` (adding Recharts comps visualization and crisp Geist cards/segmented controls/compare bar).
- [ ] **Task 5:** Redesign `/jobs` (deployment-row list + terminal drawer), `/settings` (Vercel sticky left category sidebar + footer save bar cards), `/docs`, and verify `/watchlist`, `/alerts`, `/api-keys`, `/users`, `/audit`.
- [ ] **Task 6:** Run `npm test`, `npx tsc --noEmit`, `npm run build`, commit & push to `feat/full-copart-api`, wait for Render `live`, and verify live HTTP routes.
