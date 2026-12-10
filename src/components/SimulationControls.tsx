import React from "react";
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
  massKg: number;
  mode: DisciplineMode;
  useMetar: boolean;
  useDynamicPace: boolean;
  hasRecordedPace: boolean;
  recordedMeanSpeedMs: number;
  simData: SimulateResponse | null;
  onDateChange: (nextDateIso: string) => void;
  onRestoreOriginalDate: () => void;
  onStartHourChange: (hour: number) => void;
  onStartHourCommit: () => void;
  onTargetSpeedChange: (speedMs: number) => void;
  onTargetSpeedCommit: () => void;
  onMassKgChange: (massKg: number) => void;
  onMassKgCommit: () => void;
  onDynamicPaceChange: (enabled: boolean) => void;
  onMatchRecordedPace: () => void;
  onModeChange: (mode: DisciplineMode) => void;
  onMetarChange: (useMetar: boolean) => void;
  onRecalculate: () => void;
  onReset: () => void;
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
  massKg,
  mode,
  useMetar,
  useDynamicPace,
  hasRecordedPace,
  recordedMeanSpeedMs,
  simData,
  onDateChange,
  onRestoreOriginalDate,
  onStartHourChange,
  onStartHourCommit,
  onTargetSpeedChange,
  onTargetSpeedCommit,
  onMassKgChange,
  onMassKgCommit,
  onDynamicPaceChange,
  onMatchRecordedPace,
  onModeChange,
  onMetarChange,
  onRecalculate,
  onReset,
}) => {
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
      className="col-span-12 bg-[var(--grey-paper)] text-[var(--black-ink)] p-5 flex flex-col justify-between gap-4"
      aria-label="Simulation Parameters"
    >
      <div>
        <div className="font-display text-sm font-extrabold uppercase tracking-wide border-b border-[var(--black-ink)] pb-2 flex justify-between items-center">
          <span>What-If Simulator</span>
        </div>

        {/* ACTIVITY DATE (AUTO FROM GPX/STRAVA, HISTORICAL ERA5, OR 7-DAY FORECAST) */}
        <div className="mt-3 flex flex-col gap-1.5">
          <label className="font-mono-tech text-xs font-bold flex justify-between" htmlFor="activity-date">
            <span>ACTIVITY DATE ({tzLabel})</span>
            {isForecast ? (
              <span className="text-[11px] uppercase text-[var(--cobalt)] font-bold tabular-nums">
                Forecast (+{Math.abs(deltaDays)}d)
              </span>
            ) : dateSource === "file" ? (
              <span className="text-[11px] uppercase text-[var(--orange-safety)]">From GPX</span>
            ) : null}
          </label>
          <div className="flex flex-wrap gap-1.5 items-center">
            <input
              id="activity-date"
              type="date"
              value={dateIso}
              min="1980-01-01"
              max={maxForecastIso}
              onChange={(e) => {
                if (e.target.value) onDateChange(e.target.value);
              }}
              className="flex-1 min-w-[140px] border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] px-2.5 py-1.5 font-mono-tech text-xs font-bold"
            />
            <button
              type="button"
              disabled={!originalDateIso}
              onClick={onRestoreOriginalDate}
              title={
                originalDateIso
                  ? `Revert to original activity date (${originalDateIso})`
                  : "Active route has no embedded GPX activity date"
              }
              className={`border-[1.5px] border-[var(--black-ink)] px-2 py-1.5 font-mono-tech text-[11px] font-bold uppercase whitespace-nowrap shrink-0 ${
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
                  className={`border-[1.5px] border-[var(--black-ink)] px-2 py-1.5 font-mono-tech text-[11px] font-bold uppercase cursor-pointer whitespace-nowrap shrink-0 ${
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

        <div className="mt-3 flex flex-col gap-1.5">
          <label className="font-mono-tech text-xs font-bold flex justify-between" htmlFor="start-time">
            <span>START TIME</span>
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
            className="w-full accent-[var(--black-ink)] cursor-pointer"
          />
        </div>

        <div className="mt-3 flex flex-col gap-1.5">
          <div className="font-mono-tech text-xs font-bold flex justify-between items-center gap-2">
            <span>{mode === "running" ? "TARGET PACE" : "TARGET SPEED"}</span>
            <span className="tabular-nums">
              {formatPaceOrSpeed(targetSpeedMs, mode)}
              {useDynamicPace && hasRecordedPace && simData
                ? ` · ${simData.summary.pace_scale_factor.toFixed(2)}×`
                : ""}
            </span>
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
            className="w-full accent-[var(--black-ink)] cursor-pointer"
          />
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div className="grid grid-cols-2 flex-1 gap-[1px] bg-[var(--black-ink)] border border-[var(--black-ink)]">
              <button
                type="button"
                disabled={!hasRecordedPace}
                onClick={() => onDynamicPaceChange(true)}
                title={
                  hasRecordedPace
                    ? "Scale each 50m segment from actual recorded pace"
                    : "No recorded speed stream in activity"
                }
                className={`py-1.5 px-2 font-mono-tech text-[10px] font-bold uppercase whitespace-nowrap ${
                  !hasRecordedPace
                    ? "bg-[#d0d0cc] text-[var(--grey-mid)] cursor-not-allowed"
                    : useDynamicPace
                      ? "bg-[var(--black-ink)] text-[var(--orange-vivid)] cursor-pointer"
                      : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)] cursor-pointer"
                }`}
              >
                Dynamic (Real)
              </button>
              <button
                type="button"
                onClick={() => onDynamicPaceChange(false)}
                title="Failsafe: apply flat slider pace uniformly across all segments"
                className={`py-1.5 px-2 font-mono-tech text-[10px] font-bold uppercase cursor-pointer whitespace-nowrap ${
                  !useDynamicPace || !hasRecordedPace
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                    : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
                }`}
              >
                Fixed (Slider)
              </button>
            </div>
            {hasRecordedPace && Math.abs(targetSpeedMs - recordedMeanSpeedMs) > 0.08 && (
              <button
                type="button"
                onClick={onMatchRecordedPace}
                className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] px-2 py-1.5 font-mono-tech text-[10px] font-bold uppercase hover:bg-[var(--cream-tab)] cursor-pointer whitespace-nowrap shrink-0"
              >
                Sync {formatPaceOrSpeed(recordedMeanSpeedMs, mode)}
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 flex flex-col gap-1.5">
          <label className="font-mono-tech text-xs font-bold flex justify-between" htmlFor="athlete-mass">
            <span>ATHLETE BODY MASS</span>
            <span className="tabular-nums">{massKg} kg</span>
          </label>
          <input
            id="athlete-mass"
            type="range"
            min={40}
            max={140}
            step={1}
            value={massKg}
            onChange={(e) => onMassKgChange(Number(e.target.value))}
            onMouseUp={onMassKgCommit}
            onTouchEnd={onMassKgCommit}
            onKeyUp={onMassKgCommit}
            className="w-full accent-[var(--black-ink)] cursor-pointer"
          />
        </div>

        <div className="mt-3 flex flex-col gap-1.5">
          <div className="font-mono-tech text-xs font-bold">
            <span>DISCIPLINE</span>
          </div>
          <div className="grid grid-cols-2 gap-[1px] bg-[var(--black-ink)] border border-[var(--black-ink)]">
            <button
              type="button"
              onClick={() => onModeChange("running")}
              className={`py-2 px-3 font-mono-tech text-xs font-bold uppercase cursor-pointer whitespace-nowrap ${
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
              className={`py-2 px-3 font-mono-tech text-xs font-bold uppercase cursor-pointer whitespace-nowrap ${
                mode === "cycling"
                  ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                  : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
              }`}
            >
              Cycling
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-col gap-1.5">
          <div className="font-mono-tech text-xs font-bold">
            <span>WEATHER BASELINE</span>
          </div>
          <div className="grid grid-cols-2 gap-[1px] bg-[var(--black-ink)] border border-[var(--black-ink)]">
            <button
              type="button"
              onClick={() => onMetarChange(false)}
              className={`py-2 px-3 font-mono-tech text-xs font-bold uppercase cursor-pointer whitespace-nowrap ${
                !useMetar || isNonLiveDate
                  ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                  : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
              }`}
            >
              {isForecast ? "Open-Meteo Forecast" : "Open-Meteo ERA5"}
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
              className={`py-2 px-3 font-mono-tech text-xs font-bold uppercase whitespace-nowrap ${
                isNonLiveDate
                  ? "bg-[#d0d0cc] text-[var(--grey-mid)] cursor-not-allowed"
                  : useMetar
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)] cursor-pointer"
                    : "bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)] cursor-pointer"
              }`}
            >
              {isNonLiveDate ? "METAR (Live Only)" : "+ NOAA METAR"}
            </button>
          </div>
        </div>
      </div>

      <div className="border border-[var(--black-ink)] bg-[var(--white)] p-3 grid grid-cols-2 gap-3 font-mono-tech tabular-nums">
        <div>
          <span className="block text-[10px] text-[var(--grey-mid)] uppercase">Peak WBGT_eff</span>
          <strong className="text-lg font-extrabold">
            {summary ? `${summary.peak_wbgt_c.toFixed(1)} °C` : "-- °C"}
          </strong>
        </div>
        <div>
          <span className="block text-[10px] text-[var(--grey-mid)] uppercase">Mean Heat Storage</span>
          <strong className="text-lg font-extrabold">
            {summary
              ? `${summary.mean_s_net_w > 0 ? "+" : ""}${summary.mean_s_net_w.toFixed(0)} W`
              : "-- W"}
          </strong>
        </div>
        <div>
          <span className="block text-[10px] text-[var(--grey-mid)] uppercase">VPD Sweat Loss</span>
          <strong className="text-lg font-extrabold">
            {summary ? `${summary.mean_sweat_l_hr.toFixed(2)} L/hr` : "-- L/hr"}
          </strong>
        </div>
        <div>
          <span className="block text-[10px] text-[var(--grey-mid)] uppercase">Core Temp Drift</span>
          <strong className="text-lg font-extrabold">
            {summary ? `+${summary.mean_core_drift_c_hr.toFixed(2)} °C/hr` : "-- °C/hr"}
          </strong>
        </div>
      </div>

      <div className="flex gap-2 w-full">
        <button
          type="button"
          onClick={onRecalculate}
          className="flex-1 border-[1.5px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] shadow-[3px_3px_0_var(--black-ink)] px-4 py-2.5 font-mono-tech text-xs font-bold uppercase tracking-wide hover:bg-[var(--black-ink)] hover:text-[var(--orange-vivid)] transition-colors cursor-pointer whitespace-nowrap"
        >
          Recalculate Matrix
        </button>
        <button
          type="button"
          onClick={onReset}
          className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-4 py-2.5 font-mono-tech text-xs font-bold uppercase tracking-wide hover:bg-[var(--black-ink)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
        >
          Reset
        </button>
      </div>
    </section>
  );
};
