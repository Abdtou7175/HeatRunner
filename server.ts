import "dotenv/config";
import crypto from "node:crypto";
import cookieParser from "cookie-parser";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  DisciplineMode,
  HourlyWeatherPoint,
  RouteSegment,
} from "./src/types/telemetry.ts";
import { enrichRouteContext, syntheticDiurnalWeather } from "./src/server/externalApis.ts";
import { generateEffortSummary, type EffortSummaryPayload } from "./src/server/geminiClient.ts";
import {
  calibrateCardiacDrift,
  computeFeasibilityMatrix,
  runReferenceBenchmarks,
  runSegmentPhysics,
} from "./src/server/physics.ts";
import {
  buildStravaHistoryContext,
  cacheStravaActivitySummaries,
  clearSessionActivities,
  getCachedStravaActivitySummaries,
  rememberSessionActivities,
  type StravaModalActivityItem,
} from "./src/server/stravaHistory.ts";
import {
  buildSampleHeatAcclimatization,
  clearSessionAcclimatization,
  getAcclimatizationContextForSession,
  getOrStartStravaHeatAcclimatization,
} from "./src/server/heatAcclimatization.ts";
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteStravaSession,
  getCallbackDomain,
  getRedirectUri,
  getStravaSession,
  getValidStravaSession,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  sanitizeStravaAvatarUrl,
  saveStravaSession,
} from "./src/server/stravaOAuth.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

function linearInterp(x: number, xs: number[], ys: number[]): number {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  const i = Math.floor(x);
  const frac = x - i;
  const y0 = ys[i] ?? ys[0];
  const y1 = ys[i + 1] ?? y0;
  return y0 + frac * (y1 - y0);
}

function circularInterpDeg(x: number, xs: number[], degs: number[]): number {
  if (x <= xs[0]) return ((degs[0] % 360) + 360) % 360;
  if (x >= xs[xs.length - 1]) return ((degs[degs.length - 1] % 360) + 360) % 360;
  const i = Math.floor(x);
  const frac = x - i;
  const d0 = degs[i] ?? degs[0];
  const d1 = degs[i + 1] ?? d0;
  // Exact shortest-arc interpolation keeps angular rotation steady during large shifts
  const diff = ((((d1 - d0) % 360) + 540) % 360) - 180;
  return (((d0 + diff * frac) % 360) + 360) % 360;
}

interface DemoRouteBundle {
  name: string;
  totalKm: number;
  startTsIso: string;
  meanSpeedMs: number;
  mode: DisciplineMode;
  segments: RouteSegment[];
}

const DEMO_ROUTE_BUNDLE: DemoRouteBundle = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "src/server/demoRouteData.json"), "utf8")
) as DemoRouteBundle;

function validateSegments(raw: unknown): RouteSegment[] | null {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 5000) return null;
  const out: RouteSegment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const s = item as Record<string, unknown>;
    const lat = Number(s.lat);
    const lon = Number(s.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return null;
    }
    out.push({
      lat,
      lon,
      ele: Number.isFinite(Number(s.ele)) ? Number(s.ele) : 10.0,
      bearing: Number.isFinite(Number(s.bearing)) ? Number(s.bearing) : 0.0,
      grade: Number.isFinite(Number(s.grade)) ? Math.max(-0.45, Math.min(0.45, Number(s.grade))) : 0.0,
      dist_m: Number.isFinite(Number(s.dist_m)) && Number(s.dist_m) > 0 ? Number(s.dist_m) : 50.0,
      hr: s.hr != null && Number.isFinite(Number(s.hr)) ? Number(s.hr) : null,
      cadence:
        s.cadence != null && Number.isFinite(Number(s.cadence)) && Number(s.cadence) > 0
          ? Math.max(20, Math.min(260, Number(s.cadence)))
          : null,
      velocity_ms: s.velocity_ms != null && Number.isFinite(Number(s.velocity_ms)) ? Number(s.velocity_ms) : null,
      albedo: Number.isFinite(Number(s.albedo)) ? Math.max(0.05, Math.min(0.85, Number(s.albedo))) : 0.16,
      surface: typeof s.surface === "string" ? s.surface.slice(0, 40) : "asphalt",
    });
  }
  return out;
}

async function startServer() {
  const app = express();
  // Required behind AI Studio's Nginx TLS proxy so Secure cookies are emitted cleanly
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "8mb" }));
  app.use(cookieParser());

  // ---------------------------------------------------------------------------
  // BIOPHYSICAL TELEMETRY API ROUTES
  // ---------------------------------------------------------------------------
  app.get("/api/demo-route", (_req, res) => {
    res.json(DEMO_ROUTE_BUNDLE);
  });

  app.post("/api/enrich", async (req, res) => {
    try {
      const segments = validateSegments(req.body?.segments);
      if (!segments) {
        res.status(400).json({ error: "Invalid route segments payload (expected 2–5000 valid points)." });
        return;
      }
      const dateRaw = typeof req.body?.date_iso === "string" ? req.body.date_iso : "";
      const dateIso = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw)
        ? dateRaw
        : new Date().toISOString().slice(0, 10);
      const useMetar = Boolean(req.body?.use_metar);
      const tzName = typeof req.body?.tz_name === "string" ? req.body.tz_name.slice(0, 64) : "auto";
      const tzOffsetMin = Number.isFinite(Number(req.body?.tz_offset_min))
        ? Math.max(-720, Math.min(840, Number(req.body.tz_offset_min)))
        : 0;

      const enriched = await enrichRouteContext(segments, dateIso, useMetar, tzName, tzOffsetMin);
      res.json(enriched);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Enrichment failure" });
    }
  });

  app.post("/api/simulate", (req, res) => {
    try {
      const segments = validateSegments(req.body?.segments);
      if (!segments) {
        res.status(400).json({ error: "Invalid route segments payload." });
        return;
      }
      const mode: DisciplineMode = req.body?.mode === "cycling" ? "cycling" : "running";
      const startHour = Number.isFinite(Number(req.body?.start_hour))
        ? Math.max(0, Math.min(23.5, Number(req.body.start_hour)))
        : 9.5;
      const targetSpeedMs = Number.isFinite(Number(req.body?.target_speed_ms))
        ? Math.max(0.8, Math.min(18.0, Number(req.body.target_speed_ms)))
        : 3.77;
      const wantDynamicPace = Boolean(req.body?.use_dynamic_pace);
      const massKg = Number.isFinite(Number(req.body?.mass_kg))
        ? Math.max(40, Math.min(140, Number(req.body.mass_kg)))
        : 65.0;
      const tzOffsetMin = Number.isFinite(Number(req.body?.tz_offset_min))
        ? Math.max(-720, Math.min(840, Number(req.body.tz_offset_min)))
        : 0;

      const dateRaw = typeof req.body?.date_iso === "string" ? req.body.date_iso : "";
      const dateIso = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw)
        ? dateRaw
        : new Date().toISOString().slice(0, 10);
      // Convert user's local midnight (dateIso 00:00) into exact UTC unix seconds for solar zenith
      const dateBaseTs = Date.parse(`${dateIso}T00:00:00Z`) / 1000 - tzOffsetMin * 60;

      const hourlyRaw = req.body?.hourly_weather as HourlyWeatherPoint[] | undefined;
      const hourly =
        Array.isArray(hourlyRaw) && hourlyRaw.length >= 24
          ? hourlyRaw
          : syntheticDiurnalWeather(segments[0].lat);

      const n = segments.length;
      const hIdx = hourly.map((_, idx) => idx);
      const taArr = hourly.map((h) => Number(h.ta_c));
      const tdArr = hourly.map((h) => Number(h.td_c));
      const pArr = hourly.map((h) => Number(h.p_mb));
      const wsArr = hourly.map((h) => Number(h.wind_speed_10m));
      const wdArr = hourly.map((h) => Number(h.wind_dir_10m));
      const dniArr = hourly.map((h) => Number(h.dni));
      const dhiArr = hourly.map((h) => Number(h.dhi));

      // Compute recorded baseline speed so dynamic per-segment pace has a strict failsafe
      let recSpeedSum = 0;
      let recSpeedCount = 0;
      for (let i = 0; i < n; i++) {
        const v = segments[i].velocity_ms;
        if (v != null && Number.isFinite(v) && v >= 0.8 && v <= 18.0) {
          recSpeedSum += v;
          recSpeedCount++;
        }
      }
      const dynamicPaceActive =
        wantDynamicPace && recSpeedCount >= Math.max(2, Math.floor(n * 0.5));
      const meanRecordedMs = dynamicPaceActive ? recSpeedSum / recSpeedCount : targetSpeedMs;
      const paceScaleFactor = dynamicPaceActive && meanRecordedMs > 0 ? targetSpeedMs / meanRecordedMs : 1.0;

      const lat = new Float64Array(n);
      const lon = new Float64Array(n);
      const bearingDeg = new Float64Array(n);
      const grade = new Float64Array(n);
      const unixTs = new Float64Array(n);
      const taC = new Float64Array(n);
      const tdC = new Float64Array(n);
      const pMb = new Float64Array(n);
      const windSpeed10m = new Float64Array(n);
      const windFromDeg = new Float64Array(n);
      const dniWm2 = new Float64Array(n);
      const diffuseWm2 = new Float64Array(n);
      const albedo = new Float64Array(n);
      const vMove = new Float64Array(n);

      const maxHrIdx = Math.max(0, hourly.length - 1);
      let elapsedS = 0;
      for (let i = 0; i < n; i++) {
        const s = segments[i];
        const segBaseVel =
          dynamicPaceActive && s.velocity_ms != null && s.velocity_ms >= 0.8 && s.velocity_ms <= 18.0
            ? s.velocity_ms
            : meanRecordedMs;
        const vSeg = dynamicPaceActive
          ? Math.max(0.8, Math.min(18.0, segBaseVel * paceScaleFactor))
          : targetSpeedMs;

        elapsedS += s.dist_m / vSeg;
        const ts = dateBaseTs + startHour * 3600 + elapsedS;
        const hrFloat = Math.max(0, Math.min(maxHrIdx, (ts - dateBaseTs) / 3600));

        lat[i] = s.lat;
        lon[i] = s.lon;
        bearingDeg[i] = s.bearing;
        grade[i] = s.grade;
        unixTs[i] = ts;
        taC[i] = linearInterp(hrFloat, hIdx, taArr);
        tdC[i] = linearInterp(hrFloat, hIdx, tdArr);
        pMb[i] = linearInterp(hrFloat, hIdx, pArr);
        windSpeed10m[i] = linearInterp(hrFloat, hIdx, wsArr);
        windFromDeg[i] = circularInterpDeg(hrFloat, hIdx, wdArr);
        dniWm2[i] = linearInterp(hrFloat, hIdx, dniArr);
        diffuseWm2[i] = linearInterp(hrFloat, hIdx, dhiArr);
        albedo[i] = s.albedo;
        vMove[i] = vSeg;
      }

      const sim = runSegmentPhysics(
        {
          lat,
          lon,
          bearingDeg,
          grade,
          unixTs,
          taC,
          tdC,
          pMb,
          windSpeed10m,
          windFromDeg,
          dniWm2,
          diffuseWm2,
          albedo,
          vMove,
        },
        mode,
        massKg
      );

      const matrix = computeFeasibilityMatrix(
        segments,
        hourly,
        dateBaseTs,
        mode,
        massKg,
        dynamicPaceActive
      );

      let taMin = Infinity;
      let taMax = -Infinity;
      let sumTa = 0;
      let sumTd = 0;
      let sumRh = 0;
      let sumVpd = 0;
      let sumPres = 0;
      let sumWind10m = 0;
      let sumWindSin = 0;
      let sumWindCos = 0;
      let sumVapp = 0;
      let minVapp = Infinity;
      let sumDni = 0;
      let sumDhi = 0;
      let sumAlb = 0;
      let eleMin = Infinity;
      let eleMax = -Infinity;
      let eleGain = 0;
      let sumTnw = 0;
      let sumTg = 0;
      let peakWbgt = -Infinity;
      let sumWbgt = 0;
      let sumHProd = 0;
      let sumRPlusC = 0;
      let sumPAero = 0;
      let sumEMax = 0;
      let sumS = 0;
      let sumSweat = 0;
      let sumDrift = 0;
      let sumSolarZ = 0;
      let sumGhi = 0;
      let sumSpeed = 0;
      let sumHr = 0;
      let countHr = 0;
      let maxHr = -Infinity;
      let sumCad = 0;
      let countCad = 0;
      let maxCad = -Infinity;
      let deadzoneCount = 0;

      const segmentOutputs = new Array(n);
      for (let i = 0; i < n; i++) {
        const ta = taC[i];
        const td = tdC[i];
        const rh = sim.rhPct[i];
        const vpd = sim.vpdKpa[i];
        const ws10 = windSpeed10m[i];
        const wd10 = windFromDeg[i];
        const va = sim.vAppMs[i];
        const dni = dniWm2[i];
        const dhi = diffuseWm2[i];
        const alb = albedo[i];
        const ele = segments[i].ele;
        const w = sim.wbgtEff[i];
        const vSeg = vMove[i];
        const segHr = segments[i].hr;
        const segCad = segments[i].cadence ?? null;

        if (ta < taMin) taMin = ta;
        if (ta > taMax) taMax = ta;
        sumTa += ta;
        sumTd += td;
        sumRh += rh;
        sumVpd += vpd;
        sumPres += pMb[i];
        sumWind10m += ws10;
        const wdRad = (wd10 * Math.PI) / 180;
        sumWindSin += Math.sin(wdRad);
        sumWindCos += Math.cos(wdRad);
        sumVapp += va;
        if (va < minVapp) minVapp = va;
        sumDni += dni;
        sumDhi += dhi;
        sumAlb += alb;
        sumSpeed += vSeg;
        if (segHr != null && Number.isFinite(segHr) && segHr > 25) {
          sumHr += segHr;
          countHr++;
          if (segHr > maxHr) maxHr = segHr;
        }
        if (segCad != null && Number.isFinite(segCad) && segCad > 20) {
          sumCad += segCad;
          countCad++;
          if (segCad > maxCad) maxCad = segCad;
        }
        if (ele < eleMin) eleMin = ele;
        if (ele > eleMax) eleMax = ele;
        if (i > 0 && ele > segments[i - 1].ele) {
          eleGain += ele - segments[i - 1].ele;
        }
        sumTnw += sim.tnwC[i];
        sumTg += sim.tgC[i];
        if (w > peakWbgt) peakWbgt = w;
        sumWbgt += w;
        sumHProd += sim.hProdW[i];
        sumRPlusC += sim.rPlusCW[i];
        sumPAero += sim.pAeroW[i];
        sumEMax += sim.eMaxW[i];
        sumS += sim.sNetW[i];
        sumSweat += sim.sweatLHr[i];
        sumDrift += sim.coreDriftCHr[i];
        sumSolarZ += sim.solarZenithDeg[i];
        sumGhi += sim.ghiWm2[i];
        if (sim.deadzone[i] === 1) deadzoneCount++;

        segmentOutputs[i] = {
          idx: i,
          lat: segments[i].lat,
          lon: segments[i].lon,
          ele: segments[i].ele,
          bearing: segments[i].bearing,
          dist_m: segments[i].dist_m,
          surface: segments[i].surface,
          ta_c: Number(ta.toFixed(1)),
          td_c: Number(td.toFixed(1)),
          rh_pct: Number(rh.toFixed(1)),
          vpd_kpa: Number(vpd.toFixed(2)),
          wind_10m_ms: Number(ws10.toFixed(1)),
          wind_from_deg: Math.round(wd10),
          dni_wm2: Math.round(dni),
          albedo: Number(alb.toFixed(2)),
          wbgt_eff: Number(w.toFixed(2)),
          tnw_c: Number(sim.tnwC[i].toFixed(2)),
          tg_c: Number(sim.tgC[i].toFixed(2)),
          v_app_ms: Number(va.toFixed(2)),
          p_aero_w: Number(sim.pAeroW[i].toFixed(1)),
          h_prod_w: Number(sim.hProdW[i].toFixed(0)),
          r_plus_c_w: Number(sim.rPlusCW[i].toFixed(0)),
          e_max_w: Number(sim.eMaxW[i].toFixed(0)),
          s_net_w: Number(sim.sNetW[i].toFixed(1)),
          sweat_l_hr: Number(sim.sweatLHr[i].toFixed(2)),
          core_drift_c_hr: Number(sim.coreDriftCHr[i].toFixed(2)),
          deadzone: sim.deadzone[i] === 1,
          v_seg_ms: Number(vSeg.toFixed(2)),
          hr: segHr != null ? Number(segHr.toFixed(1)) : null,
          cadence: segCad != null ? Number(segCad.toFixed(1)) : null,
        };
      }

      const meanWindDeg = ((Math.atan2(sumWindSin, sumWindCos) * 180) / Math.PI + 360) % 360;
      const windFromStartDeg = ((windFromDeg[0] % 360) + 360) % 360;
      const windFromEndDeg = ((windFromDeg[n - 1] % 360) + 360) % 360;
      const windShiftDeg = ((((windFromEndDeg - windFromStartDeg) % 360) + 540) % 360) - 180;
      const estDurationHr = elapsedS / 3600;
      const meanSweat = sumSweat / n;

      res.json({
        solver_latency_ms: sim.latencyMs,
        matrix_latency_ms: matrix.matrix_latency_ms,
        summary: {
          ta_min_c: Number(taMin.toFixed(1)),
          ta_mean_c: Number((sumTa / n).toFixed(1)),
          ta_max_c: Number(taMax.toFixed(1)),
          td_mean_c: Number((sumTd / n).toFixed(1)),
          rh_mean_pct: Number((sumRh / n).toFixed(1)),
          vpd_mean_kpa: Number((sumVpd / n).toFixed(2)),
          pressure_mean_mb: Number((sumPres / n).toFixed(1)),
          wind_10m_mean_ms: Number((sumWind10m / n).toFixed(1)),
          wind_from_mean_deg: Math.round(meanWindDeg),
          wind_from_start_deg: Math.round(windFromStartDeg),
          wind_from_end_deg: Math.round(windFromEndDeg),
          wind_shift_deg: Math.round(windShiftDeg),
          wind_speed_start_ms: Number(windSpeed10m[0].toFixed(1)),
          wind_speed_end_ms: Number(windSpeed10m[n - 1].toFixed(1)),
          v_app_mean_ms: Number((sumVapp / n).toFixed(2)),
          v_app_min_ms: Number(minVapp.toFixed(2)),
          dni_mean_wm2: Math.round(sumDni / n),
          dhi_mean_wm2: Math.round(sumDhi / n),
          mean_albedo: Number((sumAlb / n).toFixed(2)),
          ele_min_m: Number(eleMin.toFixed(0)),
          ele_max_m: Number(eleMax.toFixed(0)),
          ele_gain_m: Math.round(eleGain),
          mean_tnw_c: Number((sumTnw / n).toFixed(1)),
          mean_tg_c: Number((sumTg / n).toFixed(1)),
          peak_wbgt_c: Number(peakWbgt.toFixed(2)),
          mean_wbgt_c: Number((sumWbgt / n).toFixed(2)),
          mean_h_prod_w: Math.round(sumHProd / n),
          mean_r_plus_c_w: Math.round(sumRPlusC / n),
          mean_p_aero_w: Number((sumPAero / n).toFixed(1)),
          mean_e_max_w: Math.round(sumEMax / n),
          mean_s_net_w: Number((sumS / n).toFixed(1)),
          mean_sweat_l_hr: Number(meanSweat.toFixed(2)),
          total_fluid_loss_l: Number((meanSweat * estDurationHr).toFixed(2)),
          est_duration_min: Math.round(estDurationHr * 60),
          mean_core_drift_c_hr: Number((sumDrift / n).toFixed(2)),
          deadzone_count: deadzoneCount,
          mean_solar_zenith_deg: Number((sumSolarZ / n).toFixed(1)),
          mean_ghi_wm2: Math.round(sumGhi / n),
          dynamic_pace_active: dynamicPaceActive,
          mean_speed_ms: Number((sumSpeed / n).toFixed(2)),
          pace_scale_factor: Number(paceScaleFactor.toFixed(3)),
          hr_mean_bpm: countHr > 0 ? Math.round(sumHr / countHr) : null,
          hr_max_bpm: countHr > 0 ? Math.round(maxHr) : null,
          cadence_mean: countCad > 0 ? Math.round(sumCad / countCad) : null,
          cadence_max: countCad > 0 ? Math.round(maxCad) : null,
        },
        segments: segmentOutputs,
        matrix,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Simulation failure" });
    }
  });

  app.post("/api/calibrate", (req, res) => {
    try {
      const segments = validateSegments(req.body?.segments);
      const wbgtEff = req.body?.wbgt_eff;
      const sNetW = req.body?.s_net_w;
      if (!segments || !Array.isArray(wbgtEff) || !Array.isArray(sNetW)) {
        res.status(400).json({ error: "Invalid calibration payload." });
        return;
      }
      const result = calibrateCardiacDrift(
        segments,
        wbgtEff.map((v: unknown) => Number(v)),
        sNetW.map((v: unknown) => Number(v))
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Calibration failure" });
    }
  });

  app.get("/api/benchmarks", (_req, res) => {
    res.json(runReferenceBenchmarks());
  });

  app.post("/api/effort-summary", async (req, res) => {
    try {
      const b = req.body ?? {};
      const num = (v: unknown, fallback: number, min: number, max: number) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
      };
      const optNum = (v: unknown, min: number, max: number): number | null => {
        if (v == null) return null;
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : null;
      };

      const mode: "running" | "cycling" = b.mode === "cycling" ? "cycling" : "running";
      const avgPaceOrSpeed =
        typeof b.avgPaceOrSpeed === "string" && b.avgPaceOrSpeed.trim().length > 0
          ? b.avgPaceOrSpeed.trim().slice(0, 24)
          : mode === "cycling"
            ? "28.0 km/h"
            : "5:00 /km";

      const activityName =
        typeof b.activityName === "string" && b.activityName.trim().length > 0
          ? b.activityName.trim().slice(0, 120)
          : null;
      const coolEquivalentPaceOrSpeed =
        typeof b.coolEquivalentPaceOrSpeed === "string" &&
        b.coolEquivalentPaceOrSpeed.trim().length > 0
          ? b.coolEquivalentPaceOrSpeed.trim().slice(0, 24)
          : null;
      const heatTaxLabel =
        typeof b.heatTaxLabel === "string" && b.heatTaxLabel.trim().length > 0
          ? b.heatTaxLabel.trim().slice(0, 32)
          : null;
      const heatPenaltyPct = optNum(b.heatPenaltyPct, 0, 50);
      const secondHalfPaceOrSpeed =
        typeof b.secondHalfPaceOrSpeed === "string" && b.secondHalfPaceOrSpeed.trim().length > 0
          ? b.secondHalfPaceOrSpeed.trim().slice(0, 24)
          : null;
      const headwindCoolingPct = optNum(b.headwindCoolingPct, 0, 100);
      const paceVariabilityPct = optNum(b.paceVariabilityPct, 0, 100);
      const fastSurgeCount = optNum(b.fastSurgeCount, 0, 100);
      const fastestStretchPace =
        typeof b.fastestStretchPace === "string" && b.fastestStretchPace.trim().length > 0
          ? b.fastestStretchPace.trim().slice(0, 24)
          : null;
      const slowestStretchPace =
        typeof b.slowestStretchPace === "string" && b.slowestStretchPace.trim().length > 0
          ? b.slowestStretchPace.trim().slice(0, 24)
          : null;

      const payload: EffortSummaryPayload = {
        mode,
        activityName,
        distanceKm: Number(num(b.distanceKm, 5, 0.1, 500).toFixed(1)),
        durationMin: Math.round(num(b.durationMin, 30, 1, 1440)),
        avgPaceOrSpeed,
        coolEquivalentPaceOrSpeed,
        heatTaxLabel,
        heatPenaltyPct: heatPenaltyPct ?? undefined,
        paceFadePct: Number(num(b.paceFadePct, 0, -80, 150).toFixed(1)),
        secondHalfPaceOrSpeed,
        paceVariabilityPct: paceVariabilityPct ?? undefined,
        fastSurgeCount: fastSurgeCount != null ? Math.round(fastSurgeCount) : undefined,
        fastestStretchPace,
        slowestStretchPace,
        elevationGainM: Math.round(num(b.elevationGainM, 0, 0, 10000)),
        hrMean: optNum(b.hrMean, 40, 240),
        hrMax: optNum(b.hrMax, 40, 250),
        hrDriftBpm: optNum(b.hrDriftBpm, -60, 80),
        cadenceMean: optNum(b.cadenceMean, 30, 240),
        cadenceDrift: optNum(b.cadenceDrift, -60, 60),
        cadenceUnit: mode === "cycling" ? "rpm" : "spm",
        airTempC: Number(num(b.airTempC, 22, -30, 60).toFixed(1)),
        humidityPct: Math.round(num(b.humidityPct, 50, 1, 100)),
        meanPerceivedTempC: Number(num(b.meanPerceivedTempC, 20, -20, 55).toFixed(1)),
        peakPerceivedTempC: Number(num(b.peakPerceivedTempC, 22, -20, 55).toFixed(1)),
        sweatLossLHr: Number(num(b.sweatLossLHr, 0.8, 0.1, 4.5).toFixed(2)),
        meanWindReliefMs: Number(num(b.meanWindReliefMs, 3.0, 0, 40).toFixed(1)),
        minWindReliefMs: Number(num(b.minWindReliefMs, 2.0, 0, 40).toFixed(1)),
        deadzonePct: Math.round(num(b.deadzonePct, 0, 0, 100)),
        headwindCoolingPct:
          headwindCoolingPct != null ? Math.round(headwindCoolingPct) : undefined,
      };

      const stravaActivityId =
        typeof b.stravaActivityId === "string" && /^\d{1,20}$/.test(b.stravaActivityId)
          ? b.stravaActivityId
          : null;
      const activityStartEpochSec = optNum(b.activityStartEpochSec, 946684800, 2524608000);
      const meanSpeedMs = num(b.meanSpeedMs, mode === "cycling" ? 8.0 : 3.3, 0.7, 20.0);

      const activityDateIso =
        typeof b.activityDateIso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.activityDateIso)
          ? b.activityDateIso
          : null;

      const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      let historyContext = null;
      let acclimatizationContext = null;
      if (sid) {
        acclimatizationContext = getAcclimatizationContextForSession(sid, activityDateIso);
        if (stravaActivityId) {
          const session = await getValidStravaSession(sid);
          if (session) {
            try {
              historyContext = await buildStravaHistoryContext({
                sessionId: sid,
                accessToken: session.accessToken,
                mode,
                currentActivityId: stravaActivityId,
                currentStartEpochSec: activityStartEpochSec,
                currentSpeedMs: meanSpeedMs,
                currentHrMean: payload.hrMean,
                currentPerceivedTempC: payload.meanPerceivedTempC,
              });
            } catch {
              historyContext = null;
            }
          }
        }
      }

      payload.historyContext = historyContext;
      payload.acclimatizationContext = acclimatizationContext;
      const forceRefresh = Boolean(b.forceRefresh);
      const result = await generateEffortSummary(payload, forceRefresh);
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to generate AI effort summary.";
      const status = /API_KEY|PERMISSION_DENIED|not configured/i.test(msg)
        ? 503
        : /RESOURCE_EXHAUSTED|429/i.test(msg)
          ? 429
          : 500;
      res.status(status).json({ error: msg });
    }
  });

  // ---------------------------------------------------------------------------
  // STRAVA OAUTH V3 POPUP ROUTES (Iframe-compliant per oauth-integration skill)
  // ---------------------------------------------------------------------------
  const SESSION_COOKIE_BASE = {
    httpOnly: true,
    secure: true,
    sameSite: "none" as const,
    path: "/",
  };

  const STATE_COOKIE_BASE = {
    httpOnly: true,
    secure: true,
    sameSite: "none" as const,
    path: "/auth/callback",
  };

  app.get("/api/auth/strava/status", (req, res) => {
    const configured = Boolean(
      process.env["STRAVA_CLIENT_ID"] && process.env["STRAVA_CLIENT_SECRET"]
    );
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = getStravaSession(sid);
    res.json({
      configured,
      connected: Boolean(session),
      athleteName: session?.athleteName ?? null,
      athleteAvatarUrl: session?.athleteAvatarUrl ?? null,
      redirectUri: getRedirectUri("/auth/callback"),
      callbackDomain: getCallbackDomain(),
    });
  });

  app.get("/api/auth/strava/url", (_req, res) => {
    const clientId = process.env["STRAVA_CLIENT_ID"];
    const clientSecret = process.env["STRAVA_CLIENT_SECRET"];
    const redirectUri = getRedirectUri("/auth/callback");
    const callbackDomain = getCallbackDomain();

    if (!clientId || !clientSecret) {
      res.json({ configured: false, redirectUri, callbackDomain, url: null });
      return;
    }

    const { state, nonce } = createOAuthState();
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...STATE_COOKIE_BASE,
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      approval_prompt: "auto",
      scope: "read,activity:read_all",
      state,
    });

    res.json({
      configured: true,
      redirectUri,
      callbackDomain,
      url: `https://www.strava.com/oauth/authorize?${params.toString()}`,
    });
  });

  const stravaCallbackHandler = async (req: express.Request, res: express.Response) => {
    const error = typeof req.query["error"] === "string" ? req.query["error"] : undefined;
    const code = typeof req.query["code"] === "string" ? req.query["code"] : undefined;
    const state = typeof req.query["state"] === "string" ? req.query["state"] : undefined;
    const grantedScope = typeof req.query["scope"] === "string" ? req.query["scope"] : "";
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, STATE_COOKIE_BASE);

    if (error || !code || !consumeOAuthState(state, stateNonce)) {
      res
        .status(400)
        .type("html")
        .send(
          renderOAuthCallbackHtml(
            false,
            error === "access_denied"
              ? "Strava authorization was canceled."
              : error || "Invalid or expired OAuth state. Please try again."
          )
        );
      return;
    }

    const clientId = process.env["STRAVA_CLIENT_ID"];
    const clientSecret = process.env["STRAVA_CLIENT_SECRET"];
    if (!clientId || !clientSecret) {
      res
        .status(500)
        .type("html")
        .send(renderOAuthCallbackHtml(false, "Strava credentials are not configured on the server."));
      return;
    }

    try {
      const tokenRes = await fetch("https://www.strava.com/oauth/token", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          grant_type: "authorization_code",
        }),
      });

      const tokenData = (await tokenRes.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_at?: number;
        athlete?: {
          firstname?: string;
          lastname?: string;
          profile_medium?: string;
          profile?: string;
        };
        message?: string;
      };

      if (!tokenRes.ok || !tokenData.access_token) {
        res
          .status(400)
          .type("html")
          .send(renderOAuthCallbackHtml(false, tokenData.message || "Strava token exchange failed."));
        return;
      }

      const athleteName =
        [tokenData.athlete?.firstname, tokenData.athlete?.lastname].filter(Boolean).join(" ") ||
        "Strava Athlete";
      const athleteAvatarUrl =
        sanitizeStravaAvatarUrl(tokenData.athlete?.profile_medium) ??
        sanitizeStravaAvatarUrl(tokenData.athlete?.profile);

      const sessionId = crypto.randomBytes(32).toString("hex");
      saveStravaSession(sessionId, {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token || "",
        expiresAtEpochSec:
          typeof tokenData.expires_at === "number"
            ? tokenData.expires_at
            : Math.floor(Date.now() / 1000) + 6 * 3600,
        athleteName,
        athleteAvatarUrl,
        scope: grantedScope,
      });

      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...SESSION_COOKIE_BASE,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.type("html").send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error("Strava OAuth callback error:", err);
      res
        .status(500)
        .type("html")
        .send(renderOAuthCallbackHtml(false, "Unable to complete Strava sign-in."));
    }
  };

  app.get(["/auth/callback", "/auth/callback/"], stravaCallbackHandler);

  app.post("/api/auth/strava/logout", (req, res) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: "Forbidden origin" });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    deleteStravaSession(sid);
    clearSessionActivities(sid);
    clearSessionAcclimatization(sid);
    res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_BASE);
    res.json({ ok: true });
  });

  app.get("/api/strava/activities", async (req, res) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = await getValidStravaSession(sid);
    if (!session) {
      res.status(401).json({ error: "Not connected to Strava." });
      return;
    }

    const forceRefresh = req.query["force"] === "1";
    if (!forceRefresh) {
      const cached = getCachedStravaActivitySummaries(sid);
      if (cached) {
        res.json({
          athleteName: session.athleteName,
          activities: cached,
          cached: true,
        });
        return;
      }
    }

    try {
      const MAX_PAGES = 5; // Up to 1,000 newest activities (covers ~1 year in 1-3 requests for most athletes)
      const PER_PAGE = 200;
      const cutoffEpochMs = Date.now() - 366 * 24 * 60 * 60 * 1000;

      const rawAll: Array<Record<string, unknown>> = [];
      const seenIds = new Set<number>();

      for (let page = 1; page <= MAX_PAGES; page++) {
        const r = await fetch(
          `https://www.strava.com/api/v3/athlete/activities?per_page=${PER_PAGE}&page=${page}`,
          {
            headers: { Authorization: `Bearer ${session.accessToken}` },
          }
        );
        if (r.status === 401) {
          deleteStravaSession(sid);
          clearSessionActivities(sid);
          clearSessionAcclimatization(sid);
          res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_BASE);
          res.status(401).json({ error: "Strava session expired. Please reconnect." });
          return;
        }
        if (r.status === 429) {
          res
            .status(429)
            .json({ error: "Strava API rate limit reached. Please wait a few minutes and try again." });
          return;
        }
        if (!r.ok) {
          res.status(r.status).json({ error: `Strava API returned ${r.status}` });
          return;
        }

        const batch = (await r.json()) as Array<Record<string, unknown>>;
        if (!Array.isArray(batch) || batch.length === 0) break;

        let reachedCutoff = false;
        for (const item of batch) {
          const id = Number(item.id);
          if (!Number.isFinite(id) || seenIds.has(id)) continue;
          seenIds.add(id);
          rawAll.push(item);

          const startStr = String(item.start_date || item.start_date_local || "");
          const startMs = Date.parse(startStr);
          if (Number.isFinite(startMs) && startMs < cutoffEpochMs) {
            reachedCutoff = true;
          }
        }

        if (batch.length < PER_PAGE || reachedCutoff) break;
      }

      // Keep everything from the last 12 months; if fewer than 10 exist, keep up to 20 most recent
      const withinYear = rawAll.filter((a) => {
        const startMs = Date.parse(String(a.start_date || a.start_date_local || ""));
        return !Number.isFinite(startMs) || startMs >= cutoffEpochMs;
      });
      const selectedRaw = withinYear.length >= 10 ? withinYear : rawAll.slice(0, Math.max(20, withinYear.length));

      rememberSessionActivities(sid, selectedRaw);

      const activities: StravaModalActivityItem[] = selectedRaw
        .map((a) => {
          const startLatLng = Array.isArray(a.start_latlng) ? a.start_latlng : [];
          const mapObj = a.map && typeof a.map === "object" ? (a.map as Record<string, unknown>) : null;
          const summaryPolyline =
            mapObj && typeof mapObj.summary_polyline === "string" && mapObj.summary_polyline.trim()
              ? mapObj.summary_polyline.trim()
              : null;
          return {
            id: Number(a.id),
            name: String(a.name || "Untitled Activity"),
            type: String(a.sport_type || a.type || "Run"),
            distance_km:
              typeof a.distance === "number" ? Number((a.distance / 1000).toFixed(2)) : 0,
            moving_time_s: typeof a.moving_time === "number" ? Math.round(a.moving_time) : 0,
            start_date: String(a.start_date_local || a.start_date || ""),
            has_gps: startLatLng.length === 2 || Boolean(summaryPolyline),
            average_heartrate:
              typeof a.average_heartrate === "number" ? Math.round(a.average_heartrate) : null,
            summary_polyline: summaryPolyline,
            total_elevation_gain_m:
              typeof a.total_elevation_gain === "number" ? Math.round(a.total_elevation_gain) : null,
            average_speed_ms:
              typeof a.average_speed === "number" && a.average_speed > 0
                ? Number(a.average_speed.toFixed(3))
                : null,
          };
        })
        .sort((a, b) => (Date.parse(b.start_date) || 0) - (Date.parse(a.start_date) || 0));

      cacheStravaActivitySummaries(sid, activities);

      res.json({
        athleteName: session.athleteName,
        activities,
        cached: false,
      });
    } catch {
      res.status(500).json({ error: "Unable to load Strava activities." });
    }
  });

  app.get("/api/strava/acclimatization", async (req, res) => {
    const endDateRaw = typeof req.query["end_date"] === "string" ? req.query["end_date"] : "";
    const endDateIso = /^\d{4}-\d{2}-\d{2}$/.test(endDateRaw)
      ? endDateRaw
      : new Date().toISOString().slice(0, 10);
    const forceRefresh = req.query["force"] === "1";

    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = await getValidStravaSession(sid);

    if (!sid || !session) {
      res.json({
        status: "ready",
        report: buildSampleHeatAcclimatization(endDateIso),
      });
      return;
    }

    const result = getOrStartStravaHeatAcclimatization({
      sessionId: sid,
      accessToken: session.accessToken,
      athleteName: session.athleteName,
      endDateIso,
      forceRefresh,
    });

    if (result.unauthorized) {
      deleteStravaSession(sid);
      clearSessionActivities(sid);
      clearSessionAcclimatization(sid);
      res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_BASE);
      res.status(401).json({ error: result.error || "Strava session expired. Please reconnect." });
      return;
    }

    if (result.error || !result.response) {
      res.status(500).json({ error: result.error || "Unable to calculate heat acclimatization." });
      return;
    }

    res.json(result.response);
  });

  app.get("/api/strava/activities/:activityId/streams", async (req, res) => {
    const activityId = req.params.activityId;
    if (!/^\d{1,20}$/.test(activityId)) {
      res.status(400).json({ error: "Invalid Strava activity ID." });
      return;
    }

    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const session = await getValidStravaSession(sid);
    if (!session) {
      res.status(401).json({ error: "Not connected to Strava." });
      return;
    }

    try {
      const keys = "latlng,time,altitude,velocity_smooth,heartrate,cadence,grade_smooth";
      const streamsUrl = `https://www.strava.com/api/v3/activities/${activityId}/streams?keys=${keys}&key_by_type=true`;
      const metaUrl = `https://www.strava.com/api/v3/activities/${activityId}`;
      const authHeaders = { Authorization: `Bearer ${session.accessToken}` };

      const [streamsRes, metaRes] = await Promise.all([
        fetch(streamsUrl, { headers: authHeaders }),
        fetch(metaUrl, { headers: authHeaders }).catch(() => null),
      ]);

      if (streamsRes.status === 401) {
        deleteStravaSession(sid);
        res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_BASE);
        res.status(401).json({ error: "Strava session expired. Please reconnect." });
        return;
      }
      if (!streamsRes.ok) {
        res.status(streamsRes.status).json({
          error:
            streamsRes.status === 404
              ? "No GPS stream found for this Strava activity (indoor or manual entry)."
              : `Strava streams API returned ${streamsRes.status}.`,
        });
        return;
      }

      const streams = (await streamsRes.json()) as Record<string, unknown>;
      const meta =
        metaRes && metaRes.ok
          ? ((await metaRes.json().catch(() => null)) as Record<string, unknown> | null)
          : null;

      res.json({ streams, meta });
    } catch {
      res.status(500).json({ error: "Unable to fetch Strava activity streams." });
    }
  });

  // ---------------------------------------------------------------------------
  // VITE / STATIC SERVING
  // ---------------------------------------------------------------------------
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  runReferenceBenchmarks();

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`ThermGrid server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
