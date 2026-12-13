# HeatRunner

HeatRunner is a web application designed for runners and cyclists to optimize their outdoor training schedules by analyzing route-specific heat stress, temperature, and wind relief. 

When training outdoors, ambient weather reports fail to capture how wind direction, direct solar radiation, and route geometry interact with your pace. HeatRunner processes your GPX routes or Strava activities to show you exactly how wind and heat impact your effort across every segment of your workout.

---

## Why HeatRunner Matters

Outdoor training performance and safety are heavily dictated by microclimate conditions that standard weather apps miss. Headwinds increase resistance, direct sun spikes thermal strain, and returning along the same path means facing entirely different wind conditions than your outbound leg. HeatRunner helps athletes:
- **Avoid Overheating:** Identify high-strain segments before heading out.
- **Find Optimal Start Times:** Compare different departure hours to find the coolest conditions for your schedule.
- **Leverage Wind Relief:** See precisely where tailwinds push you forward and where headwinds slow you down.

---

## Core Features

### 1. Route Ingestion & Integration
- **GPX File Upload:** Drag and drop or upload any standard `.gpx` activity file to instantly parse GPS coordinates, elevation, heart rate, and cadence.
- **Strava OAuth Integration:** Connect your Strava account with one click to securely browse and import your recent running and cycling activities.
- **Preloaded Demo Route:** Instantly test all features using a built-in 10 km sample route.

### 2. Interactive 3D & 2D Thermal Maps
- **Multiple Basemaps:** Switch between Dark Mode, Satellite, Street Map, and a 2D Schematic Grid.
- **Lane Separation:** Automatically splits out-and-back route overlaps into parallel lanes so you can clearly compare outbound and inbound conditions.
- **Live Wind Flow Streamlines:** Animate directional wind flow vectors across the map in real time.
- **Interactive Tooltips:** Hover over any 50-meter segment of your route to inspect exact distance, wind relation (headwind, tailwind, crosswind), temperature, pace, and heart rate.

### 3. Wind Relief & Perceived Temperature Layers
- **Wind Relief Mode:** Visualizes aerodynamic assistance and headwind resistance across your entire track.
- **Perceived Temperature Mode:** Colors your route by adjusted heat stress so you can spot exposed sun traps versus shaded or sheltered stretches.

### 4. Practical Start-Time Alternatives
- Evaluates your route across the 24-hour cycle to recommend practical, cooler start times (such as early morning and evening alternatives) while avoiding awkward scheduling gaps.
- Clicking any alternative instantly previews the route under those weather conditions with a smooth map animation and comparison banner.

### 5. Detailed Telemetry & Pacing Analysis
- **Telemetry Charts:** Synchronized multi-channel charts for pace, heart rate, wind relief, and elevation profile.
- **Dynamic Pacing:** Adjust your target speed or discipline mode (running vs. cycling) to recalculate thermal load instantly.

---

## Getting Started

1. **Clone the repository:**
   ```bash
   git clone https://github.com/your-username/heatrunner.git
   cd heatrunner
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure Strava OAuth (Optional):**
   Create a `.env` file in the root directory and add your Strava API credentials:
   ```env
   STRAVA_CLIENT_ID="your_client_id"
   STRAVA_CLIENT_SECRET="your_client_secret"
   ```

4. **Run the development server:**
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000` in your browser.
