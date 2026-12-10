import React, { useMemo } from "react";
import type {
  CalibrationResult,
  DisciplineMode,
  EnrichResponse,
  RouteSegment,
  SimulateResponse,
} from "../types/telemetry";
import { analyzeRunOverview } from "../utils/runInsights";
import { formatHourClock } from "../utils/timezone";

interface RunOverviewSectionProps {
  routeName: string;
  dateIso: string;
  tzLabel: string;
  startHour: number;
  targetSpeedMs: number;
  mode: DisciplineMode;
  segments: RouteSegment[];
  simData: SimulateResponse | null;
  enrichData: EnrichResponse | null;
  calibration: CalibrationResult | null;
  isLoading: boolean;
  onApplyStartHour: (hour: number) => void;
  onApplySpeed: (speedMs: number) => void;
  onCalibrate: () => void;
}

function severityTextStyle(tier: string): string {
  switch (tier) {
    case "UNCOMPENSABLE":
      return "text-[var(--orange-vivid)]";
    case "HIGH HEAT STRAIN":
      return "text-[var(--orange-safety)]";
    case "MODERATE DRIFT":
      return "text-[var(--cream-tab)]";
    default:
      return "text-[#eaeae6]";
  }
}

export const RunOverviewSection: React.FC<RunOverviewSectionProps> = ({
  routeName,
  dateIso,
  tzLabel,
  startHour,
  targetSpeedMs,
  mode,
  segments,
  simData,
  enrichData,
  calibration,
  isLoading,
  onApplyStartHour,
  onApplySpeed,
  onCalibrate,
}) => {
  const analysis = useMemo(() => {
    if (!simData || simData.segments.length < 2) return null;
    return analyzeRunOverview({
      simData,
      enrichData,
      segments,
      calibration,
      mode,
      startHour,
      targetSpeedMs,
      dateIso,
      tzLabel,
    });
  }, [simData, enrichData, segments, calibration, mode, startHour, targetSpeedMs, dateIso, tzLabel]);

  if (!simData || !analysis) {
    return (
      <section
        id="sec-overview"
        className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] p-6"
        aria-label="Your Run Overview"
      >
        <div className="font-mono-tech text-xs font-bold uppercase text-[var(--grey-mid)]">
          Your Run Overview
        </div>
        <h2 className="font-display text-2xl font-extrabold uppercase tracking-tight mt-1">
          {isLoading ? "Synthesizing Biophysical Route Insights..." : "Load or simulate a route to generate overview."}
        </h2>
      </section>
    );
  }

  const s = simData.summary;
  const n = simData.segments.length;

  const maxEnergyBar = Math.max(analysis.heatGainW, analysis.evapCeilingW, 400);
  const gainPct = Math.min(100, Math.round((Math.max(0, analysis.heatGainW) / maxEnergyBar) * 100));
  const evapPct = Math.min(100, Math.round((Math.max(0, analysis.evapCeilingW) / maxEnergyBar) * 100));

  return (
    <section
      id="sec-overview"
      className="col-span-12 grid grid-cols-12 gap-[1px] bg-[var(--black-ink)]"
      aria-label="Your Run Overview"
    >
      {/* ROW 1: EXECUTIVE VERDICT + KEY OUTCOMES */}
      <div className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] p-6 flex flex-col justify-between">
        <div>
          <div className="font-mono-tech text-xs font-bold uppercase text-[var(--grey-mid)] flex flex-wrap items-center gap-2 border-b border-[var(--black-ink)] pb-2.5">
            <span>Your Run Overview</span>
            <span aria-hidden="true">·</span>
            <span>{routeName}</span>
            <span aria-hidden="true">·</span>
            <span>{mode === "running" ? "Running" : "Cycling"}</span>
            <span aria-hidden="true">·</span>
            <span>{dateIso}</span>
          </div>

          <h2
            className="font-display text-2xl sm:text-3xl font-extrabold uppercase tracking-tight leading-[1.06] mt-4"
            style={{ textWrap: "balance" }}
          >
            {analysis.headline}
          </h2>

          <p className="mt-3.5 text-[15px] leading-relaxed text-[#1d1d1b] max-w-[78ch]">
            {analysis.executiveNarrative}
          </p>
        </div>

        <div className="mt-5 pt-3.5 border-t border-dashed border-[var(--black-ink)] grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <div className="font-mono-tech text-[11px] font-bold uppercase text-[var(--grey-mid)]">
              Primary Thermal Driver
            </div>
            <div className="font-display text-base font-extrabold mt-0.5">
              {analysis.primaryDriverLabel}
            </div>
            <p className="text-xs leading-relaxed text-[#2c2c2a] mt-1">
              {analysis.primaryDriverDetail}
            </p>
          </div>
          <div>
            <div className="font-mono-tech text-[11px] font-bold uppercase text-[var(--grey-mid)]">
              Thermometer vs. Body Load Gap
            </div>
            <div className="font-display text-base font-extrabold mt-0.5 tabular-nums">
              {s.ta_mean_c}°C Air → {s.mean_tg_c}°C Radiant Globe (+{analysis.radiantDeltaC}°C)
            </div>
            <p className="text-xs leading-relaxed text-[#2c2c2a] mt-1">
              Natural wet-bulb averaged {s.mean_tnw_c}°C under {s.wind_10m_mean_ms} m/s wind and{" "}
              {s.vpd_mean_kpa} kPa vapor deficit, putting evaporative demand at {analysis.evapUtilizationPct}% of ceiling.
            </p>
          </div>
        </div>
      </div>

      <div className="col-span-12 bg-[var(--black-carbon)] text-[var(--grey-paper)] p-6 flex flex-col justify-between">
        <div>
          <div className="font-mono-tech text-xs font-bold uppercase flex justify-between items-center border-b border-[var(--grey-dark)] pb-2.5">
            <span className="text-[#989a9b]">Strain Verdict</span>
            <span className={severityTextStyle(analysis.severityTier)}>{analysis.severityTier}</span>
          </div>

          <div className="grid grid-cols-2 gap-4 mt-4 font-mono-tech tabular-nums">
            <div>
              <span className="block text-[11px] text-[#989a9b] uppercase">Peak Route WBGT</span>
              <strong className="font-display text-2xl font-extrabold text-[var(--orange-safety)]">
                {s.peak_wbgt_c}°C
              </strong>
              <span className="block text-[11px] text-[#b4b6b8]">
                at km {((analysis.worstSegment.idx * 50) / 1000).toFixed(1)}
              </span>
            </div>

            <div>
              <span className="block text-[11px] text-[#989a9b] uppercase">Est. Core Rise</span>
              <strong className="font-display text-2xl font-extrabold text-[var(--white)]">
                +{analysis.totalCoreRiseC}°C
              </strong>
              <span className="block text-[11px] text-[#b4b6b8]">
                +{s.mean_core_drift_c_hr}°C/hr ({s.est_duration_min}m)
              </span>
            </div>

            <div>
              <span className="block text-[11px] text-[#989a9b] uppercase">Total Sweat Burn</span>
              <strong className="font-display text-2xl font-extrabold text-[var(--white)]">
                {s.total_fluid_loss_l} L
              </strong>
              <span className="block text-[11px] text-[#b4b6b8]">{s.mean_sweat_l_hr} L/hr rate</span>
            </div>

            <div>
              <span className="block text-[11px] text-[#989a9b] uppercase">Better Start Gain</span>
              <strong className="font-display text-2xl font-extrabold text-[var(--orange-vivid)]">
                {analysis.timing.alreadyOptimal
                  ? "Optimal"
                  : `-${analysis.timing.wbgtSavingsDaylight}°C`}
              </strong>
              <span className="block text-[11px] text-[#b4b6b8]">
                best window {formatHourClock(analysis.timing.bestDaylightHour)} {tzLabel}
              </span>
            </div>
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-[var(--grey-dark)] font-mono-tech text-[11px] text-[#b4b6b8] flex justify-between gap-2">
          <span>DIST: {analysis.totalKm} KM ({n} SEGS)</span>
          <span>GAIN: +{s.ele_gain_m} M</span>
        </div>
      </div>

      {/* QUESTION 1: HOW BAD WAS THE HEAT? */}
      <article className="col-span-12 bg-[var(--grey-paper)] text-[var(--black-ink)] p-6 flex flex-col justify-between">
        <div>
          <div className="font-mono-tech text-xs font-bold uppercase text-[var(--grey-dark)] border-b border-[var(--black-ink)] pb-2">
            01. How Bad Was the Heat?
          </div>
          <h3 className="font-display text-lg font-extrabold uppercase mt-3">
            Heat Gain vs. Evaporative Cooling
          </h3>
          <p className="text-xs leading-relaxed mt-2 text-[#1d1d1b]">
            Your muscles generated <strong>{s.mean_h_prod_w} W</strong> of internal heat while air and solar radiation added{" "}
            <strong>{s.mean_r_plus_c_w >= 0 ? `+${s.mean_r_plus_c_w}` : s.mean_r_plus_c_w} W</strong>. Sweat evaporation could strip up to{" "}
            <strong>{analysis.evapCeilingW} W</strong>—leaving{" "}
            <strong>{s.mean_s_net_w > 0 ? `+${s.mean_s_net_w} W stored in the core` : `${s.mean_s_net_w} W balance`}</strong>.
          </p>

          <div className="mt-4 space-y-3 font-mono-tech text-xs tabular-nums">
            <div>
              <div className="flex justify-between font-bold mb-1">
                <span>Total Heat Load (M−W+R+C)</span>
                <span>{analysis.heatGainW} W</span>
              </div>
              <div className="w-full h-3 bg-[var(--white)] border border-[var(--black-ink)]">
                <div
                  className="h-full bg-[var(--orange-safety)] transition-[width] duration-500 ease-out"
                  style={{ width: `${gainPct}%` }}
                />
              </div>
            </div>

            <div>
              <div className="flex justify-between font-bold mb-1">
                <span>Evaporative Ceiling (E_max)</span>
                <span>{analysis.evapCeilingW} W</span>
              </div>
              <div className="w-full h-3 bg-[var(--white)] border border-[var(--black-ink)]">
                <div
                  className="h-full bg-[var(--black-ink)] transition-[width] duration-500 ease-out"
                  style={{ width: `${evapPct}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-dashed border-[var(--black-ink)] grid grid-cols-3 gap-2 font-mono-tech text-[11px] tabular-nums">
          <div>
            <span className="block text-[var(--grey-dark)]">AIR / DEW</span>
            <strong>{s.ta_mean_c}° / {s.td_mean_c}°</strong>
          </div>
          <div>
            <span className="block text-[var(--grey-dark)]">RH / VPD</span>
            <strong>{s.rh_mean_pct}% / {s.vpd_mean_kpa}</strong>
          </div>
          <div>
            <span className="block text-[var(--grey-dark)]">SOLAR / ALB</span>
            <strong>{s.mean_ghi_wm2}W / {s.mean_albedo}</strong>
          </div>
        </div>
      </article>

      {/* QUESTION 2: WHERE WAS THE STRUGGLE? */}
      <article className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] p-6 flex flex-col justify-between">
        <div>
          <div className="font-mono-tech text-xs font-bold uppercase text-[var(--grey-dark)] border-b border-[var(--black-ink)] pb-2">
            02. Where Was the Struggle?
          </div>

          <div className="mt-3 space-y-3">
            <div>
              <div className="flex justify-between items-baseline font-mono-tech text-xs tabular-nums">
                <span className="font-bold uppercase text-[var(--orange-safety)]">
                  Hardest Stretch: km {analysis.struggleZone.startKm} – {analysis.struggleZone.endKm}
                </span>
                <strong>{analysis.struggleZone.peakWbgt}°C peak</strong>
              </div>
              <p className="text-xs leading-relaxed mt-1 text-[#1d1d1b]">
                {analysis.struggleZone.reason}
              </p>
              <div className="font-mono-tech text-[11px] text-[var(--grey-mid)] mt-1 tabular-nums">
                Mean {analysis.struggleZone.meanWbgt}°C WBGT · S_net +{analysis.struggleZone.meanSNet}W · v_app{" "}
                {analysis.struggleZone.meanVApp} m/s
              </div>
            </div>

            <div className="pt-2.5 border-t border-dashed border-[var(--grey-paper)]">
              <div className="flex justify-between items-baseline font-mono-tech text-xs tabular-nums">
                <span className="font-bold uppercase text-[var(--cobalt)]">
                  Coolest Relief: km {analysis.reliefZone.startKm} – {analysis.reliefZone.endKm}
                </span>
                <strong>{analysis.reliefZone.meanWbgt}°C mean</strong>
              </div>
              <p className="text-xs leading-relaxed mt-1 text-[#1d1d1b]">
                {analysis.reliefZone.reason}
              </p>
            </div>
            {analysis.outAndBackSplit && (
              <div className="pt-2.5 border-t border-dashed border-[var(--grey-paper)] font-mono-tech text-[11px] tabular-nums">
                <div className="font-bold uppercase text-[var(--black-ink)] mb-1">
                  180° Turnaround Split (km {analysis.outAndBackSplit.turnaroundKm})
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="bg-[var(--grey-paper)] p-2">
                    <div className="font-bold text-[var(--orange-safety)]">
                      OUT · {analysis.outAndBackSplit.outbound.dominantWind}
                    </div>
                    <div className="text-[10px] text-[#1d1d1b] mt-0.5">
                      v_app {analysis.outAndBackSplit.outbound.meanVAppMs} m/s · {analysis.outAndBackSplit.outbound.meanSNetW > 0 ? "+" : ""}
                      {analysis.outAndBackSplit.outbound.meanSNetW}W
                    </div>
                  </div>
                  <div className="bg-[var(--grey-paper)] p-2">
                    <div className="font-bold text-[var(--cobalt)]">
                      BACK · {analysis.outAndBackSplit.returnLeg.dominantWind}
                    </div>
                    <div className="text-[10px] text-[#1d1d1b] mt-0.5">
                      v_app {analysis.outAndBackSplit.returnLeg.meanVAppMs} m/s · {analysis.outAndBackSplit.returnLeg.meanSNetW > 0 ? "+" : ""}
                      {analysis.outAndBackSplit.returnLeg.meanSNetW}W
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-[var(--black-ink)]">
          <div className="font-mono-tech text-[10px] font-bold uppercase text-[var(--grey-mid)] mb-1.5">
            Route Progression by Quarter
          </div>
          <div className="grid grid-cols-4 gap-1.5 font-mono-tech text-[11px] tabular-nums">
            {analysis.quarters.map((q) => (
              <div key={q.label} className="bg-[var(--grey-paper)] p-1.5">
                <div className="font-bold flex justify-between">
                  <span>{q.label}</span>
                  <span className="text-[var(--orange-safety)]">{q.meanWbgt}°</span>
                </div>
                <div className="text-[10px] text-[var(--grey-dark)]">
                  {q.meanSNet > 0 ? `+${q.meanSNet}W` : `${q.meanSNet}W`}
                </div>
              </div>
            ))}
          </div>
        </div>
      </article>

      {/* QUESTION 3: COULD YOU HAVE STARTED AT A BETTER TIME? */}
      <article className="col-span-12 bg-[var(--cream-tab)] text-[var(--black-ink)] p-6 flex flex-col justify-between">
        <div>
          <div className="font-mono-tech text-xs font-bold uppercase text-[var(--grey-dark)] border-b border-[var(--black-ink)] pb-2">
            03. Could You Have Started Better?
          </div>
          <h3 className="font-display text-lg font-extrabold uppercase mt-3 leading-snug">
            {analysis.timing.verdictTitle}
          </h3>
          <p className="text-xs leading-relaxed mt-2 text-[#1d1d1b]">
            {analysis.timing.verdictDetail}
          </p>

          <div className="mt-3.5 border-t border-b border-dashed border-[var(--black-ink)] py-2.5 grid grid-cols-2 gap-3 font-mono-tech text-xs tabular-nums">
            <div>
              <span className="block text-[10px] text-[var(--grey-dark)] uppercase">Selected Start</span>
              <strong>{formatHourClock(analysis.timing.currentHour)} {tzLabel}</strong>
              <span className="block text-[11px]">
                {analysis.timing.currentWbgt.toFixed(1)}°C · +{analysis.timing.currentDrift.toFixed(2)}°C/hr
              </span>
            </div>
            <div>
              <span className="block text-[10px] text-[var(--grey-dark)] uppercase">Best Window</span>
              <strong className="text-[var(--orange-safety)]">
                {formatHourClock(analysis.timing.bestDaylightHour)} {tzLabel}
              </strong>
              <span className="block text-[11px]">
                {analysis.timing.bestDaylightWbgt.toFixed(1)}°C · +{analysis.timing.bestDaylightDrift.toFixed(2)}°C/hr
              </span>
            </div>
          </div>

          {analysis.timing.saferPaceRow && analysis.timing.saferPaceDrift !== null && (
            <p className="text-xs leading-relaxed mt-2.5 text-[#1d1d1b]">
              Or keep <strong>{formatHourClock(startHour)} {tzLabel}</strong> and ease to{" "}
              <strong>{analysis.timing.saferPaceRow.label}</strong> to drop core drift to{" "}
              <strong>+{analysis.timing.saferPaceDrift.toFixed(2)}°C/hr</strong>.
            </p>
          )}
        </div>

        <div className="mt-4 flex flex-wrap gap-2">
          {!analysis.timing.alreadyOptimal && (
            <button
              type="button"
              onClick={() => onApplyStartHour(analysis.timing.bestDaylightHour)}
              className="border-[1.5px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] shadow-[3px_3px_0_var(--black-ink)] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase hover:bg-[var(--black-ink)] hover:text-[var(--orange-vivid)] transition-colors cursor-pointer whitespace-nowrap"
            >
              Simulate {formatHourClock(analysis.timing.bestDaylightHour)} {tzLabel}
            </button>
          )}
          {analysis.timing.saferPaceRow && (
            <button
              type="button"
              onClick={() => onApplySpeed(analysis.timing.saferPaceRow!.speed_ms)}
              className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase hover:bg-[var(--black-ink)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
            >
              Test {analysis.timing.saferPaceRow.label}
            </button>
          )}
        </div>
      </article>

      <div className="col-span-12 bg-[var(--orange-safety)] text-[var(--black-ink)] p-5 flex flex-col justify-between">
        <div>
          <div className="font-mono-tech text-xs font-bold uppercase border-b border-[var(--black-ink)] pb-2 flex justify-between">
            <span>Adaptive Action Plan</span>
          </div>

          <div className="mt-3 space-y-3">
            {analysis.recommendations.map((rec, idx) => (
              <div key={rec.title} className={idx > 0 ? "pt-2.5 border-t border-dashed border-[var(--black-ink)]" : ""}>
                <div className="font-display text-sm font-extrabold uppercase">{rec.title}</div>
                <p className="text-xs leading-relaxed mt-0.5">{rec.detail}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-[var(--black-ink)] flex justify-between items-center gap-2">
          <button
            type="button"
            onClick={onCalibrate}
            className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase hover:bg-[var(--black-ink)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
          >
            {calibration?.calibrated ? "Refresh Drift Calibration" : "Run Personal Calibration"}
          </button>
        </div>
      </div>
    </section>
  );
};
