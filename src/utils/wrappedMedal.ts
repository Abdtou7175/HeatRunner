import type { DisciplineMode } from "../types/telemetry";
import { formatRaceDelta } from "./racePredictions";
import type { WrappedInsightsData } from "./wrappedInsights";

export type MedalEmblemKind =
  | "peak"
  | "loop_record"
  | "heatproof"
  | "race_shaver"
  | "wind_breaker"
  | "climber"
  | "negative_split"
  | "metronome"
  | "long_haul"
  | "track_oval"
  | "momentum"
  | "clean_miles";

export interface RunMedalAward {
  kind: MedalEmblemKind;
  title: string;
  tierLabel: string;
  reason: string;
  engravedStat: string;
  accentHex: string;
  metalHex: string;
  metalDarkHex: string;
}

/**
 * Deterministically awards one earned finisher medal based on the standout
 * physiological, environmental, or historical achievement of this specific session.
 */
export function computeRunMedal(
  data: WrappedInsightsData,
  mode: DisciplineMode
): RunMedalAward {
  const isCycle = mode === "cycling";
  const actNoun = isCycle ? "ride" : "run";

  // 1. All-time 2-year fitness peak
  if (data.fitness?.isNewPeak) {
    return {
      kind: "peak",
      title: "Peak Formed",
      tierLabel: "2-Year High",
      reason: "Your aerobic base reached its highest level in two years.",
      engravedStat: `${data.distanceLabel} · NEW HIGH`,
      accentHex: "#f15007",
      metalHex: "#e8c26b",
      metalDarkHex: "#8c6b22",
    };
  }

  // 2. Fastest heat-adjusted time on a repeated exact route
  if (
    data.routeHistory &&
    !data.routeHistory.isRouteDebut &&
    data.routeHistory.currentRank === 1 &&
    data.routeHistory.allRuns.length >= 2
  ) {
    return {
      kind: "loop_record",
      title: "Route Record",
      tierLabel: `#1 of ${data.routeHistory.allRuns.length}`,
      reason: `Fastest heat-adjusted effort across all ${data.routeHistory.allRuns.length} ${actNoun}s on this exact route.`,
      engravedStat: `${data.effort.coolPaceLabel} · #1`,
      accentHex: "#d8ff4a",
      metalHex: "#d8ff4a",
      metalDarkHex: "#5f7a12",
    };
  }

  // 3. Heavy heat conquest
  if (data.wbgtMeanC >= 25.5 || (!isCycle && data.effort.heatDeltaSecKm >= 18)) {
    const heatCost = isCycle
      ? `${data.wbgtMeanC.toFixed(0)}°C perceived heat`
      : `${data.effort.heatDeltaSecKm}s/km of heat drag`;
    return {
      kind: "heatproof",
      title: "Heatproof",
      tierLabel: `${data.airTempC}°C Air`,
      reason: `Held your ground through ${heatCost} without folding.`,
      engravedStat: `${data.wbgtMeanC.toFixed(0)}°C FEELS LIKE`,
      accentHex: "#f15007",
      metalHex: "#f08c4b",
      metalDarkHex: "#8c3208",
    };
  }

  // 4. Meaningful drop in predicted race times
  if (
    !isCycle &&
    data.racePredictions &&
    data.racePredictions.improved &&
    Math.abs(data.racePredictions.headlineDeltaSec) >= 5
  ) {
    const best = data.racePredictions.items.reduce((a, b) =>
      b.deltaSec < a.deltaSec ? b : a
    );
    return {
      kind: "race_shaver",
      title: "Faster Form",
      tierLabel: `${best.shortLabel} Projection`,
      reason: `Shaved ${formatRaceDelta(best.deltaSec).replace("-", "")} off your projected ${best.label} time.`,
      engravedStat: `${best.shortLabel} · ${formatRaceDelta(best.deltaSec)}`,
      accentHex: "#d8ff4a",
      metalHex: "#e6e0d0",
      metalDarkHex: "#6f6a5c",
    };
  }

  // 5. Serious headwind fight
  if (data.windRegions.headwindPct >= 26 && data.windMeanMs >= 3.2) {
    const kmh = Math.round(data.windMeanMs * 3.6);
    return {
      kind: "wind_breaker",
      title: "Wind Breaker",
      tierLabel: `${kmh} km/h Wind`,
      reason: `Pushed straight into a headwind for ${data.windRegions.headwindPct}% of the route.`,
      engravedStat: `${data.windRegions.headwindPct}% HEADWIND`,
      accentHex: "#38bdf8",
      metalHex: "#b8dcfa",
      metalDarkHex: "#2e5f87",
    };
  }

  // 6. Big elevation gain
  if (data.eleGainM >= 120) {
    return {
      kind: "climber",
      title: "Vertical Earned",
      tierLabel: `+${data.eleGainM} m Climb`,
      reason: `Climbed ${data.eleGainM} meters of elevation over ${data.distanceLabel}.`,
      engravedStat: `+${data.eleGainM}M GAIN`,
      accentHex: "#f15007",
      metalHex: "#e4c47a",
      metalDarkHex: "#826425",
    };
  }

  // 7. Negative split finish
  if (data.paceFadePct <= -2.0) {
    return {
      kind: "negative_split",
      title: "Negative Split",
      tierLabel: "Stronger Second Half",
      reason: `Finished ${Math.abs(data.paceFadePct).toFixed(1)}% faster in the second half than the first.`,
      engravedStat: `+${Math.abs(data.paceFadePct).toFixed(1)}% FINISH`,
      accentHex: "#d8ff4a",
      metalHex: "#d8ff4a",
      metalDarkHex: "#5d7812",
    };
  }

  // 8. Metronome cardiac stability
  if (
    data.hr.hasHr &&
    data.hr.hrDriftBpm != null &&
    Math.abs(data.hr.hrDriftBpm) <= 3.5 &&
    data.distanceKm >= 5
  ) {
    return {
      kind: "metronome",
      title: "Metronome",
      tierLabel: "Locked Pulse",
      reason: `Held heart rate steady within ${Math.abs(Math.round(data.hr.hrDriftBpm))} bpm from start to finish.`,
      engravedStat: `${data.hr.avgHr ?? "--"} AVG BPM`,
      accentHex: "#f43f5e",
      metalHex: "#f3c7cf",
      metalDarkHex: "#882235",
    };
  }

  // 9. Long haul distance
  if (data.distanceKm >= (isCycle ? 45 : 15)) {
    return {
      kind: "long_haul",
      title: "Long Haul",
      tierLabel: "Endurance Banked",
      reason: `Put ${data.distanceLabel} of real endurance volume in the legs.`,
      engravedStat: `${data.distanceLabel} · ENDURANCE`,
      accentHex: "#f15007",
      metalHex: "#e8c26b",
      metalDarkHex: "#876620",
    };
  }

  // 10. 400m Track session
  if (data.isTrack) {
    return {
      kind: "track_oval",
      title: "Oval Machine",
      tierLabel: "400m Track",
      reason: `Turned clean, measured laps around the oval for ${data.distanceLabel}.`,
      engravedStat: `${data.distanceLabel} · TRACK`,
      accentHex: "#f15007",
      metalHex: "#f0e7d4",
      metalDarkHex: "#7b7261",
    };
  }

  // 11. Upward aerobic momentum
  if (data.fitness && data.fitness.ctlDelta > 0.05) {
    return {
      kind: "momentum",
      title: "Momentum Built",
      tierLabel: "Curve Lifted",
      reason: `Turned your fitness curve upward with ${data.distanceLabel} of real work.`,
      engravedStat: `${data.distanceLabel} · LIFT`,
      accentHex: "#f15007",
      metalHex: "#e8c26b",
      metalDarkHex: "#8a6823",
    };
  }

  // 12. Clean execution fallback
  return {
    kind: "clean_miles",
    title: "Clean Miles",
    tierLabel: "Session Logged",
    reason: `Showed up, executed ${data.distanceLabel}, and kept the streak alive.`,
    engravedStat: `${data.distanceLabel} · DONE`,
    accentHex: "#f15007",
    metalHex: "#e8e3d6",
    metalDarkHex: "#6d685c",
  };
}
