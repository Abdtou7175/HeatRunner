# HeatRunner

See how heat, humidity, direct sun, and wind actually hit every stretch of your route — built for runners and cyclists who train outdoors in tough conditions.

**[Try it live at heatrunner.cloud.run](https://heatrunner.cloud.run/)**

![HeatRunner 3D route map showing split lanes and effort coloring over a 10 km loop](docs/screenshots/route-map.png)

## Why I built it

A regular weather app tells you it's 34°C. It doesn't tell you that you're running into a headwind on the way back, baking in direct sun on the exposed stretch, or that leaving two hours earlier would drop the perceived temperature by 7°C.

HeatRunner takes a `.gpx` file or a Strava activity and pairs your actual GPS track and pace with hourly weather data, so you can see where heat and wind help you, where they slow you down, and when a run would have felt much better.

## What it does

- **Route input:** Upload any `.gpx` file, connect Strava via OAuth to pull recent runs/rides, or jump straight into the built-in 10 km demo route.
- **3D & 2D thermal maps:** Built with MapLibre GL and deck.gl, with Dark, Satellite, Street, and 2D Grid basemaps. Out-and-back segments automatically split into parallel lanes so outbound and return legs stay readable.
- **Layers & wind flow:** Flip between Effort, Pace, Heart Rate, and Wind Relief views, and toggle animated wind streamlines across the map.
- **Heat acclimatization & fitness tracking:** Connect Strava to track heat exposure, estimated blood plasma changes, and training load over up to two years (using a Banister fitness model), or preview it with simulated demo data.
- **Better start times & telemetry:** Compares the rest of the day to suggest cooler morning/evening alternatives, estimates true-effort pace, and lines up pace, heart rate, cadence, perceived temp, and wind relief in one chart.
- **Shareable summary cards:** Export a clean PNG summary card or copy it to your clipboard.
- **Optional AI insights:** Uses Gemini (when `GEMINI_API_KEY` is set) to summarize how heat, wind, and acclimatization affected the session.

### Heat acclimatization tracker

![HeatRunner heat acclimatization chart with blood plasma curve and heat session bars](docs/screenshots/heat-acclimatization.png)

### Better start times & activity telemetry

![HeatRunner better start times comparison and dark activity telemetry chart](docs/screenshots/insights-telemetry.png)

## Stack

- **Frontend:** React 19, Vite 8, TypeScript, Tailwind CSS v4, MapLibre GL, deck.gl
- **Backend:** Express, `tsx` (dev), `esbuild` bundle (Docker/prod), Web Worker offloading for heavy route math
- **APIs:** Open-Meteo ERA5 weather, Strava OAuth, Google Gemini (`@google/genai`, optional)
- **Deploy:** Multi-stage Docker image built for Cloud Run

## Run it locally

```bash
git clone https://github.com/Abdtou7175/HeatRunner.git
cd HeatRunner
npm install
```

Create a `.env` file in the root directory if you want Strava OAuth or AI insights (the demo route and `.gpx` upload work without them):

```env
# Optional — Strava OAuth
STRAVA_CLIENT_ID="your_client_id"
STRAVA_CLIENT_SECRET="your_client_secret"
APP_URL="http://localhost:3000"

# Optional — Gemini-powered activity insights
GEMINI_API_KEY="your_gemini_api_key"
```

Start the dev server:

```bash
npm run dev
```

Open `http://localhost:3000`.

### Docker / production build

```bash
docker build -t heatrunner .
docker run -p 8080:8080 --env-file .env heatrunner
```

Open `http://localhost:8080`.
