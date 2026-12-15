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
  useMetar: boolean;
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
  onModeChange: (mode: DisciplineMode) => void;
  onMetarChange: (useMetar: boolean) => void;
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
  useMetar,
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
  onModeChange,
  onMetarChange,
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
  const isNonLiveDate = Math.abs(deltaDays) > 1;

  return (
    <section
      className="col-span-12 bg-[var(--grey-paper)] text-[var(--black-ink)] p-3.5 md:p-5 flex flex-col gap-3 md:gap-4"
      aria-label="Simulation Parameters"
    >
      {/* Mobile-only compact summary strip + expand toggle (keeps controls 1 tap away without eating screen height) */}
      <div className="md:hidden flex flex-col gap-2.5">
        <div className="border border-[var(--black-ink)] bg-[var(--white)] px-3.5 py-3 grid grid-cols-2 divide-x divide-dashed divide-[var(--grey-paper)] font-mono-tech tabular-nums">
          <div className="pr-3">
            <span className="block text-[11px] font-medium text-[var(--grey-mid)]">
              Peak perceived
            </span>
            <strong className="mt-0.5 block text-lg font-bold text-[var(--black-ink)]">
              {summary ? `${summary.peak_wbgt_c.toFixed(1)} °C` : "-- °C"}
            </strong>
          </div>
          <div className="pl-3">
            <span className="block text-[11px] font-medium text-[var(--grey-mid)]">
              Peak air temp
            </span>
            <strong className="mt-0.5 block text-lg font-bold text-[var(--black-ink)]">
              {summary ? `${summary.ta_max_c.toFixed(1)} °C` : "-- °C"}
            </strong>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setMobileExpanded((v) => !v)}
          aria-expanded={mobileExpanded}
          className="w-full min-h-[44px] border border-[var(--black-ink)] bg-[var(--white)] hover:bg-[var(--cream-tab)] px-3.5 py-2 flex items-center justify-between gap-2 font-mono-tech text-xs cursor-pointer"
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
      <div className={mobileExpanded ? "block" : "hidden md:block"}>
        {/* ACTIVITY DATE (AUTO FROM GPX/STRAVA, HISTORICAL ERA5, OR 7-DAY FORECAST) */}
        <div className="flex flex-col gap-1.5">
          <label className="font-mono-tech text-xs font-bold flex justify-between" htmlFor="activity-date">
            <span>Activity date ({tzLabel})</span>
            {isForecast ? (
              <span className="text-[11px] text-[var(--cobalt)] font-bold tabular-nums">
                Forecast (+{Math.abs(deltaDays)}d)
              </span>
            ) : dateSource === "file" ? (
              <span className="text-[11px] text-[var(--orange-safety)]">From GPX</span>
            ) : null}
          </label>
          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-1.5 sm:items-center">
            <input
              id="activity-date"
              type="date"
              value={dateIso}
              min="1980-01-01"
              max={maxForecastIso}
              onChange={(e) => {
                if (e.target.value) onDateChange(e.target.value);
              }}
              className="w-full sm:w-auto sm:flex-1 sm:min-w-[140px] border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] px-2.5 py-2 sm:py-1.5 font-mono-tech text-[16px] sm:text-xs font-bold"
            />
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              <button
                type="button"
                disabled={!originalDateIso}
                onClick={onRestoreOriginalDate}
                title={
                  originalDateIso
                    ? `Revert to original activity date (${originalDateIso})`
                    : "Active route has no embedded GPX activity date"
                }
                className={`border-[1.5px] border-[var(--black-ink)] px-2.5 sm:px-2 py-2 sm:py-1.5 font-mono-tech text-[11px] font-bold whitespace-nowrap shrink-0 ${
                  !originalDateIso
                    ? "bg-[#d0d0cc] text-[var(--grey-mid)] cursor-not-allowed"
                    : dateIso === originalDateIso
                      ? "bg-[var(--black-ink)] text-[var(--orange-vivid)] cursor-pointer"
                      : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)] cursor-pointer"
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
                    className={`border-[1.5px] border-[var(--black-ink)] px-2.5 sm:px-2 py-2 sm:py-1.5 font-mono-tech text-[11px] font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                      active
                        ? offsetNum > 0
                          ? "bg-[var(--cobalt)] text-[var(--white)]"
                          : "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                        : offsetNum > 0
                          ? "bg-[var(--cream-tab)] text-[var(--black-ink)] hover:bg-[var(--white)]"
                          : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-col gap-1.5">
          <label className="font-mono-tech text-xs font-bold flex justify-between" htmlFor="start-time">
            <span>Start time</span>
            <span className="tabular-nums">
              {formatHourClock(startHour)} {tzLabel}
            </span>
          </label>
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
            className="w-full h-7 sm:h-auto accent-[var(--black-ink)] cursor-pointer"
          />
        </div>

        <div className="mt-3 flex flex-col gap-1.5">
          <div className="font-mono-tech text-xs font-bold flex justify-between items-center gap-2">
            <span>{mode === "running" ? "Target pace" : "Target speed"}</span>
            <div className="flex items-center gap-2 tabular-nums">
              {hasRecordedPace && Math.abs(targetSpeedMs - recordedMeanSpeedMs) > 0.08 && (
                <button
                  type="button"
                  onClick={onMatchRecordedPace}
                  className="border border-[var(--black-ink)] bg-[var(--white)] px-2 py-0.5 font-mono-tech text-[10px] font-bold hover:bg-[var(--cream-tab)] cursor-pointer whitespace-nowrap shrink-0"
                >
                  Sync {formatPaceOrSpeed(recordedMeanSpeedMs, mode)}
                </button>
              )}
              <span>
                {formatPaceOrSpeed(targetSpeedMs, mode)}
                {hasRecordedPace && simData
                  ? ` · ${simData.summary.pace_scale_factor.toFixed(2)}×`
                  : ""}
              </span>
            </div>
          </div>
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
            className="w-full h-7 sm:h-auto accent-[var(--black-ink)] cursor-pointer"
          />
        </div>

        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <div className="font-mono-tech text-xs font-bold">
              <span>Discipline</span>
            </div>
            <div className="grid grid-cols-2 gap-[1px] bg-[var(--black-ink)] border border-[var(--black-ink)]">
              <button
                type="button"
                onClick={() => onModeChange("running")}
                className={`py-2.5 sm:py-2 px-3 font-mono-tech text-xs font-bold cursor-pointer whitespace-nowrap ${
                  mode === "running"
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                    : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                }`}
              >
                Running
              </button>
              <button
                type="button"
                onClick={() => onModeChange("cycling")}
                className={`py-2.5 sm:py-2 px-3 font-mono-tech text-xs font-bold cursor-pointer whitespace-nowrap ${
                  mode === "cycling"
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                    : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                }`}
              >
                Cycling
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="font-mono-tech text-xs font-bold">
              <span>Weather baseline</span>
            </div>
            <div className="grid grid-cols-2 gap-[1px] bg-[var(--black-ink)] border border-[var(--black-ink)]">
              <button
                type="button"
                onClick={() => onMetarChange(false)}
                className={`py-2.5 sm:py-2 px-2 sm:px-3 font-mono-tech text-[11px] sm:text-xs font-bold cursor-pointer whitespace-nowrap ${
                  !useMetar || isNonLiveDate
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                    : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                }`}
              >
                <span className="sm:hidden">{isForecast ? "Forecast" : "ERA5"}</span>
                <span className="hidden sm:inline">
                  {isForecast ? "Open-Meteo Forecast" : "Open-Meteo ERA5"}
                </span>
              </button>
              <button
                type="button"
                disabled={isNonLiveDate}
                onClick={() => onMetarChange(true)}
                title={
                  isNonLiveDate
                    ? "Live airport METAR only applies to today's simulations"
                    : "Blend live NOAA Aviation Weather METAR temp, wind & pressure"
                }
                className={`py-2.5 sm:py-2 px-2 sm:px-3 font-mono-tech text-[11px] sm:text-xs font-bold whitespace-nowrap ${
                  isNonLiveDate
                    ? "bg-[#d0d0cc] text-[var(--grey-mid)] cursor-not-allowed"
                    : useMetar
                      ? "bg-[var(--black-ink)] text-[var(--orange-vivid)] cursor-pointer"
                      : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)] cursor-pointer"
                }`}
              >
                <span className="sm:hidden">{isNonLiveDate ? "METAR (Today)" : "+ METAR"}</span>
                <span className="hidden sm:inline">
                  {isNonLiveDate ? "METAR (Live Only)" : "+ NOAA METAR"}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Desktop KPI summary bar */}
      <div className="hidden md:grid border border-[var(--black-ink)] bg-[var(--white)] px-8 py-6 grid-cols-2 gap-6 divide-x divide-dashed divide-[var(--grey-paper)] font-mono-tech tabular-nums">
        <div>
          <span className="block text-xs font-medium text-[var(--grey-mid)]">Peak perceived temp</span>
          <strong className="mt-1 block text-xl font-bold text-[var(--black-ink)]">
            {summary ? `${summary.peak_wbgt_c.toFixed(1)} °C` : "-- °C"}
          </strong>
        </div>
        <div className="pl-6">
          <span className="block text-xs font-medium text-[var(--grey-mid)]">Peak air temp</span>
          <strong className="mt-1 block text-xl font-bold text-[var(--black-ink)]">
            {summary ? `${summary.ta_max_c.toFixed(1)} °C` : "-- °C"}
          </strong>
        </div>
      </div>
    </section>
  );
};
