import React, { useMemo } from "react";
import type { HourlyWeatherPoint, MatrixRow } from "../types/telemetry";
import { formatHourClock } from "../utils/timezone";

interface BetterStartTimesProps {
  rows: MatrixRow[];
  hourlyWeather: HourlyWeatherPoint[];
  tzLabel: string;
  startHour: number;
  targetSpeedMs: number;
  onSelectHour: (hour: number) => void;
}

interface StartWindowOption {
  hour: number;
  daypart: string;
  wbgtC: number;
  deltaC: number;
  airTempC: number | null;
  sunLabel: string;
  windMs: number | null;
}

const WAKING_DAYPART_WINDOWS: Array<{ label: string; hours: number[] }> = [
  { label: "Morning", hours: [7, 8, 9, 10] },
  { label: "Midday", hours: [11, 12, 13, 14, 15] },
  { label: "Late afternoon", hours: [16, 17, 18] },
  { label: "Evening", hours: [19, 20, 21] },
];

const EARLY_MORNING_HOURS = [5, 6];
const MIN_OPTION_GAP_HOURS = 3;

function describeSun(dni: number): string {
  if (dni < 25) return "No direct sun";
  if (dni < 260) return "Low sun";
  if (dni < 550) return "Moderate sun";
  return "Strong sun";
}

function interpolateHourly(arr: number[], hourFloat: number): number {
  if (arr.length === 0) return 0;
  const clamped = Math.max(0, Math.min(arr.length - 1, hourFloat));
  const lo = Math.floor(clamped);
  const hi = Math.min(arr.length - 1, lo + 1);
  const frac = clamped - lo;
  return arr[lo] + frac * (arr[hi] - arr[lo]);
}

export const BetterStartTimes: React.FC<BetterStartTimesProps> = ({
  rows,
  hourlyWeather,
  tzLabel,
  startHour,
  targetSpeedMs,
  onSelectHour,
}) => {
  const { currentWbgt, options, hasCoolerWakingOption } = useMemo(() => {
    if (rows.length === 0) {
      return {
        currentWbgt: null,
        options: [] as StartWindowOption[],
        hasCoolerWakingOption: false,
      };
    }

    // Match the pace row closest to the user's current target pace/speed
    let matchedRow = rows[0];
    let bestDiff = Math.abs(rows[0].speed_ms - targetSpeedMs);
    for (let i = 1; i < rows.length; i++) {
      const diff = Math.abs(rows[i].speed_ms - targetSpeedMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        matchedRow = rows[i];
      }
    }

    const wbgtByHour = matchedRow.wbgt_by_hour;
    const baseline = Number(interpolateHourly(wbgtByHour, startHour).toFixed(1));

    const buildOption = (hour: number, daypart: string): StartWindowOption => {
      const val = wbgtByHour[hour] ?? baseline;
      const hw = hourlyWeather[hour];
      return {
        hour,
        daypart,
        wbgtC: Number(val.toFixed(1)),
        deltaC: Number((val - baseline).toFixed(1)),
        airTempC: hw ? Math.round(hw.ta_c) : null,
        sunLabel: hw ? describeSun(hw.dni) : "",
        windMs: hw ? Number(hw.wind_speed_10m.toFixed(1)) : null,
      };
    };

    // 1. Pick the Early morning option (5:00 AM or 6:00 AM) first so waking options stay well separated from it
    let earlyHr: number | null = null;
    let earlyVal = Infinity;
    for (const h of EARLY_MORNING_HOURS) {
      if (Math.abs(h - startHour) < 1.25) continue;
      const val = wbgtByHour[h];
      if (val != null && Number.isFinite(val) && val < earlyVal) {
        earlyVal = val;
        earlyHr = h;
      }
    }
    if (earlyHr === null) {
      earlyHr = Math.abs(startHour - 5) < Math.abs(startHour - 6) ? 6 : 5;
    }
    const earlyOption = buildOption(earlyHr, "Early morning");

    // 2. Pick the coolest realistic waking hour (7:00 AM - 9:00 PM) per daypart,
    // strictly >= 3 hours away from the Early morning option and not overlapping current startHour
    const wakingBests: StartWindowOption[] = [];
    for (const win of WAKING_DAYPART_WINDOWS) {
      let bestHr: number | null = null;
      let bestVal = Infinity;
      for (const h of win.hours) {
        if (Math.abs(h - startHour) < 1.25) continue;
        if (Math.abs(h - earlyHr) < MIN_OPTION_GAP_HOURS) continue;
        const val = wbgtByHour[h];
        if (val != null && Number.isFinite(val) && val < bestVal) {
          bestVal = val;
          bestHr = h;
        }
      }
      if (bestHr !== null) {
        wakingBests.push(buildOption(bestHr, win.label));
      }
    }

    // Keep the top 2 waking options strictly >= 3 hours apart from each other too
    wakingBests.sort((a, b) => a.wbgtC - b.wbgtC || a.hour - b.hour);
    const chosenWaking: StartWindowOption[] = [];
    for (const cand of wakingBests) {
      if (chosenWaking.length >= 2) break;
      if (chosenWaking.some((c) => Math.abs(c.hour - cand.hour) < MIN_OPTION_GAP_HOURS)) continue;
      chosenWaking.push(cand);
    }

    // If daypart picks were too close, scan all individual waking hours still enforcing >= 3h separation
    if (chosenWaking.length < 2) {
      const allWaking = WAKING_DAYPART_WINDOWS.flatMap((w) =>
        w.hours.map((h) => ({ hour: h, daypart: w.label, val: wbgtByHour[h] }))
      )
        .filter(
          (item) =>
            item.val != null &&
            Number.isFinite(item.val) &&
            Math.abs(item.hour - startHour) >= 1.25 &&
            Math.abs(item.hour - earlyHr) >= MIN_OPTION_GAP_HOURS
        )
        .sort((a, b) => a.val - b.val || a.hour - b.hour);

      for (const cand of allWaking) {
        if (chosenWaking.length >= 2) break;
        if (chosenWaking.some((c) => Math.abs(c.hour - cand.hour) < MIN_OPTION_GAP_HOURS)) continue;
        chosenWaking.push(buildOption(cand.hour, cand.daypart));
      }
    }

    const finalOptions = [...chosenWaking, earlyOption];
    const anyCoolerWaking = chosenWaking.some((o) => o.deltaC <= -0.4);

    return {
      currentWbgt: baseline,
      options: finalOptions,
      hasCoolerWakingOption: anyCoolerWaking,
    };
  }, [rows, hourlyWeather, startHour, targetSpeedMs]);

  if (options.length === 0 || currentWbgt === null) {
    return null;
  }

  return (
    <section
      id="sec-better-times"
      className="col-span-12 bg-[var(--grey-paper)] text-[var(--black-ink)] px-6 py-7 sm:px-8 sm:py-8 font-mono-tech"
      aria-label="Better start times"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-b border-[var(--black-ink)] pb-3.5">
        <h2 className="font-display text-lg font-extrabold tracking-tight text-[var(--black-ink)]">
          Better start times
        </h2>
        <div className="text-xs text-[var(--grey-dark)] tabular-nums">
          Current start: <strong className="text-[var(--black-ink)]">{formatHourClock(startHour)}</strong>{" "}
          {tzLabel} · <strong className="text-[var(--black-ink)]">{currentWbgt.toFixed(1)} °C</strong>{" "}
          perceived
        </div>
      </div>

      <p className="mt-3 text-xs text-[var(--grey-dark)] leading-relaxed">
        {hasCoolerWakingOption
          ? "Two practical waking-hour alternatives (7:00 AM – 9:00 PM) plus an early morning option at your current pace. Select a time to preview."
          : "You already started near the coolest waking hour. Other waking windows plus an early morning option:"}
      </p>

      <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4">
        {options.map((opt, idx) => {
          const isBestWaking = idx === 0 && opt.deltaC <= -0.4;
          const isCooler = opt.deltaC <= -0.2;
          const isSimilar = Math.abs(opt.deltaC) < 0.2;
          const deltaText = isSimilar
            ? "Similar temp"
            : isCooler
              ? `${Math.abs(opt.deltaC).toFixed(1)} °C cooler`
              : `+${opt.deltaC.toFixed(1)} °C warmer`;

          const details = [
            opt.airTempC !== null ? `${opt.airTempC}°C air` : null,
            opt.sunLabel || null,
            opt.windMs !== null ? `${opt.windMs.toFixed(1)} m/s wind` : null,
          ]
            .filter(Boolean)
            .join(" · ");

          return (
            <button
              key={opt.hour}
              type="button"
              onClick={() => onSelectHour(opt.hour)}
              className="border border-[var(--black-ink)] bg-[var(--cream-tab)] hover:bg-[#dacb91] p-5 text-left flex flex-col justify-between gap-4 cursor-pointer transition-colors"
            >
              <div>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-xs text-[var(--grey-dark)]">
                    {opt.daypart}
                    {isBestWaking ? " · Best waking" : ""}
                  </span>
                  <span
                    className={`text-xs font-bold tabular-nums whitespace-nowrap ${
                      isCooler ? "text-[var(--orange-safety)]" : "text-[var(--grey-dark)]"
                    }`}
                  >
                    {deltaText}
                  </span>
                </div>

                <div className="mt-2.5 flex items-baseline justify-between gap-3">
                  <span className="text-2xl font-bold text-[var(--black-ink)] tabular-nums">
                    {formatHourClock(opt.hour)}
                  </span>
                  <span className="text-sm font-bold text-[var(--black-ink)] tabular-nums">
                    {opt.wbgtC.toFixed(1)} °C
                  </span>
                </div>
              </div>

              {details && (
                <div className="pt-3 border-t border-dashed border-[var(--black-ink)]/25 text-[11px] text-[var(--grey-dark)] tabular-nums">
                  {details}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
};
