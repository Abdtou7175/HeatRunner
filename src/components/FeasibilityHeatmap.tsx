import React from "react";
import type { CalibrationResult, MatrixMetric, MatrixRow } from "../types/telemetry";
import { formatHourClock, formatHourCompact12 } from "../utils/timezone";

interface FeasibilityHeatmapProps {
  rows: MatrixRow[];
  metric: MatrixMetric;
  tzLabel: string;
  startHour: number;
  targetSpeedMs: number;
  calibration: CalibrationResult | null;
  onMetricChange: (metric: MatrixMetric) => void;
  onSelectCell: (hour: number, speedMs: number) => void;
  onExportCsv: () => void;
}

function zoneClasses(val: number, metric: MatrixMetric): string {
  if (metric === "drift") {
    if (val < 0.4) return "bg-[#eaeae6] text-[var(--black-ink)]";
    if (val < 0.9) return "bg-[#e4daad] text-[var(--black-ink)]";
    if (val < 1.5) return "bg-[#f15007] text-[var(--black-ink)]";
    return "bg-[#1a1210] text-[#f8521e]";
  }
  if (val < 21) return "bg-[#eaeae6] text-[var(--black-ink)]";
  if (val < 26) return "bg-[#e4daad] text-[var(--black-ink)]";
  if (val < 30) return "bg-[#f15007] text-[var(--black-ink)]";
  return "bg-[#1a1210] text-[#f8521e]";
}

export const FeasibilityHeatmap: React.FC<FeasibilityHeatmapProps> = ({
  rows,
  metric,
  tzLabel,
  startHour,
  targetSpeedMs,
  calibration,
  onMetricChange,
  onSelectCell,
  onExportCsv,
}) => {
  return (
    <section
      id="sec-matrix"
      className="col-span-12 bg-[var(--grey-paper)] text-[var(--black-ink)] p-5"
      aria-label="24-Hour Start-Time by Pace Feasibility Matrix"
    >
      <div className="flex flex-wrap justify-between items-end gap-3 mb-3.5">
        <div>
          <h2 className="font-display text-xl font-extrabold uppercase tracking-tight">
            {metric === "wbgt"
              ? "24-Hour Start-Time × Target-Pace Heat Strain Grid (WBGT °C)"
              : "24-Hour Start-Time × Target-Pace Core Temp Drift Grid (°C/hr)"}
          </h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onMetricChange("wbgt")}
            className={`border-[1.5px] border-[var(--black-ink)] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase cursor-pointer whitespace-nowrap ${
              metric === "wbgt"
                ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
            }`}
          >
            Metric: WBGT (°C)
          </button>
          <button
            type="button"
            onClick={() => onMetricChange("drift")}
            className={`border-[1.5px] border-[var(--black-ink)] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase cursor-pointer whitespace-nowrap ${
              metric === "drift"
                ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
            }`}
          >
            Metric: Core Drift (°C/hr)
          </button>
          <button
            type="button"
            onClick={onExportCsv}
            className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase hover:bg-[var(--black-ink)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
          >
            Export Matrix CSV
          </button>
        </div>
      </div>

      <div className="overflow-x-auto border border-[var(--black-ink)] bg-[var(--black-ink)]">
        <div className="heatmap-matrix-grid font-mono-tech">
          <div className="bg-[var(--black-carbon)] text-[var(--grey-paper)] text-[11px] font-bold py-2 px-1 text-center">
            PACE \ HR
          </div>
          {Array.from({ length: 24 }, (_, h) => (
            <div
              key={h}
              className="bg-[var(--black-carbon)] text-[var(--grey-paper)] text-[10px] font-bold py-2 px-1 text-center whitespace-nowrap"
            >
              {formatHourCompact12(h)}
            </div>
          ))}

          {rows.map((row) => {
            const values = metric === "wbgt" ? row.wbgt_by_hour : row.drift_by_hour;
            return (
              <React.Fragment key={row.label}>
                <div className="bg-[var(--white)] text-[var(--black-ink)] text-[11px] font-bold px-2.5 py-2 flex items-center justify-between whitespace-nowrap">
                  <span>{row.label}</span>
                  <span className="text-[10px] text-[var(--grey-mid)]">{row.tag}</span>
                </div>
                {values.map((val, hr) => {
                  const isSelected =
                    Math.floor(startHour) === hr && Math.abs(targetSpeedMs - row.speed_ms) < 0.25;
                  return (
                    <button
                      type="button"
                      key={hr}
                      onClick={() => onSelectCell(hr, row.speed_ms)}
                      title={`Start ${formatHourClock(hr)} ${tzLabel} @ ${row.label} -> ${val}`}
                      className={`py-2 px-0.5 text-center text-[11px] font-bold cursor-pointer border-0 transition-all hover:outline hover:outline-2 hover:outline-[var(--black-ink)] hover:z-10 ${zoneClasses(
                        val,
                        metric
                      )} ${isSelected ? "outline outline-2 outline-[var(--cobalt)] z-20" : ""}`}
                    >
                      {metric === "wbgt" ? Math.round(val) : val.toFixed(1)}
                    </button>
                  );
                })}
              </React.Fragment>
            );
          })}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap justify-between items-center gap-3 font-mono-tech text-[11px]">
        <div className="flex flex-wrap gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 border border-[var(--black-ink)] bg-[#eaeae6] inline-block" />
            COMPENSABLE (&lt;21°C / &lt;0.4°C/h)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 border border-[var(--black-ink)] bg-[#e4daad] inline-block" />
            MODERATE DRIFT (21–25°C)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 border border-[var(--black-ink)] bg-[#f15007] inline-block" />
            HIGH STRAIN (26–29°C)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 border border-[var(--black-ink)] bg-[#1a1210] inline-block" />
            UNCOMPENSABLE (30°C+ / &gt;1.5°C/h)
          </span>
        </div>
        {calibration?.calibrated && (
          <span className="font-bold">
            PERSONAL THRESHOLD: {calibration.personal_wbgt_threshold_c}°C WBGT (EF DECAY {calibration.ef_decay_total_pct}%, R²={calibration.r2})
          </span>
        )}
      </div>
    </section>
  );
};
