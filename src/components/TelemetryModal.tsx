import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, CheckCircle2, Heart, LogOut, Mountain, RefreshCw, Search, X } from "lucide-react";
import { useIsMobile } from "../hooks/useIsMobile";
import type {
  BenchmarkReport,
  CalibrationResult,
  EnrichResponse,
  RouteSegment,
  SimulatedSegment,
} from "../types/telemetry";
import { buildPolylineSvg } from "../utils/polyline";
import { formatHourClock } from "../utils/timezone";

export interface StravaActivitySummary {
  id: number;
  name: string;
  type: string;
  distance_km: number;
  moving_time_s: number;
  start_date: string;
  has_gps: boolean;
  average_heartrate: number | null;
  summary_polyline?: string | null;
  total_elevation_gain_m?: number | null;
  average_speed_ms?: number | null;
}

export type ModalState =
  | { type: "closed" }
  | { type: "benchmarks"; data: BenchmarkReport }
  | { type: "calibration"; data: CalibrationResult }
  | { type: "meteo"; enrich: EnrichResponse | null }
  | { type: "schema"; segments: RouteSegment[]; simSegments?: SimulatedSegment[] }
  | { type: "apis" }
  | {
      type: "strava";
      oauthConfigured: boolean;
      connected: boolean;
      loading?: boolean;
      redirectUri: string;
      callbackDomain: string;
      athleteName: string | null;
      activities: StravaActivitySummary[];
    }
  | { type: "error"; title: string; message: string };

interface TelemetryModalProps {
  modal: ModalState;
  stravaAvatarUrl?: string | null;
  onStravaAvatarError?: () => void;
  onClose: () => void;
  onConnectStrava: () => void;
  onRefreshStrava: () => void;
  onDisconnectStrava: () => void;
  onPullStravaStream: (activityId: string) => void;
}

function formatStravaDate(iso: string, compact = false): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso.slice(0, 10);
  const d = new Date(parsed);
  if (compact) {
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      ...(sameYear ? {} : { year: "2-digit" }),
    });
  }
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "--";
  const hrs = Math.floor(sec / 3600);
  const mins = Math.round((sec % 3600) / 60);
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function isCyclingType(rawType: string): boolean {
  const t = rawType.toLowerCase();
  return t.includes("ride") || t.includes("cycling") || t.includes("bike");
}

function getSportGroup(rawType: string): string {
  const t = rawType.toLowerCase();
  if (t.includes("run") || t.includes("jog")) return "Run";
  if (isCyclingType(rawType)) return "Ride";
  if (t.includes("walk")) return "Walk";
  if (t.includes("hike")) return "Hike";
  if (t.includes("trail")) return "Run";
  return rawType.replace(/([a-z])([A-Z])/g, "$1 $2");
}

function getSportNoun(rawType: string): string {
  const t = rawType.toLowerCase();
  if (t.includes("run")) return "Run";
  if (isCyclingType(rawType)) return "Ride";
  if (t.includes("hike")) return "Hike";
  if (t.includes("walk")) return "Walk";
  return "Activity";
}

function parseLocalCalendarDate(iso: string): Date | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (m) {
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  const d = new Date(parsed);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * Produces a date-specific label strictly for the single most recent activity
 * (e.g., "Today's Run", "Yesterday's Run", "Monday's Ride", or "Dec 14 Run").
 */
function formatLatestActivityLabel(iso: string, sportType: string): string {
  const noun = getSportNoun(sportType);
  const actDay = parseLocalCalendarDate(iso);
  if (!actDay) return `Latest ${noun}`;

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round((today.getTime() - actDay.getTime()) / (24 * 60 * 60 * 1000));

  if (diffDays === 0) return `Today's ${noun}`;
  if (diffDays === 1) return `Yesterday's ${noun}`;
  if (diffDays >= 2 && diffDays <= 6) {
    const weekday = actDay.toLocaleDateString(undefined, { weekday: "long" });
    return `${weekday}'s ${noun}`;
  }
  const shortDate = actDay.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${shortDate} ${noun}`;
}

function formatActivityPaceOrSpeed(a: StravaActivitySummary): string | null {
  const speedMs =
    a.average_speed_ms && a.average_speed_ms > 0
      ? a.average_speed_ms
      : a.distance_km > 0 && a.moving_time_s > 0
        ? (a.distance_km * 1000) / a.moving_time_s
        : 0;
  if (!Number.isFinite(speedMs) || speedMs <= 0.4) return null;
  if (isCyclingType(a.type)) {
    return `${(speedMs * 3.6).toFixed(1)} km/h`;
  }
  const secPerKm = Math.round(1000 / speedMs);
  if (!Number.isFinite(secPerKm) || secPerKm <= 60 || secPerKm > 1800) return null;
  const mm = Math.floor(secPerKm / 60);
  const ss = String(secPerKm % 60).padStart(2, "0");
  return `${mm}:${ss} /km`;
}

interface RouteMiniMapProps {
  polyline?: string | null;
  hasGps: boolean;
  featured?: boolean;
}

const RouteMiniMap: React.FC<RouteMiniMapProps> = ({ polyline, hasGps, featured = false }) => {
  const w = featured ? 128 : 104;
  const h = featured ? 92 : 76;
  const geom = useMemo(
    () => buildPolylineSvg(polyline, w, h, featured ? 11 : 9),
    [polyline, w, h, featured]
  );

  return (
    <div
      className={`relative shrink-0 bg-[#101215] border border-[var(--black-ink)] overflow-hidden flex items-center justify-center ${
        featured
          ? "w-[96px] h-[74px] sm:w-[128px] sm:h-[92px]"
          : "w-[82px] h-[64px] sm:w-[104px] sm:h-[76px]"
      }`}
      aria-hidden="true"
    >
      {/* Subtle blueprint grid lines */}
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="absolute inset-0 w-full h-full pointer-events-none"
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <pattern
            id={`miniGrid-${featured ? "lg" : "sm"}`}
            width="16"
            height="16"
            patternUnits="userSpaceOnUse"
          >
            <path d="M 16 0 L 0 0 0 16" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width={w} height={h} fill={`url(#miniGrid-${featured ? "lg" : "sm"})`} />
        {geom && (
          <>
            <path
              d={geom.pathD}
              fill="none"
              stroke="rgba(248,82,30,0.28)"
              strokeWidth={featured ? 6 : 5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d={geom.pathD}
              fill="none"
              stroke="#f8521e"
              strokeWidth={featured ? 2.6 : 2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx={geom.startX} cy={geom.startY} r={featured ? 3.2 : 2.6} fill="#ffffff" stroke="#101215" strokeWidth="1" />
            <circle cx={geom.endX} cy={geom.endY} r={featured ? 3.2 : 2.6} fill="#f8521e" stroke="#ffffff" strokeWidth="1" />
          </>
        )}
      </svg>

      {!geom && (
        <span className="relative z-10 font-mono-tech text-[9px] font-bold uppercase tracking-wider text-white/40 text-center px-1 leading-tight">
          {hasGps ? "GPS" : "No GPS"}
        </span>
      )}
    </div>
  );
};

interface StravaActivityCardProps {
  activity: StravaActivitySummary;
  isLatest: boolean;
  latestLabel?: string | null;
  compactDate?: boolean;
  onMouseDown?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onSelect: () => void;
}

const StravaActivityCard: React.FC<StravaActivityCardProps> = ({
  activity,
  isLatest,
  latestLabel,
  compactDate = false,
  onMouseDown,
  onSelect,
}) => {
  const paceOrSpeed = formatActivityPaceOrSpeed(activity);
  const dateText = activity.start_date ? formatStravaDate(activity.start_date, compactDate) : "";
  const sportLabel = getSportGroup(activity.type);
  const hasDistance = activity.distance_km > 0;
  const distMain = hasDistance ? activity.distance_km.toFixed(activity.distance_km >= 100 ? 0 : 1) : "--";

  return (
    <button
      type="button"
      disabled={!activity.has_gps}
      onMouseDown={onMouseDown}
      onClick={() => {
        if (!activity.has_gps) return;
        onSelect();
      }}
      title={
        activity.has_gps
          ? `Load ${activity.name} onto HeatRunner`
          : "Indoor or manual activity without GPS data"
      }
      className={`group w-full text-left flex flex-col cursor-pointer transition-all disabled:opacity-55 disabled:cursor-not-allowed ${
        isLatest
          ? "bg-[var(--surface-card-hi)] border-2 border-[var(--panel-border)] shadow-[4px_4px_0_var(--orange-safety)] hover:shadow-[6px_6px_0_var(--orange-safety)] hover:-translate-y-0.5 active:translate-y-0"
          : "bg-[var(--white)] border border-[var(--panel-border)] hover:border-[var(--orange-safety)] hover:bg-[var(--surface-card-hi)] hover:shadow-[3px_3px_0_var(--orange-safety)] active:bg-[var(--cream-tab)]"
      }`}
    >
      {isLatest && latestLabel && (
        <div className="w-full bg-[var(--black-carbon)] text-[var(--fixed-white)] px-3 py-1.5 flex items-center justify-between gap-2 font-mono-tech">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--orange-vivid)]">
            {latestLabel}
          </span>
          <span className="text-[10px] text-white/70 tabular-nums">
            {dateText}
          </span>
        </div>
      )}

      <div className={`flex items-center gap-3 sm:gap-4 ${isLatest ? "p-3 sm:p-4" : "p-2.5 sm:p-3.5"}`}>
        <RouteMiniMap
          polyline={activity.summary_polyline}
          hasGps={activity.has_gps}
          featured={isLatest}
        />

        <div className="min-w-0 flex-1 flex flex-col gap-1.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 mb-0.5">
                <span className="font-mono-tech text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 bg-[var(--grey-paper)] text-[var(--black-ink)] border border-[var(--black-ink)]/20 shrink-0">
                  {sportLabel}
                </span>
                {!isLatest && dateText && (
                  <span className="font-mono-tech text-[11px] font-medium text-[var(--grey-dark)] tabular-nums truncate">
                    {dateText}
                  </span>
                )}
              </div>
              <div
                className={`font-mono-tech font-bold text-[var(--black-ink)] truncate leading-snug ${
                  isLatest ? "text-[14px] sm:text-[15px]" : "text-[13px] sm:text-[14px]"
                }`}
              >
                {activity.name}
              </div>
            </div>

            {/* Bold prominent distance readout */}
            <div className="shrink-0 text-right tabular-nums leading-none">
              <div
                className={`font-mono-tech font-black tracking-tight text-[var(--black-ink)] ${
                  isLatest ? "text-[22px] sm:text-[26px]" : "text-[19px] sm:text-[22px]"
                }`}
              >
                {distMain}
              </div>
              <div className="font-mono-tech text-[10px] font-bold uppercase text-[var(--grey-dark)] mt-0.5">
                km
              </div>
            </div>
          </div>

          {/* Readable secondary telemetry row + interactive CTA */}
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--black-ink)]/10">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono-tech text-[11px] sm:text-[12px] text-[var(--grey-dark)] tabular-nums">
              {paceOrSpeed && (
                <span className="font-bold text-[var(--black-ink)]">{paceOrSpeed}</span>
              )}
              <span>{formatDuration(activity.moving_time_s)}</span>
              {activity.average_heartrate != null && (
                <span className="inline-flex items-center gap-1">
                  <Heart className="w-3 h-3 text-[#e11d48] shrink-0" strokeWidth={2.2} />
                  {activity.average_heartrate}
                </span>
              )}
              {activity.total_elevation_gain_m != null && activity.total_elevation_gain_m >= 5 && (
                <span className="inline-flex items-center gap-0.5">
                  <Mountain className="w-3 h-3 text-[var(--grey-dark)] shrink-0" strokeWidth={2.2} />
                  +{activity.total_elevation_gain_m}m
                </span>
              )}
            </div>

            <span
              className={`shrink-0 inline-flex items-center gap-1 font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-wide px-2 py-1 border transition-colors ${
                activity.has_gps
                  ? isLatest
                    ? "border-[var(--panel-border)] bg-[var(--orange-safety)] text-[var(--fixed-black)] group-hover:bg-[var(--ctrl-active-bg)] group-hover:text-[var(--orange-vivid)]"
                    : "border-[var(--input-border)] bg-[var(--grey-paper)] text-[var(--black-ink)] group-hover:border-[var(--orange-safety)] group-hover:bg-[var(--orange-safety)] group-hover:text-[var(--fixed-black)]"
                  : "border-[var(--grey-mid)] bg-[var(--grey-paper)] text-[var(--grey-mid)]"
              }`}
            >
              <span>{activity.has_gps ? "Load" : "No GPS"}</span>
              {activity.has_gps && <ArrowUpRight className="w-3 h-3 shrink-0" strokeWidth={2.5} />}
            </span>
          </div>
        </div>
      </div>
    </button>
  );
};

export const TelemetryModal: React.FC<TelemetryModalProps> = ({
  modal,
  stravaAvatarUrl,
  onStravaAvatarError,
  onClose,
  onConnectStrava,
  onRefreshStrava,
  onDisconnectStrava,
  onPullStravaStream,
}) => {
  const isMobile = useIsMobile();
  const [stravaSearch, setStravaSearch] = useState("");
  const [sportFilter, setSportFilter] = useState<string>("All");
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [viewportBox, setViewportBox] = useState<{ top: number; height: number } | null>(null);

  useEffect(() => {
    if (modal.type !== "strava") {
      setStravaSearch("");
      setSportFilter("All");
      setSearchFocused(false);
    }
  }, [modal.type]);

  // Lock background scroll & track visualViewport on mobile so soft keyboard never hides the Strava search/list
  useEffect(() => {
    if (modal.type === "closed") {
      setViewportBox(null);
      return;
    }

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const updateViewport = () => {
      if (!isMobile) {
        setViewportBox(null);
        return;
      }
      const vv = window.visualViewport;
      if (vv) {
        setViewportBox({
          top: Math.max(0, Math.round(vv.offsetTop)),
          height: Math.max(220, Math.round(vv.height)),
        });
      } else {
        setViewportBox({ top: 0, height: window.innerHeight });
      }
    };

    updateViewport();
    const vv = window.visualViewport;
    vv?.addEventListener("resize", updateViewport);
    vv?.addEventListener("scroll", updateViewport);
    window.addEventListener("resize", updateViewport);

    return () => {
      document.body.style.overflow = prevOverflow;
      vv?.removeEventListener("resize", updateViewport);
      vv?.removeEventListener("scroll", updateViewport);
      window.removeEventListener("resize", updateViewport);
    };
  }, [modal.type, isMobile]);

  const stravaActivities = modal.type === "strava" ? modal.activities : [];

  // Identify strictly the single newest activity across the entire unfiltered list
  const latestActivityId = stravaActivities.length > 0 ? stravaActivities[0].id : null;
  const latestActivityLabel = useMemo(() => {
    const first = stravaActivities[0];
    if (!first) return null;
    return formatLatestActivityLabel(first.start_date, first.type);
  }, [stravaActivities]);

  const availableSportGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of stravaActivities) {
      const grp = getSportGroup(a.type);
      counts.set(grp, (counts.get(grp) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name);
  }, [stravaActivities]);

  const filteredStravaActivities = useMemo(() => {
    const raw = stravaSearch.trim().toLowerCase();
    const tokens = raw ? raw.split(/\s+/).filter(Boolean) : [];
    return stravaActivities.filter((a) => {
      if (sportFilter !== "All" && getSportGroup(a.type) !== sportFilter) {
        return false;
      }
      if (tokens.length === 0) return true;
      const datePretty = a.start_date ? formatStravaDate(a.start_date).toLowerCase() : "";
      const dateIso = a.start_date ? a.start_date.slice(0, 10).toLowerCase() : "";
      const latestHint = a.id === latestActivityId && latestActivityLabel ? latestActivityLabel.toLowerCase() : "";
      const haystack = `${a.name} ${a.type} ${getSportGroup(a.type)} ${datePretty} ${dateIso} ${latestHint} ${a.distance_km.toFixed(1)}km ${a.distance_km.toFixed(1)} km`.toLowerCase();
      return tokens.every((t) => haystack.includes(t));
    });
  }, [stravaActivities, stravaSearch, sportFilter, latestActivityId, latestActivityLabel]);

  if (modal.type === "closed") return null;

  const titleMap: Record<Exclude<ModalState["type"], "closed">, string> = {
    benchmarks: "NOAA / ISO 7243 Reference Verification",
    calibration: "Empirical Cardiac Drift Regression (GAP / HR)",
    meteo: "24-Hour Meteorological, Humidity & Solar Profile",
    schema: "50-Meter Micro-Segment Biophysical Telemetry",
    apis: "Stateless Telemetry API & External Sources",
    strava: "Strava Activities",
    error: modal.type === "error" ? modal.title : "Notice",
  };

  // Mobile-exclusive full-viewport keyboard-aware Strava picker
  if (isMobile && modal.type === "strava") {
    return (
      <div
        className="fixed inset-x-0 z-50 bg-[var(--grey-paper)] flex flex-col overflow-hidden"
        style={
          viewportBox
            ? { top: `${viewportBox.top}px`, height: `${viewportBox.height}px` }
            : { top: 0, height: "100dvh" }
        }
        role="dialog"
        aria-modal="true"
        aria-label="Strava Activities"
      >
        {/* Pinned compact top bar */}
        <div className="shrink-0 bg-[var(--black-carbon)] text-[var(--fixed-white)] border-b border-[var(--panel-border)] px-3 py-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {modal.connected && !searchFocused && stravaAvatarUrl && (
              <img
                src={stravaAvatarUrl}
                alt={modal.athleteName ? `${modal.athleteName} Strava avatar` : "Strava avatar"}
                referrerPolicy="no-referrer"
                onError={onStravaAvatarError}
                className="w-8 h-8 rounded-full object-cover shrink-0 border border-[var(--orange-safety)] bg-[var(--fixed-white)]"
              />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-mono-tech text-sm font-bold leading-tight truncate">
                Strava Activities
              </div>
              {modal.connected && !searchFocused && (
                <div className="font-mono-tech text-[10px] text-[var(--fixed-paper)]/70 truncate mt-0.5">
                  {modal.athleteName || "Strava Athlete"}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {modal.connected && (
              <>
                <button
                  type="button"
                  onClick={onRefreshStrava}
                  disabled={Boolean(modal.loading)}
                  aria-label="Refresh Strava activities"
                  title="Refresh activities"
                  className="inline-flex items-center justify-center w-9 h-9 border border-[var(--grey-mid)] bg-[var(--fixed-black)] text-[var(--fixed-paper)] active:bg-[var(--orange-safety)] active:text-[var(--fixed-black)] disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${modal.loading ? "animate-spin" : ""}`} />
                </button>
                <button
                  type="button"
                  onClick={onDisconnectStrava}
                  aria-label="Disconnect Strava"
                  title="Disconnect Strava"
                  className="inline-flex items-center justify-center w-9 h-9 border border-[var(--grey-mid)] bg-[var(--fixed-black)] text-[var(--fixed-paper)] active:bg-[var(--orange-safety)] active:text-[var(--fixed-black)] cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Strava menu"
              className="inline-flex items-center justify-center w-9 h-9 border border-[var(--orange-safety)] bg-[var(--orange-safety)] text-[var(--fixed-black)] font-bold cursor-pointer"
            >
              <X className="w-4 h-4" strokeWidth={2.5} />
            </button>
          </div>
        </div>

        {/* Body */}
        {modal.connected ? (
          modal.loading ? (
            <div className="flex-1 flex items-center justify-center p-6 text-center font-mono-tech text-xs text-[var(--grey-dark)]">
              Loading your last 12 months of Strava activities...
            </div>
          ) : modal.activities.length === 0 ? (
            <div className="flex-1 flex items-center justify-center p-6 text-center font-mono-tech text-xs text-[var(--grey-dark)]">
              No recent activities found on this Strava account.
            </div>
          ) : (
            <>
              {/* Pinned search bar — stays visible right above results even with keyboard open */}
              <div className="shrink-0 bg-[var(--grey-paper)] border-b border-[var(--panel-border)] px-3 py-2 flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                  <div className="relative flex-1 flex items-center">
                    <Search
                      className="w-4 h-4 text-[var(--grey-mid)] absolute left-2.5 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      ref={searchInputRef}
                      type="text"
                      inputMode="search"
                      enterKeyHint="search"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      value={stravaSearch}
                      onFocus={() => setSearchFocused(true)}
                      onBlur={() => setSearchFocused(false)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          searchInputRef.current?.blur();
                        }
                      }}
                      onChange={(e) => setStravaSearch(e.target.value)}
                      placeholder="Search run, ride, date..."
                      aria-label="Search Strava activities"
                      className="w-full h-10 border border-[var(--input-border)] bg-[var(--white)] pl-8 pr-16 font-mono-tech text-[16px] text-[var(--black-ink)] placeholder:text-[var(--grey-mid)] focus:outline-none focus:border-[var(--orange-safety)]"
                    />
                    <div className="absolute right-1.5 flex items-center gap-1">
                      {searchFocused && (
                        <span className="font-mono-tech text-[10px] font-bold text-[var(--grey-dark)] tabular-nums px-1 pointer-events-none">
                          {filteredStravaActivities.length}
                        </span>
                      )}
                      {stravaSearch && (
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setStravaSearch("");
                            searchInputRef.current?.focus();
                          }}
                          aria-label="Clear activity search"
                          className="inline-flex items-center justify-center w-7 h-7 text-[var(--black-ink)] bg-[var(--grey-paper)] border border-[var(--black-ink)]/30 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  {searchFocused && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        searchInputRef.current?.blur();
                        setSearchFocused(false);
                      }}
                      className="shrink-0 h-10 px-3 border border-[var(--ctrl-active-border)] bg-[var(--ctrl-active-bg)] text-[var(--orange-vivid)] font-mono-tech text-xs font-bold cursor-pointer"
                    >
                      Done
                    </button>
                  )}
                </div>

                {availableSportGroups.length > 1 && !searchFocused && (
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
                    {["All", ...availableSportGroups].map((grp) => (
                      <button
                        key={grp}
                        type="button"
                        onClick={() => setSportFilter(grp)}
                        className={`shrink-0 border px-2.5 py-1 font-mono-tech text-[11px] font-bold cursor-pointer transition-colors ${
                          sportFilter === grp
                            ? "border-[var(--ctrl-active-border)] bg-[var(--ctrl-active-bg)] text-[var(--orange-vivid)]"
                            : "border-[var(--input-border)] bg-[var(--white)] text-[var(--black-ink)]"
                        }`}
                      >
                        {grp}
                      </button>
                    ))}
                  </div>
                )}

                {!searchFocused && (
                  <div className="flex items-center justify-between gap-2 font-mono-tech text-[11px] text-[var(--grey-dark)] tabular-nums">
                    <span>
                      {stravaSearch.trim() || sportFilter !== "All"
                        ? `${filteredStravaActivities.length} of ${modal.activities.length} matching`
                        : `${modal.activities.length} activities (last 12 mo)`}
                    </span>
                    {(stravaSearch.trim() || sportFilter !== "All") && (
                      <button
                        type="button"
                        onClick={() => {
                          setStravaSearch("");
                          setSportFilter("All");
                        }}
                        className="underline font-bold text-[var(--black-ink)] cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Single flex-1 scroll list of interactive route cards */}
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-[var(--grey-paper)] p-3 space-y-2.5 pb-safe">
                {filteredStravaActivities.length === 0 ? (
                  <div className="bg-[var(--white)] border border-[var(--black-ink)] p-6 text-center font-mono-tech text-xs text-[var(--grey-dark)] space-y-2.5">
                    <p>No activities match your current filter.</p>
                    <button
                      type="button"
                      onClick={() => {
                        setStravaSearch("");
                        setSportFilter("All");
                      }}
                      className="border border-[var(--black-ink)] bg-[var(--grey-paper)] px-3.5 py-2 text-xs font-bold text-[var(--black-ink)] cursor-pointer"
                    >
                      Reset filters
                    </button>
                  </div>
                ) : (
                  filteredStravaActivities.map((a) => {
                    const isLatest = a.id === latestActivityId;
                    return (
                      <StravaActivityCard
                        key={a.id}
                        activity={a}
                        isLatest={isLatest}
                        latestLabel={isLatest ? latestActivityLabel : null}
                        compactDate
                        onMouseDown={(e) => {
                          if (searchFocused) e.preventDefault();
                        }}
                        onSelect={() => {
                          searchInputRef.current?.blur();
                          onPullStravaStream(String(a.id));
                        }}
                      />
                    );
                  })
                )}
              </div>
            </>
          )
        ) : modal.oauthConfigured ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-4">
            <p className="font-mono-tech text-xs text-[var(--black-ink)] max-w-xs leading-relaxed">
              Sign in with Strava to automatically fetch your recent runs and rides.
            </p>
            <button
              type="button"
              onClick={onConnectStrava}
              className="min-h-[44px] border border-[var(--panel-border)] bg-[var(--orange-safety)] text-[var(--fixed-black)] shadow-[3px_3px_0_var(--page-frame)] px-5 py-2.5 font-mono-tech text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              Connect Strava
            </button>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-4 font-mono-tech text-xs space-y-3">
            <div className="bg-[var(--white)] border border-[var(--black-ink)] p-4 space-y-2.5">
              <div className="font-bold text-[var(--black-ink)]">
                Strava OAuth Not Configured Yet
              </div>
              <p className="text-[var(--grey-dark)] leading-relaxed">
                Add <code>STRAVA_CLIENT_ID</code> and <code>STRAVA_CLIENT_SECRET</code> in{" "}
                <strong>Settings &gt; Secrets</strong>, and set your Strava app&apos;s{" "}
                <strong>Authorization Callback Domain</strong> to:
              </p>
              <div className="break-all bg-[var(--grey-paper)] border border-[var(--black-ink)]/30 px-2.5 py-2 font-bold select-all">
                {typeof window !== "undefined" ? window.location.host : modal.callbackDomain}
              </div>
              <p className="text-[11px] text-[var(--grey-mid)]">
                Callback URL:{" "}
                <code className="break-all">
                  {typeof window !== "undefined"
                    ? `${window.location.origin}/auth/callback`
                    : modal.redirectUri}
                </code>
              </p>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 bg-[#040301]/80 z-50 flex items-end sm:items-center justify-center p-0 sm:p-5"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`bg-[var(--surface-sub)] border-t-2 sm:border-2 border-[var(--panel-border)] sm:shadow-[8px_8px_0_var(--orange-safety)] w-full px-4 pt-3 pb-5 sm:p-6 max-h-[90dvh] sm:max-h-[90vh] overflow-y-auto pb-safe ${
          modal.type === "strava" ? "max-w-4xl" : "max-w-2xl"
        }`}
      >
        <div className="sticky top-0 z-10 -mx-4 px-4 sm:mx-0 sm:px-0 bg-[var(--surface-sub)] flex justify-between items-center gap-3 border-b border-[var(--panel-border)] pb-2.5 mb-3.5 sm:mb-4">
          <strong className="font-mono-tech text-sm truncate">{titleMap[modal.type]}</strong>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 min-h-[38px] sm:min-h-0 border border-[var(--input-border)] bg-[var(--white)] px-3.5 py-1.5 font-mono-tech text-xs font-bold hover:bg-[var(--ctrl-active-bg)] hover:text-[var(--ctrl-active-text)] hover:border-[var(--ctrl-active-border)] cursor-pointer"
          >
            Close
          </button>
        </div>

        {modal.type === "benchmarks" && (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono-tech text-xs bg-[var(--white)] border border-[var(--panel-border)] p-3">
              <div>
                <span className="block text-[10px] text-[var(--grey-mid)]">Standard</span>
                <strong>ISO 7243 / NOAA</strong>
              </div>
              <div>
                <span className="block text-[10px] text-[var(--grey-mid)]">Max delta</span>
                <strong>±{modal.data.verified_max_error_c}°C</strong>
              </div>
              <div>
                <span className="block text-[10px] text-[var(--grey-mid)]">300-seg latency</span>
                <strong>{modal.data.measured_300_seg_latency_ms} ms</strong>
              </div>
              <div>
                <span className="block text-[10px] text-[var(--grey-mid)]">Suite status</span>
                <strong className={modal.data.all_passed ? "text-emerald-700" : "text-red-700"}>
                  {modal.data.all_passed ? "All passed" : "Failed"}
                </strong>
              </div>
            </div>

            <div className="overflow-x-auto border border-[var(--panel-border)]">
              <table className="w-full text-left font-mono-tech text-xs bg-[var(--white)]">
                <thead className="bg-[var(--black-carbon)] text-[var(--fixed-paper)]">
                  <tr>
                    <th className="p-2">Scenario</th>
                    <th className="p-2">Ref WBGT</th>
                    <th className="p-2">Solver</th>
                    <th className="p-2">|Δ|</th>
                    <th className="p-2">Pass</th>
                  </tr>
                </thead>
                <tbody>
                  {modal.data.cases.map((c) => (
                    <tr key={c.label} className="border-t border-[var(--grey-paper)]">
                      <td className="p-2">{c.label}</td>
                      <td className="p-2">{c.ref_wbgt_c}°C</td>
                      <td className="p-2">{c.vec_wbgt_c}°C</td>
                      <td className="p-2">{c.abs_err_c}°C</td>
                      <td className="p-2 font-bold">{c.passed ? "Pass" : "Fail"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="font-mono-tech text-xs flex gap-4">
              <span>Dead-zone buoyancy floor: {modal.data.deadzone_check_passed ? "Pass" : "Fail"}</span>
              <span>Minetti level baseline (3.60 J/kg/m): {modal.data.minetti_check_passed ? "Pass" : "Fail"}</span>
            </div>
          </div>
        )}

        {modal.type === "calibration" && (
          <div className="space-y-3 text-sm">
            {!modal.data.calibrated ? (
              <p className="bg-[var(--white)] border border-[var(--panel-border)] p-3 font-mono-tech text-xs">
                {modal.data.reason}
              </p>
            ) : (
              <>
                <p className="text-xs leading-relaxed">
                  Regressed Efficiency Factor decay (Minetti Grade-Adjusted Speed / Heart Rate) against
                  segment-level <strong>perceived temperature</strong> across{" "}
                  <strong>{modal.data.segments_analyzed}</strong> micro-segments.
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono-tech text-xs bg-[var(--white)] border border-[var(--panel-border)] p-3">
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">Baseline EF</span>
                    <strong>{modal.data.baseline_ef}</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">Final EF</span>
                    <strong>{modal.data.final_ef}</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">EF decay</span>
                    <strong>{modal.data.ef_decay_total_pct}%</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">Personal threshold</span>
                    <strong className="text-[var(--orange-safety)]">
                      {modal.data.personal_wbgt_threshold_c} °C WBGT
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">WBGT slope</span>
                    <strong>{modal.data.wbgt_sensitivity_pct_per_c} %/°C</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">Model fit R²</span>
                    <strong>{modal.data.r2}</strong>
                  </div>
                </div>

                {modal.data.points && modal.data.points.length > 2 && (
                  <div className="bg-[var(--black-carbon)] p-3 border border-[var(--panel-border)]">
                    <div className="font-mono-tech text-[11px] text-[var(--fixed-paper)] mb-2">
                      Observed EF Decay (%) vs. Segment Index
                    </div>
                    <svg viewBox="0 0 460 130" className="w-full h-32">
                      <line x1="25" y1="10" x2="25" y2="115" stroke="#6a6c6f" strokeWidth="1" />
                      <line x1="25" y1="65" x2="450" y2="65" stroke="#252525" strokeDasharray="3 3" />
                      {modal.data.points.map((pt, i, arr) => {
                        const x = 25 + (i / Math.max(1, arr.length - 1)) * 420;
                        const yObs = Math.max(10, Math.min(115, 65 - pt.ef_decay_pct * 3));
                        return <circle key={pt.idx} cx={x} cy={yObs} r="3" fill="#f8521e" />;
                      })}
                      <polyline
                        fill="none"
                        stroke="#e4daad"
                        strokeWidth="1.5"
                        points={modal.data.points
                          .map((pt, i, arr) => {
                            const x = 25 + (i / Math.max(1, arr.length - 1)) * 420;
                            const yPred = Math.max(10, Math.min(115, 65 - pt.predicted_decay_pct * 3));
                            return `${x},${yPred}`;
                          })
                          .join(" ")}
                      />
                    </svg>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {modal.type === "meteo" && (
          <div className="space-y-3 text-xs">
            <div className="font-mono-tech bg-[var(--white)] border border-[var(--panel-border)] p-3 flex flex-wrap justify-between gap-2">
              <span>
                Source: <strong>{modal.enrich?.sources.weather ?? "Loading..."}</strong>
              </span>
              <span>
                METAR:{" "}
                <strong>
                  {modal.enrich?.sources.metar
                    ? `${modal.enrich.sources.metar.icao} · ${modal.enrich.sources.metar.rawOb}`
                    : "Not applied"}
                </strong>
              </span>
            </div>
            <div className="overflow-x-auto border border-[var(--panel-border)] max-h-80">
              <table className="w-full text-left font-mono-tech text-[11px] bg-[var(--white)] tabular-nums">
                <thead className="bg-[var(--black-carbon)] text-[var(--fixed-paper)] sticky top-0">
                  <tr>
                    <th className="p-2">Hour</th>
                    <th className="p-2">Air T_a</th>
                    <th className="p-2">Dew T_d</th>
                    <th className="p-2">RH %</th>
                    <th className="p-2">VPD</th>
                    <th className="p-2">Wind 10m</th>
                    <th className="p-2">DNI</th>
                    <th className="p-2">DHI</th>
                    <th className="p-2">Pres</th>
                  </tr>
                </thead>
                <tbody>
                  {(modal.enrich?.hourly_weather ?? []).map((h) => {
                    const es = Math.exp((17.625 * h.ta_c) / (243.04 + h.ta_c));
                    const ea = Math.exp((17.625 * h.td_c) / (243.04 + h.td_c));
                    const rh = Math.min(100, Math.max(1, Math.round((100 * ea) / es)));
                    return (
                      <tr key={h.hour} className="border-t border-[var(--grey-paper)]">
                        <td className="p-1.5 font-bold whitespace-nowrap">{formatHourClock(h.hour)}</td>
                        <td className="p-1.5">{h.ta_c.toFixed(1)}°C</td>
                        <td className="p-1.5">{h.td_c.toFixed(1)}°C</td>
                        <td className="p-1.5">{rh}%</td>
                        <td className="p-1.5">{h.vpd_kpa.toFixed(2)} kPa</td>
                        <td className="p-1.5">
                          {h.wind_speed_10m.toFixed(1)} m/s @ {Math.round(h.wind_dir_10m)}°
                        </td>
                        <td className="p-1.5">{Math.round(h.dni)}</td>
                        <td className="p-1.5">{Math.round(h.dhi)}</td>
                        <td className="p-1.5">{Math.round(h.p_mb)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {modal.type === "schema" && (
          <div className="space-y-3 text-xs">
            {modal.simSegments && modal.simSegments.length > 0 ? (
              <div className="overflow-x-auto border border-[var(--panel-border)] max-h-80">
                <table className="w-full text-left font-mono-tech text-[11px] bg-[var(--white)] tabular-nums">
                  <thead className="bg-[var(--black-carbon)] text-[var(--fixed-paper)] sticky top-0">
                    <tr>
                      <th className="p-2">Seg</th>
                      <th className="p-2">Surface</th>
                      <th className="p-2">Ele</th>
                      <th className="p-2">T_a / RH</th>
                      <th className="p-2">v_app</th>
                      <th className="p-2">T_nw / T_g</th>
                      <th className="p-2">Perceived</th>
                      <th className="p-2">Sweat</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modal.simSegments.filter((_, i) => i % 5 === 0).map((seg) => (
                      <tr key={seg.idx} className="border-t border-[var(--grey-paper)]">
                        <td className="p-1.5 font-bold">#{seg.idx}</td>
                        <td className="p-1.5 capitalize">{seg.surface}</td>
                        <td className="p-1.5">{seg.ele.toFixed(0)}m</td>
                        <td className="p-1.5">
                          {seg.ta_c}° / {seg.rh_pct}%
                        </td>
                        <td className="p-1.5">
                          {seg.v_app_ms} {seg.deadzone ? "DZ" : ""}
                        </td>
                        <td className="p-1.5">
                          {seg.tnw_c}° / {seg.tg_c}°
                        </td>
                        <td className="p-1.5 font-bold text-[var(--orange-safety)]">{seg.wbgt_eff}°C</td>
                        <td className="p-1.5">{seg.sweat_l_hr} L/h</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <pre className="bg-[var(--black-carbon)] text-[var(--fixed-paper)] p-3 font-mono-tech text-xs overflow-x-auto max-h-72">
                {JSON.stringify(modal.segments.slice(0, 3), null, 2)}
              </pre>
            )}
          </div>
        )}

        {modal.type === "apis" && (
          <pre className="bg-[var(--black-carbon)] text-[var(--fixed-paper)] p-3 font-mono-tech text-xs overflow-x-auto leading-relaxed">
{`GET  /api/demo-route         Preloaded 12.4km 50m-sliced loop
POST /api/enrich             Open-Meteo ERA5/Forecast + 90m DEM + OSM Overpass + NOAA METAR (15m TTL)
POST /api/simulate           Vectorized Liljegren WBGT + 2D Apparent Wind + Minetti/Gagge + 24h Matrix
POST /api/calibrate          Empirical GAP/HR Efficiency Factor decay regression
GET  /api/benchmarks         Live Liljegren (2008) & ISO 7243 ±0.2°C verification
GET  /api/auth/strava/url    Strava OAuth v3 popup URL (in-memory session)`}
          </pre>
        )}

        {modal.type === "strava" && (
          <div className="space-y-3 text-xs">
            {modal.connected ? (
              <div className="space-y-3">
                <div className="bg-[var(--white)] border border-[var(--panel-border)] px-3 py-2.5 sm:px-3.5 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {stravaAvatarUrl ? (
                      <img
                        src={stravaAvatarUrl}
                        alt={modal.athleteName ? `${modal.athleteName} Strava avatar` : "Strava avatar"}
                        referrerPolicy="no-referrer"
                        onError={onStravaAvatarError}
                        className="w-9 h-9 rounded-full object-cover shrink-0 border-2 border-[var(--black-ink)] bg-[var(--grey-paper)]"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded-full shrink-0 border-2 border-[var(--black-ink)] bg-[var(--black-ink)] flex items-center justify-center">
                        <CheckCircle2 className="w-5 h-5 text-[#4ade80]" strokeWidth={2.35} />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="font-mono-tech text-[10px] uppercase tracking-wider text-[var(--grey-dark)] leading-tight">
                        Connected to Strava
                      </div>
                      <div className="font-mono-tech text-xs font-bold text-[var(--black-ink)] truncate leading-tight mt-0.5">
                        {modal.athleteName || "Strava Athlete"}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onRefreshStrava}
                      disabled={Boolean(modal.loading)}
                      className="min-h-[36px] sm:min-h-0 border border-[var(--input-border)] bg-[var(--grey-paper)] text-[var(--black-ink)] px-3 py-1.5 sm:px-2.5 sm:py-1 font-mono-tech text-xs sm:text-[11px] font-bold hover:bg-[var(--ctrl-active-bg)] hover:text-[var(--ctrl-active-text)] hover:border-[var(--ctrl-active-border)] disabled:opacity-50 cursor-pointer"
                    >
                      Refresh
                    </button>
                    <button
                      type="button"
                      onClick={onDisconnectStrava}
                      className="min-h-[36px] sm:min-h-0 border border-[var(--input-border)] bg-[var(--white)] text-[var(--grey-dark)] px-3 py-1.5 sm:px-2.5 sm:py-1 font-mono-tech text-xs sm:text-[11px] font-bold hover:bg-[var(--ctrl-active-bg)] hover:text-[var(--ctrl-active-text)] hover:border-[var(--ctrl-active-border)] cursor-pointer"
                    >
                      Disconnect
                    </button>
                  </div>
                </div>

                {modal.loading ? (
                  <div className="bg-[var(--white)] border border-[var(--panel-border)] p-6 text-center font-mono-tech text-xs text-[var(--grey-dark)]">
                    Loading your last 12 months of Strava activities...
                  </div>
                ) : modal.activities.length === 0 ? (
                  <div className="bg-[var(--white)] border border-[var(--panel-border)] p-5 text-center font-mono-tech text-xs text-[var(--grey-dark)]">
                    No recent activities found on this Strava account.
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="relative flex-1 min-w-[220px] flex items-center">
                          <Search
                            className="w-4 h-4 text-[var(--grey-dark)] absolute left-3 pointer-events-none"
                            aria-hidden="true"
                          />
                          <input
                            type="text"
                            value={stravaSearch}
                            onChange={(e) => setStravaSearch(e.target.value)}
                            placeholder="Search name, sport, or date..."
                            aria-label="Search Strava activities"
                            className="w-full border border-[var(--input-border)] bg-[var(--white)] pl-9 pr-9 py-2.5 sm:py-2 font-mono-tech text-[16px] sm:text-[13px] text-[var(--black-ink)] placeholder:text-[var(--grey-mid)] focus:outline-none focus:border-[var(--orange-safety)]"
                          />
                          {stravaSearch && (
                            <button
                              type="button"
                              onClick={() => setStravaSearch("")}
                              aria-label="Clear activity search"
                              className="absolute right-2 inline-flex items-center justify-center w-7 h-7 sm:w-5 sm:h-5 text-[var(--grey-dark)] hover:text-[var(--black-ink)] cursor-pointer"
                            >
                              <X className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                            </button>
                          )}
                        </div>

                        {availableSportGroups.length > 1 && (
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {["All", ...availableSportGroups].map((grp) => (
                              <button
                                key={grp}
                                type="button"
                                onClick={() => setSportFilter(grp)}
                                className={`border-[1.5px] px-3 py-1.5 font-mono-tech text-[11px] font-bold cursor-pointer transition-colors ${
                                  sportFilter === grp
                                    ? "border-[var(--ctrl-active-border)] bg-[var(--ctrl-active-bg)] text-[var(--orange-vivid)]"
                                    : "border-[var(--input-border)] bg-[var(--white)] text-[var(--black-ink)] hover:border-[var(--black-ink)]/45"
                                }`}
                              >
                                {grp}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 font-mono-tech text-[11px] text-[var(--grey-dark)] tabular-nums">
                        <span>
                          {stravaSearch.trim() || sportFilter !== "All"
                            ? `Showing ${filteredStravaActivities.length} of ${modal.activities.length} activities`
                            : `${modal.activities.length} activities (last 12 months)`}
                        </span>
                        {(stravaSearch.trim() || sportFilter !== "All") && (
                          <button
                            type="button"
                            onClick={() => {
                              setStravaSearch("");
                              setSportFilter("All");
                            }}
                            className="underline font-bold hover:text-[var(--black-ink)] cursor-pointer"
                          >
                            Reset filters
                          </button>
                        )}
                      </div>
                    </div>

                    {filteredStravaActivities.length === 0 ? (
                      <div className="bg-[var(--white)] border border-[var(--panel-border)] p-6 text-center font-mono-tech text-xs text-[var(--grey-dark)] space-y-2.5">
                        <p>No activities match your current filter.</p>
                        <button
                          type="button"
                          onClick={() => {
                            setStravaSearch("");
                            setSportFilter("All");
                          }}
                          className="border border-[var(--input-border)] bg-[var(--grey-paper)] px-3.5 py-1.5 text-xs font-bold text-[var(--black-ink)] hover:bg-[var(--ctrl-active-bg)] hover:text-[var(--ctrl-active-text)] hover:border-[var(--ctrl-active-border)] cursor-pointer"
                        >
                          Reset filters
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2.5 max-h-[58dvh] sm:max-h-[480px] overflow-y-auto pr-1 pb-1">
                        {filteredStravaActivities.map((a) => {
                          const isLatest = a.id === latestActivityId;
                          return (
                            <StravaActivityCard
                              key={a.id}
                              activity={a}
                              isLatest={isLatest}
                              latestLabel={isLatest ? latestActivityLabel : null}
                              onSelect={() => onPullStravaStream(String(a.id))}
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : modal.oauthConfigured ? (
              <div className="bg-[var(--white)] border border-[var(--panel-border)] p-4 flex flex-wrap items-center justify-between gap-3">
                <p className="font-mono-tech text-xs text-[var(--black-ink)]">
                  Sign in with Strava to automatically fetch your recent runs and rides.
                </p>
                <button
                  type="button"
                  onClick={onConnectStrava}
                  className="border border-[var(--panel-border)] bg-[var(--orange-safety)] text-[var(--fixed-black)] px-4 py-2 font-mono-tech text-xs font-bold hover:bg-[var(--ctrl-active-bg)] hover:text-[var(--orange-vivid)] cursor-pointer whitespace-nowrap"
                >
                  Connect Strava
                </button>
              </div>
            ) : (
              <div className="bg-[var(--white)] border border-[var(--panel-border)] p-4 font-mono-tech text-xs space-y-2.5">
                <div className="font-bold text-[var(--black-ink)]">
                  Strava OAuth Not Configured Yet
                </div>
                <p className="text-[var(--grey-dark)] leading-relaxed">
                  Add <code>STRAVA_CLIENT_ID</code> and <code>STRAVA_CLIENT_SECRET</code> in{" "}
                  <strong>Settings &gt; Secrets</strong>, and set your Strava app&apos;s{" "}
                  <strong>Authorization Callback Domain</strong> to:
                </p>
                <div className="break-all bg-[var(--grey-paper)] border border-[var(--black-ink)]/30 px-2.5 py-2 font-bold select-all">
                  {typeof window !== "undefined" ? window.location.host : modal.callbackDomain}
                </div>
                <p className="text-[11px] text-[var(--grey-mid)]">
                  Callback URL:{" "}
                  <code className="break-all">
                    {typeof window !== "undefined"
                      ? `${window.location.origin}/auth/callback`
                      : modal.redirectUri}
                  </code>
                </p>
              </div>
            )}
          </div>
        )}

        {modal.type === "error" && (
          <p className="bg-[var(--white)] border border-[var(--panel-border)] p-3 font-mono-tech text-xs">
            {modal.message}
          </p>
        )}
      </div>
    </div>
  );
};
