import React, { useState } from "react";
import { ChevronDown, ChevronUp, SlidersHorizontal } from "lucide-react";
import type { DisciplineMode, SimulateResponse } from "../types/telemetry";
import {
  daysAgoLocalIso,
  daysOffsetLocalIso,
  formatHourClock,
  getTodayLocalIso,
} from "../utils/timezone";

interface SimulationControlsProps {
  dateIso: string;
  originalDateIso: string | null;
  dateSource: "file" | "manual" | "demo";
  tzLabel: string;
  startHour: number;
  targetSpeedMs: number;
  mode: DisciplineMode;
  hasRecordedPace: boolean;
  recordedMeanSpeedMs: number;
  simData: SimulateResponse | null;
  onDateChange: (nextDateIso: string) => void;
  onRestoreOriginalDate: () => void;
  onStartHourChange: (hour: number) => void;
  onStartHourCommit: () => void;
  onTargetSpeedChange: (speedMs: number) => void;
  onTargetSpeedCommit: () => void;
  onMatchRecordedPace: () => void;
}

export function formatPaceOrSpeed(speedMs: number, mode: DisciplineMode): string {
  if (mode === "cycling") {
    return `${(speedMs * 3.6).toFixed(1)} km/h`;
  }
  const secPerKm = Math.round(1000 / Math.max(speedMs, 0.5));
  const m = Math.floor(secPerKm / 60);
  const s = secPerKm % 60;
  return `${m}:${String(s).padStart(2, "0")} /km`;
}

export const SimulationControls: React.FC<SimulationControlsProps> = ({
  dateIso,
  originalDateIso,
  dateSource,
  tzLabel,
  startHour,
  targetSpeedMs,
  mode,
  hasRecordedPace,
  recordedMeanSpeedMs,
  simData,
  onDateChange,
  onRestoreOriginalDate,
  onStartHourChange,
  onStartHourCommit,
  onTargetSpeedChange,
  onTargetSpeedCommit,
  onMatchRecordedPace,
}) => {
  const [mobileExpanded, setMobileExpanded] = useState(false);

  const summary = simData?.summary;
  const paceSliderVal =
    mode === "running"
      ? Math.round(1000 / Math.max(targetSpeedMs, 0.5))
      : Math.round(targetSpeedMs * 3.6);
  const todayIso = getTodayLocalIso();
  const maxForecastIso = daysOffsetLocalIso(7);
  const deltaDays = Math.round(
    (Date.parse(`${todayIso}T00:00:00Z`) - Date.parse(`${dateIso}T00:00:00Z`)) / 86400000
  );
  const isForecast = deltaDays < 0;

  return (
    <section
      className="col-span-12 bg-[var(--surface-sub)] text-[var(--black-ink)] px-4 py-5 md:px-8 md:py-7 flex flex-col gap-6"
      aria-label="Simulation Parameters"
    >
      {/* Mobile-only compact unboxed summary strip + bordered expand toggle */}
      <div className="md:hidden flex flex-col gap-3">
        <div className="grid grid-cols-2 divide-x divide-[var(--black-ink)]/12 font-mono-tech tabular-nums">
          <div className="pr-4">
            <span className="block text-[11px] text-[var(--grey-mid)]">Peak perceived</span>
            <strong className="mt-1 block font-display text-2xl font-extrabold tracking-tight text-[var(--black-ink)] leading-none">
              {summary ? `${summary.peak_wbgt_c.toFixed(1)}°C` : "--°C"}
            </strong>
          </div>
          <div className="pl-4">
            <span className="block text-[11px] text-[var(--grey-mid)]">Peak air temp</span>
            <strong className="mt-1 block font-display text-2xl font-extrabold tracking-tight text-[var(--black-ink)] leading-none">
              {summary ? `${summary.ta_max_c.toFixed(1)}°C` : "--°C"}
            </strong>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setMobileExpanded((v) => !v)}
          aria-expanded={mobileExpanded}
          className="w-full min-h-[44px] border border-[var(--black-ink)]/25 bg-[var(--white)] hover:bg-[var(--cream-tab)] hover:border-[var(--black-ink)]/60 px-3.5 py-2.5 flex items-center justify-between gap-2 font-mono-tech text-xs cursor-pointer transition-colors"
        >
          <span className="flex items-center gap-2 min-w-0 truncate tabular-nums">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--orange-safety)] shrink-0" />
            <span className="font-bold text-[var(--black-ink)] truncate">
              {dateIso} · {formatHourClock(startHour)} · {formatPaceOrSpeed(targetSpeedMs, mode)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--orange-safety)] shrink-0 whitespace-nowrap">
            <span>{mobileExpanded ? "Done" : "Adjust"}</span>
            {mobileExpanded ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </span>
        </button>
      </div>

      {/* Parameter Controls (Always visible on desktop, collapsible on mobile) */}
      <div className={mobileExpanded ? "flex flex-col gap-6" : "hidden md:flex md:flex-col md:gap-6"}>
        {/* ACTIVITY DATE (AUTO FROM GPX/STRAVA, HISTORICAL ERA5, OR 7-DAY FORECAST) */}
        <div className="flex flex-col gap-2">
          <label className="font-mono-tech text-xs font-bold flex justify-between" htmlFor="activity-date">
            <span>Activity date ({tzLabel})</span>
            {isForecast ? (
              <span className="text-[11px] text-[var(--cobalt)] font-bold tabular-nums">
                Forecast (+{Math.abs(deltaDays)}d)
              </span>
            ) : dateSource === "file" ? (
              <span className="text-[11px] text-[var(--orange-safety)]">From activity</span>
            ) : null}
          </label>
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2.5 sm:items-center">
            <input
              id="activity-date"
              type="date"
              value={dateIso}
              min="1980-01-01"
              max={maxForecastIso}
              onChange={(e) => {
                if (e.target.value) onDateChange(e.target.value);
              }}
              className="w-full sm:w-auto sm:flex-1 sm:min-w-[160px] border border-[var(--input-border)] bg-[var(--white)] px-3 py-2 sm:py-1.5 font-mono-tech text-[16px] sm:text-xs font-bold focus:outline-none focus:border-[var(--orange-safety)]"
            />
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              <button
                type="button"
                disabled={!originalDateIso}
                onClick={onRestoreOriginalDate}
                title={
                  originalDateIso
                    ? `Revert to original activity date (${originalDateIso})`
                    : "Active route has no embedded activity date"
                }
                className={`min-h-[38px] sm:min-h-[32px] px-2.5 font-mono-tech text-[11px] font-bold whitespace-nowrap shrink-0 border transition-colors ${
                  !originalDateIso
                    ? "border-[var(--black-ink)]/12 bg-[var(--white)]/50 text-[var(--grey-mid)]/60 cursor-not-allowed"
                    : dateIso === originalDateIso
                      ? "border-[var(--ctrl-active-border)] bg-[var(--ctrl-active-bg)] text-[var(--ctrl-active-text)] cursor-pointer"
                      : "border-[var(--input-border)] bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)] hover:border-[var(--black-ink)]/45 cursor-pointer"
                }`}
              >
                Original
              </button>
              {[
                ["-7d", -7],
                ["Today", 0],
                ["+1d", 1],
                ["+3d", 3],
                ["+7d", 7],
              ].map(([label, offset]) => {
                const offsetNum = offset as number;
                const target =
                  offsetNum < 0 ? daysAgoLocalIso(-offsetNum) : daysOffsetLocalIso(offsetNum);
                const active = dateIso === target;
                return (
                  <button
                    key={label as string}
                    type="button"
                    onClick={() => onDateChange(target)}
                    className={`min-h-[38px] sm:min-h-[32px] px-2.5 font-mono-tech text-[11px] font-bold cursor-pointer whitespace-nowrap shrink-0 border transition-colors ${
                      active
                        ? offsetNum > 0
                          ? "border-[var(--cobalt)] bg-[var(--cobalt)] text-[var(--fixed-white)] dark:text-[var(--fixed-black)]"
                          : "border-[var(--ctrl-active-border)] bg-[var(--ctrl-active-bg)] text-[var(--ctrl-active-text)]"
                        : offsetNum > 0
                          ? "border-[var(--input-border)] bg-[var(--cream-tab)] text-[var(--black-ink)] hover:border-[var(--black-ink)]/45 hover:bg-[var(--white)]"
                          : "border-[var(--input-border)] bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)] hover:border-[var(--black-ink)]/45"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* SPACIOUS, DECLUTTERED START TIME & TARGET PACE / SPEED ROW */}
        <div className="pt-5 border-t border-[var(--black-ink)]/12 grid grid-cols-1 md:grid-cols-2 gap-6 md:gap-0">
          <div className="md:pr-8 flex flex-col gap-3">
            <div className="flex items-baseline justify-between gap-3">
              <label className="font-mono-tech text-xs font-bold text-[var(--grey-dark)]" htmlFor="start-time">
                Start time
              </label>
              <span className="font-mono-tech text-[11px] text-[var(--grey-mid)]">
                {tzLabel}
              </span>
            </div>
            <div className="font-display text-2xl sm:text-[28px] font-extrabold tracking-tight text-[var(--black-ink)] tabular-nums leading-none">
              {formatHourClock(startHour)}
            </div>
            <div className="flex flex-col gap-1.5">
              <input
                id="start-time"
                type="range"
                min={0}
                max={23.5}
                step={0.5}
                value={startHour}
                onChange={(e) => onStartHourChange(Number(e.target.value))}
                onMouseUp={onStartHourCommit}
                onTouchEnd={onStartHourCommit}
                onKeyUp={onStartHourCommit}
                className="w-full h-7 sm:h-5 accent-[var(--black-ink)] cursor-pointer"
              />
              <div className="flex justify-between font-mono-tech text-[10px] text-[var(--grey-mid)] tabular-nums">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>23:30</span>
              </div>
            </div>
          </div>

          <div className="pt-5 border-t border-[var(--black-ink)]/12 md:pt-0 md:border-t-0 md:border-l md:border-[var(--black-ink)]/12 md:pl-8 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 min-h-[22px]">
              <label className="font-mono-tech text-xs font-bold text-[var(--grey-dark)]" htmlFor="target-pace">
                {mode === "running" ? "Target pace" : "Target speed"}
              </label>
              {hasRecordedPace && Math.abs(targetSpeedMs - recordedMeanSpeedMs) > 0.08 ? (
                <button
                  type="button"
                  onClick={onMatchRecordedPace}
                  className="border border-[var(--orange-safety)]/60 bg-[var(--white)] hover:bg-[var(--orange-safety)] hover:text-[var(--fixed-black)] px-2 py-0.5 font-mono-tech text-[10px] font-bold text-[var(--orange-safety)] cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                >
                  Sync {formatPaceOrSpeed(recordedMeanSpeedMs, mode)}
                </button>
              ) : hasRecordedPace && simData ? (
                <span className="font-mono-tech text-[11px] text-[var(--grey-mid)] tabular-nums">
                  {simData.summary.pace_scale_factor.toFixed(2)}× recorded
                </span>
              ) : (
                <span className="font-mono-tech text-[11px] text-[var(--grey-mid)]">
                  {mode === "cycling" ? "Cycling" : "Running"}
                </span>
              )}
            </div>
            <div className="font-display text-2xl sm:text-[28px] font-extrabold tracking-tight text-[var(--black-ink)] tabular-nums leading-none">
              {formatPaceOrSpeed(targetSpeedMs, mode)}
            </div>
            <div className="flex flex-col gap-1.5">
              <input
                id="target-pace"
                type="range"
                min={mode === "running" ? 210 : 18}
                max={mode === "running" ? 420 : 45}
                step={mode === "running" ? 5 : 1}
                value={paceSliderVal}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  onTargetSpeedChange(mode === "running" ? 1000 / raw : raw / 3.6);
                }}
                onMouseUp={onTargetSpeedCommit}
                onTouchEnd={onTargetSpeedCommit}
                onKeyUp={onTargetSpeedCommit}
                className="w-full h-7 sm:h-5 accent-[var(--black-ink)] cursor-pointer"
              />
              <div className="flex justify-between font-mono-tech text-[10px] text-[var(--grey-mid)] tabular-nums">
                <span>{mode === "running" ? "3:30 /km" : "18 km/h"}</span>
                <span>{mode === "running" ? "7:00 /km" : "45 km/h"}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Desktop open KPI summary row */}
      <div className="hidden md:grid pt-5 border-t border-[var(--black-ink)]/12 grid-cols-2 divide-x divide-[var(--black-ink)]/12 font-mono-tech tabular-nums">
        <div className="pr-8 flex items-baseline justify-between gap-4">
          <strong className="font-display text-3xl font-extrabold tracking-tight text-[var(--black-ink)] leading-none">
            {summary ? `${summary.peak_wbgt_c.toFixed(1)}°C` : "--°C"}
          </strong>
          <span className="text-xs text-[var(--grey-mid)]">Peak perceived temp</span>
        </div>
        <div className="pl-8 flex items-baseline justify-between gap-4">
          <strong className="font-display text-3xl font-extrabold tracking-tight text-[var(--black-ink)] leading-none">
            {summary ? `${summary.ta_max_c.toFixed(1)}°C` : "--°C"}
          </strong>
          <span className="text-xs text-[var(--grey-mid)]">Peak air temp</span>
        </div>
      </div>
    </section>
  );
};
