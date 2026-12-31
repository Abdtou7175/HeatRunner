# HeatRunner — Agent Guide

Full-stack TypeScript web app for runners and cyclists: route-specific heat stress (WBGT), wind relief, acclimatization, VO2 max, Banister fitness load, shareable cards, and the Run Wrapped story experience.

## Quick Commands

```bash
npm run dev           # Express + Vite middleware on http://localhost:3000
npm run lint          # tsc --noEmit (required check before pushing)
npm run build         # Vite production bundle -> dist/
npm run build:server  # esbuild Express bundle -> server.mjs
npm run start         # node server.mjs (production)
npm run clean         # Remove dist/ and server.mjs
```

Environment variables (all optional for demo/GPX mode):
- `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `APP_URL` (default `http://localhost:3000`)
- `PORT` (default `3000`, `8080` in Docker/Cloud Run)

## Read Carefully — Large File Warnings

Do **not** read entire monolithic files unless strictly necessary. Search with `rg`/`Select-String` first and read targeted line ranges:
- `src/components/ThermalMapViewport.tsx` (~180 KB) — MapLibre GL + deck.gl 3D ribbon, wind particles, track loop unroll, 3D Run replay
- `src/components/HeatAcclimatizationSection.tsx` (~97 KB) — Heat acclimatization, blood plasma, Banister fitness, VO2 max charts
- `src/components/ShareableCardSection.tsx` (~66 KB) — PNG share card canvas & customizer (1:1, 9:16, 16:9)
- `src/components/TelemetryModal.tsx` (~58 KB) — Strava OAuth activity picker & GPX modal
- `src/utils/wrappedInsights.ts` (~44 KB) — Single source of truth for Run Wrapped metrics, colors, archetypes
- `src/App.tsx` (~40 KB) — Top-level state, data fetching, auto-launch wiring

## Architecture Map

| Path | Responsibility |
| --- | --- |
| `server.ts` | Express API (`/api/enrich`, `/api/simulate`, `/api/heat-acclimatization`, Strava OAuth) |
| `src/server/physics.ts` | Liljegren WBGT, apparent wind, solar radiation, sweat rate, core drift |
| `src/server/fitnessModel.ts` | Banister CTL (42d) / ATL (7d) / TSB, VO2 max envelope, stimulus bands |
| `src/server/heatAcclimatization.ts` | 2-year Strava + sample history generator, plasma/thermo adaptation |
| `src/server/stravaHistory.ts` | Lightweight Strava activity list caching & normalization |
| `src/server/stravaOAuth.ts` | Stateless session cookie OAuth & token refresh |
| `src/server/externalApis.ts` | Open-Meteo ERA5 weather (48h) & Copernicus DEM helpers |
| `src/server/cache.ts` | In-memory spatial TTL cache |
| `src/server/demoRouteData.json` | Built-in 10 km Muscat loop (`23.6184°N, 58.2590°E`) |
| `src/types/telemetry.ts` | Shared frontend/backend TypeScript interfaces |
| `src/utils/heatInsights.ts` | Heat pace penalty, hot spots, segment coloring, formatting |
| `src/utils/wrappedInsights.ts` | Wrapped metrics, archetypes, pacing, best-window parity |
| `src/utils/wrappedHistory.ts` | Repeat-route matching, vs-last-run deltas, discovery facts |
| `src/utils/vo2max.ts` | VO2 max classification & chart axis helpers |
| `src/utils/readiness.ts` | Condition / Fitness peak labels |
| `src/utils/routeGeometry.ts` | Out-and-back lane splitting, unroll math, 400m track detection |
| `src/utils/polyline.ts` | Strava encoded polyline decoder |
| `src/workers/activityWorker.ts` | Off-main-thread GPX parsing & segment math |

### Run Wrapped (`src/components/wrapped/`)

Pure Spotify-Wrapped rule: **one stat/number per slide**, 60%+ whitespace, zero boxes/tables, plain everyday language (no `CTL`/`ATL`/`WBGT`/`mL/kg/min` jargon).

- `RunWrappedOverlay.tsx` — Dynamic 10–12 slide deck shell, keyboard/swipe/tap nav, scroll lock
- `WrappedProgressBar.tsx` — Delta-time `rAF` progress bar mutating DOM refs directly (**0 React re-renders/frame**)
- `WrappedFluidCanvas.tsx` — Whisper-quiet flat DPR-scaled Canvas 2D wind streamlines
- `WrappedRouteMap.tsx` — Pure 3D floating route ribbon (`basemap="none"`), orbit, unroll morph & live `run3d` chase camera
- `WrappedUI.tsx` — Shared easing (`WRAPPED_EASE`, `WRAPPED_SPRING`) & kinetic counter hook
- `Wrapped3DSlides.tsx` — Pure 3D sculpture slides (`Slide3DRun`, `SlideUnroll`, `SlideWind3D`)
- `WrappedStatSlides.tsx` — Single-stat kinetic posters with living motion (`SlideIntro`, `SlideHeat`, `SlidePace`, `SlideRepeats`, `SlideCompare`, `SlideHeart`, `SlideSweat`, `SlideNextTime`)
- `WrappedTrendSlides.tsx` — Frameless `SlideFitness` (pulse tip) & `SlideCardio` (scatter + curve)
- `SlideFinale.tsx` — Floating 3D orbiting route + minimal 3-row receipt, Share / Dashboard / Watch again / Don't auto-open

## Single Sources of Truth & Design Rules

- **Never drift numbers between Dashboard and Wrapped:** Always reuse `computeHeatPaceAnalysis`, `formatPaceOrSpeedValue`, `BetterStartTimes` window logic, and `simData.summary` directly.
- **No AI/LLM runtime dependencies:** Gemini was removed intentionally to keep hosting costs near $0. Keep all insights deterministic.
- **Design DNA (flat Swiss / neo-brutalist):**
  - Palette: Signal Orange `#f15007` / `#f8521e`, Ink `#040301` / `#090909`, Carbon `#0f0f0f`, Paper `#f5f5f3`, Cream `#e4daad`, Cobalt `#2b16ba`
  - Fonts: `Plus Jakarta Sans` (display 700/800), `IBM Plex Sans` (body), `JetBrains Mono` (`tabular-nums`)
  - Sharp `0px` corners, crisp `1px–2px` borders, **no blurry soft radial glows**, **no purple SaaS gradients**, **no glassmorphism**
- **Copy voice:** Direct, grounded, runner-first. Avoid generic hype (*"Right in the sweet spot"*, *"You got it done!"*).
- **Do not commit dead exports** into `public/assets/aistudio/` (ignored in `.gitignore` and `.dockerignore`).
