export interface UserTimeZoneInfo {
  timeZone: string;
  shortName: string;
  /** Offset in minutes east of UTC (e.g. PST = -480, Muscat = +240) */
  offsetMinutes: number;
  offsetHours: number;
}

export function getUserTimeZoneInfo(dateIso?: string): UserTimeZoneInfo {
  const timeZone =
    typeof Intl !== "undefined"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
      : "UTC";

  let refDate = new Date();
  if (dateIso && /^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
    const [y, m, d] = dateIso.split("-").map(Number);
    refDate = new Date(y, m - 1, d, 12, 0, 0, 0);
  }

  // getTimezoneOffset() returns minutes BEHIND UTC, so negate to get east-of-UTC offset
  const offsetMinutes = -refDate.getTimezoneOffset();
  const offsetHours = offsetMinutes / 60;

  let shortName = "";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "short",
    }).formatToParts(refDate);
    shortName = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    shortName = "";
  }

  if (!shortName || shortName.toUpperCase() === "UTC") {
    const sign = offsetHours >= 0 ? "+" : "-";
    const absH = Math.abs(offsetHours);
    shortName = `GMT${sign}${Number.isInteger(absH) ? absH : absH.toFixed(1)}`;
  }

  return {
    timeZone,
    shortName,
    offsetMinutes,
    offsetHours,
  };
}

export function getTodayLocalIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function daysOffsetLocalIso(offsetDays: number): string {
  const dt = new Date(Date.now() + offsetDays * 86400000);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function daysAgoLocalIso(days: number): string {
  return daysOffsetLocalIso(-days);
}

export function formatHourClock(hFloat: number): string {
  const wrapped = ((hFloat % 24) + 24) % 24;
  let hrs24 = Math.floor(wrapped);
  let mins = Math.round((wrapped - hrs24) * 60);
  if (mins === 60) {
    hrs24 = (hrs24 + 1) % 24;
    mins = 0;
  }
  const period = hrs24 >= 12 ? "PM" : "AM";
  const hrs12 = hrs24 % 12 === 0 ? 12 : hrs24 % 12;
  return `${hrs12}:${String(mins).padStart(2, "0")} ${period}`;
}

export function formatHourCompact12(hour: number): string {
  const hrs24 = ((Math.floor(hour) % 24) + 24) % 24;
  const period = hrs24 >= 12 ? "PM" : "AM";
  const hrs12 = hrs24 % 12 === 0 ? 12 : hrs24 % 12;
  return `${hrs12} ${period}`;
}
