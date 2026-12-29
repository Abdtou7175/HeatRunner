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
  tag: string;
  wbgtC: number;
  deltaC: number;
  airTempC: number | null;
  sunLabel: string;
  windMs: number | null;
}

const EVENING_WAKING_HOURS: Array<{ hour: number; label: string }> = [
  { hour: 16, label: "Late afternoon" },
  { hour: 17, label: "Late afternoon" },
  { hour: 18, label: "Evening" },
  { hour: 19, label: "Evening" },
  { hour: 20, label: "Evening" },
  { hour: 21, label: "Evening" },
];

const EARLY_MORNING_HOURS = [5, 6];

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
  const { currentWbgt, options } = useMemo(() => {
    if (rows.length === 0) {
      return {
        currentWbgt: null,
        options: [] as StartWindowOption[],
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

    const buildOption = (hour: number, daypart: string, tag: string): StartWindowOption => {
      const val = wbgtByHour[hour] ?? baseline;
      const hw = hourlyWeather[hour];
      return {
        hour,
        daypart,
        tag,
        wbgtC: Number(val.toFixed(1)),
        deltaC: Number((val - baseline).toFixed(1)),
        airTempC: hw ? Math.round(hw.ta_c) : null,
        sunLabel: hw ? describeSun(hw.dni) : "",
        windMs: hw ? Number(hw.wind_speed_10m.toFixed(1)) : null,
      };
    };

    // 1. Best waking evening option (4:00 PM - 9:00 PM, preferring coolest non-overlapping hour)
    let bestEve: { hour: number; label: string; val: number } | null = null;
    for (const item of EVENING_WAKING_HOURS) {
      if (Math.abs(item.hour - startHour) < 1.25) continue;
      const val = wbgtByHour[item.hour];
      if (val != null && Number.isFinite(val)) {
        if (!bestEve || val < bestEve.val) {
          bestEve = { hour: item.hour, label: item.label, val };
        }
      }
    }
    if (!bestEve) {
      const fallback = EVENING_WAKING_HOURS[EVENING_WAKING_HOURS.length - 1];
      bestEve = {
        hour: fallback.hour,
        label: fallback.label,
        val: wbgtByHour[fallback.hour] ?? baseline,
      };
    }
    const eveningOption = buildOption(bestEve.hour, bestEve.label, "Best waking");

    // 2. Best overall option (Early morning 5:00 AM / 6:00 AM)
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
    const earlyOption = buildOption(earlyHr, "Early morning", "Best overall");

    return {
      currentWbgt: baseline,
      options: [eveningOption, earlyOption],
    };
  }, [rows, hourlyWeather, startHour, targetSpeedMs]);

  if (options.length === 0 || currentWbgt === null) {
    return null;
  }

  return (
    <section
      id="sec-better-times"
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-4 py-6 sm:px-8 sm:py-7 font-mono-tech border-t border-[var(--black-ink)]/12"
      aria-label="Better start times"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-[var(--black-ink)]/15 pb-3">
        <h2 className="font-display text-xl font-extrabold tracking-tight text-[var(--black-ink)]">
          Better start times
        </h2>
        <span className="text-xs text-[var(--grey-mid)] tabular-nums">
          Current <strong className="text-[var(--black-ink)]">{formatHourClock(startHour)}</strong>{" "}
          {tzLabel} · <strong className="text-[var(--black-ink)]">{currentWbgt.toFixed(1)}°C</strong>
        </span>
      </div>

      <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-3.5 sm:gap-4">
        {options.map((opt) => {
          const isCooler = opt.deltaC <= -0.2;
          const isSimilar = Math.abs(opt.deltaC) < 0.2;
          const deltaText = isSimilar
            ? "Similar temp"
            : isCooler
              ? `${Math.abs(opt.deltaC).toFixed(1)}°C cooler`
              : `+${opt.deltaC.toFixed(1)}°C warmer`;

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
              className="group w-full border border-[var(--black-ink)]/25 bg-[var(--cream-tab)]/75 hover:bg-[var(--cream-tab)] hover:border-[var(--black-ink)]/65 p-4 sm:p-5 text-left flex flex-col justify-between gap-3 cursor-pointer transition-colors"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[13px] sm:text-xs text-[var(--grey-dark)]/80">
                  {opt.daypart} · {opt.tag}
                </span>
                <span
                  className={`text-xs font-bold tabular-nums whitespace-nowrap ${
                    isCooler ? "text-[var(--orange-safety)]" : "text-[var(--grey-dark)]"
                  }`}
                >
                  {deltaText}
                </span>
              </div>

              <div className="flex items-baseline justify-between gap-3">
                <span className="font-display text-4xl font-extrabold tracking-tight text-[var(--black-ink)] tabular-nums leading-none">
                  {formatHourClock(opt.hour)}
                </span>
                <span className="text-xl sm:text-lg font-bold text-[var(--black-ink)] tabular-nums">
                  {opt.wbgtC.toFixed(1)}°C
                </span>
              </div>

              <div className="pt-2.5 border-t border-[var(--black-ink)]/15 flex items-center justify-between gap-2 text-xs sm:text-[11px] text-[var(--grey-dark)]/80 tabular-nums">
                <span>{details}</span>
                <span className="sm:hidden text-sm font-bold text-[var(--black-ink)] shrink-0" aria-hidden="true">
                  →
                </span>
                <span className="hidden sm:inline-block border border-[var(--input-border)] bg-[var(--surface-sub)] px-2.5 py-1 text-[11px] font-bold text-[var(--black-ink)] group-hover:bg-[var(--ctrl-active-bg)] group-hover:text-[var(--ctrl-active-text)] group-hover:border-[var(--ctrl-active-border)] shrink-0 whitespace-nowrap transition-colors">
                  Preview →
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
