import React, { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, LogOut, RefreshCw, Search, X } from "lucide-react";
import { useIsMobile } from "../hooks/useIsMobile";
import type {
  BenchmarkReport,
  CalibrationResult,
  EnrichResponse,
  RouteSegment,
  SimulatedSegment,
} from "../types/telemetry";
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
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [viewportBox, setViewportBox] = useState<{ top: number; height: number } | null>(null);

  useEffect(() => {
    if (modal.type !== "strava") {
      setStravaSearch("");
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

  const filteredStravaActivities = useMemo(() => {
    const raw = stravaSearch.trim().toLowerCase();
    if (!raw) return stravaActivities;
    const tokens = raw.split(/\s+/).filter(Boolean);
    return stravaActivities.filter((a) => {
      const datePretty = a.start_date ? formatStravaDate(a.start_date).toLowerCase() : "";
      const dateIso = a.start_date ? a.start_date.slice(0, 10).toLowerCase() : "";
      const haystack = `${a.name} ${a.type} ${datePretty} ${dateIso} ${a.distance_km.toFixed(1)}km ${a.distance_km.toFixed(1)} km`.toLowerCase();
      return tokens.every((t) => haystack.includes(t));
    });
  }, [stravaActivities, stravaSearch]);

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
        <div className="shrink-0 bg-[var(--black-carbon)] text-[var(--white)] border-b-2 border-[var(--black-ink)] px-3 py-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {modal.connected && !searchFocused && stravaAvatarUrl && (
              <img
                src={stravaAvatarUrl}
                alt={modal.athleteName ? `${modal.athleteName} Strava avatar` : "Strava avatar"}
                referrerPolicy="no-referrer"
                onError={onStravaAvatarError}
                className="w-8 h-8 rounded-full object-cover shrink-0 border border-[var(--orange-safety)] bg-[var(--white)]"
              />
            )}
            <div className="min-w-0 flex-1">
              <div className="font-mono-tech text-sm font-bold leading-tight truncate">
                Strava Activities
              </div>
              {modal.connected && !searchFocused && (
                <div className="font-mono-tech text-[10px] text-[var(--grey-paper)]/70 truncate mt-0.5">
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
                  className="inline-flex items-center justify-center w-9 h-9 border border-[var(--grey-mid)] bg-[var(--black-ink)] text-[var(--grey-paper)] active:bg-[var(--orange-safety)] active:text-[var(--black-ink)] disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${modal.loading ? "animate-spin" : ""}`} />
                </button>
                <button
                  type="button"
                  onClick={onDisconnectStrava}
                  aria-label="Disconnect Strava"
                  title="Disconnect Strava"
                  className="inline-flex items-center justify-center w-9 h-9 border border-[var(--grey-mid)] bg-[var(--black-ink)] text-[var(--grey-paper)] active:bg-[var(--orange-safety)] active:text-[var(--black-ink)] cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Strava menu"
              className="inline-flex items-center justify-center w-9 h-9 border border-[var(--orange-safety)] bg-[var(--orange-safety)] text-[var(--black-ink)] font-bold cursor-pointer"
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
              <div className="shrink-0 bg-[var(--grey-paper)] border-b border-[var(--black-ink)] px-3 py-2 flex flex-col gap-1.5">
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
                      className="w-full h-10 border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] pl-8 pr-16 font-mono-tech text-[16px] text-[var(--black-ink)] placeholder:text-[var(--grey-mid)] focus:outline-none focus:border-[var(--orange-safety)]"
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
                      className="shrink-0 h-10 px-3 border-[1.5px] border-[var(--black-ink)] bg-[var(--black-ink)] text-[var(--orange-vivid)] font-mono-tech text-xs font-bold cursor-pointer"
                    >
                      Done
                    </button>
                  )}
                </div>

                {!searchFocused && (
                  <div className="flex items-center justify-between gap-2 font-mono-tech text-[11px] text-[var(--grey-dark)] tabular-nums">
                    <span>
                      {stravaSearch.trim()
                        ? `${filteredStravaActivities.length} of ${modal.activities.length} matching`
                        : `${modal.activities.length} activities (last 12 mo)`}
                    </span>
                    {stravaSearch.trim() && (
                      <button
                        type="button"
                        onClick={() => setStravaSearch("")}
                        className="underline font-bold text-[var(--black-ink)] cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Single flex-1 scroll list — fills 100% of remaining viewport above keyboard */}
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-[var(--white)] divide-y divide-[var(--grey-paper)] pb-safe">
                {filteredStravaActivities.length === 0 ? (
                  <div className="p-6 text-center font-mono-tech text-xs text-[var(--grey-dark)] space-y-2.5">
                    <p>No activities match &ldquo;{stravaSearch.trim()}&rdquo;.</p>
                    <button
                      type="button"
                      onClick={() => setStravaSearch("")}
                      className="border border-[var(--black-ink)] bg-[var(--grey-paper)] px-3.5 py-2 text-xs font-bold text-[var(--black-ink)] cursor-pointer"
                    >
                      Clear search
                    </button>
                  </div>
                ) : (
                  filteredStravaActivities.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      disabled={!a.has_gps}
                      onMouseDown={(e) => {
                        // Prevent blur-induced viewport jump before click fires when keyboard is open
                        if (searchFocused) e.preventDefault();
                      }}
                      onClick={() => {
                        if (!a.has_gps) return;
                        searchInputRef.current?.blur();
                        onPullStravaStream(String(a.id));
                      }}
                      className="w-full text-left flex items-center justify-between gap-2.5 px-3 py-2.5 active:bg-[var(--cream-tab)] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-mono-tech font-bold text-[13px] text-[var(--black-ink)] truncate leading-snug">
                          {a.name}
                        </div>
                        <div className="font-mono-tech text-[11px] text-[var(--grey-dark)] tabular-nums truncate mt-0.5">
                          {a.type} · {a.distance_km.toFixed(1)} km · {formatDuration(a.moving_time_s)}
                          {a.average_heartrate ? ` · ${a.average_heartrate} bpm` : ""}
                          {a.start_date ? ` · ${formatStravaDate(a.start_date, true)}` : ""}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 border px-2.5 py-1.5 font-mono-tech text-[11px] font-bold whitespace-nowrap ${
                          a.has_gps
                            ? "border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)]"
                            : "border-[var(--grey-mid)] bg-[var(--grey-paper)] text-[var(--grey-mid)]"
                        }`}
                      >
                        {a.has_gps ? "Load" : "No GPS"}
                      </span>
                    </button>
                  ))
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
              className="min-h-[44px] border-2 border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] shadow-[3px_3px_0_var(--black-ink)] px-5 py-2.5 font-mono-tech text-xs font-bold cursor-pointer whitespace-nowrap"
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
      <div className="bg-[var(--grey-paper)] border-t-2 sm:border-2 border-[var(--black-ink)] sm:shadow-[8px_8px_0_var(--orange-safety)] max-w-2xl w-full px-4 pt-3 pb-5 sm:p-5 max-h-[90dvh] sm:max-h-[88vh] overflow-y-auto pb-safe">
        <div className="sticky top-0 z-10 -mx-4 px-4 sm:mx-0 sm:px-0 bg-[var(--grey-paper)] flex justify-between items-center gap-3 border-b border-[var(--black-ink)] pb-2.5 mb-3.5 sm:mb-4">
          <strong className="font-mono-tech text-sm truncate">{titleMap[modal.type]}</strong>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 min-h-[38px] sm:min-h-0 border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] px-3.5 py-1.5 font-mono-tech text-xs font-bold hover:bg-[var(--black-ink)] hover:text-[var(--white)] cursor-pointer"
          >
            Close
          </button>
        </div>

        {modal.type === "benchmarks" && (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono-tech text-xs bg-[var(--white)] border border-[var(--black-ink)] p-3">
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

            <div className="overflow-x-auto border border-[var(--black-ink)]">
              <table className="w-full text-left font-mono-tech text-xs bg-[var(--white)]">
                <thead className="bg-[var(--black-carbon)] text-[var(--grey-paper)]">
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
              <p className="bg-[var(--white)] border border-[var(--black-ink)] p-3 font-mono-tech text-xs">
                {modal.data.reason}
              </p>
            ) : (
              <>
                <p className="text-xs leading-relaxed">
                  Regressed Efficiency Factor decay (Minetti Grade-Adjusted Speed / Heart Rate) against
                  segment-level <strong>perceived temperature</strong> across{" "}
                  <strong>{modal.data.segments_analyzed}</strong> micro-segments.
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono-tech text-xs bg-[var(--white)] border border-[var(--black-ink)] p-3">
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
                  <div className="bg-[var(--black-carbon)] p-3 border border-[var(--black-ink)]">
                    <div className="font-mono-tech text-[11px] text-[var(--grey-paper)] mb-2">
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
            <div className="font-mono-tech bg-[var(--white)] border border-[var(--black-ink)] p-3 flex flex-wrap justify-between gap-2">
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
            <div className="overflow-x-auto border border-[var(--black-ink)] max-h-80">
              <table className="w-full text-left font-mono-tech text-[11px] bg-[var(--white)] tabular-nums">
                <thead className="bg-[var(--black-carbon)] text-[var(--grey-paper)] sticky top-0">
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
              <div className="overflow-x-auto border border-[var(--black-ink)] max-h-80">
                <table className="w-full text-left font-mono-tech text-[11px] bg-[var(--white)] tabular-nums">
                  <thead className="bg-[var(--black-carbon)] text-[var(--grey-paper)] sticky top-0">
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
              <pre className="bg-[var(--black-carbon)] text-[var(--grey-paper)] p-3 font-mono-tech text-xs overflow-x-auto max-h-72">
                {JSON.stringify(modal.segments.slice(0, 3), null, 2)}
              </pre>
            )}
          </div>
        )}

        {modal.type === "apis" && (
          <pre className="bg-[var(--black-carbon)] text-[var(--grey-paper)] p-3 font-mono-tech text-xs overflow-x-auto leading-relaxed">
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
                <div className="bg-[var(--white)] border border-[var(--black-ink)] px-3 py-2.5 sm:px-3.5 flex flex-wrap items-center justify-between gap-2.5">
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
                      className="min-h-[36px] sm:min-h-0 border border-[var(--black-ink)] bg-[var(--grey-paper)] text-[var(--black-ink)] px-3 py-1.5 sm:px-2.5 sm:py-1 font-mono-tech text-xs sm:text-[11px] font-bold hover:bg-[var(--black-ink)] hover:text-[var(--white)] disabled:opacity-50 cursor-pointer"
                    >
                      Refresh
                    </button>
                    <button
                      type="button"
                      onClick={onDisconnectStrava}
                      className="min-h-[36px] sm:min-h-0 border border-[var(--black-ink)] bg-[var(--white)] text-[var(--grey-dark)] px-3 py-1.5 sm:px-2.5 sm:py-1 font-mono-tech text-xs sm:text-[11px] font-bold hover:bg-[var(--black-ink)] hover:text-[var(--white)] cursor-pointer"
                    >
                      Disconnect
                    </button>
                  </div>
                </div>

                {modal.loading ? (
                  <div className="bg-[var(--white)] border border-[var(--black-ink)] p-6 text-center font-mono-tech text-xs text-[var(--grey-dark)]">
                    Loading your last 12 months of Strava activities...
                  </div>
                ) : modal.activities.length === 0 ? (
                  <div className="bg-[var(--white)] border border-[var(--black-ink)] p-5 text-center font-mono-tech text-xs text-[var(--grey-dark)]">
                    No recent activities found on this Strava account.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex flex-col gap-1.5">
                      <div className="relative flex items-center">
                        <Search
                          className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-[var(--grey-mid)] absolute left-3 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          value={stravaSearch}
                          onChange={(e) => setStravaSearch(e.target.value)}
                          placeholder="Search name, sport, or date..."
                          aria-label="Search Strava activities"
                          className="w-full border border-[var(--black-ink)] bg-[var(--white)] pl-9 sm:pl-8 pr-9 py-2.5 sm:py-2 font-mono-tech text-[16px] sm:text-xs text-[var(--black-ink)] placeholder:text-[var(--grey-mid)] focus:outline-none focus:ring-1 focus:ring-[var(--orange-safety)]"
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
                      <div className="flex items-center justify-between gap-2 font-mono-tech text-[11px] text-[var(--grey-dark)] tabular-nums">
                        <span>
                          {stravaSearch.trim()
                            ? `Showing ${filteredStravaActivities.length} of ${modal.activities.length} activities`
                            : `${modal.activities.length} activities (last 12 months)`}
                        </span>
                        {stravaSearch.trim() && (
                          <button
                            type="button"
                            onClick={() => setStravaSearch("")}
                            className="underline hover:text-[var(--black-ink)] cursor-pointer"
                          >
                            Reset filter
                          </button>
                        )}
                      </div>
                    </div>

                    {filteredStravaActivities.length === 0 ? (
                      <div className="bg-[var(--white)] border border-[var(--black-ink)] p-5 text-center font-mono-tech text-xs text-[var(--grey-dark)] space-y-2">
                        <p>No activities match &ldquo;{stravaSearch.trim()}&rdquo;.</p>
                        <button
                          type="button"
                          onClick={() => setStravaSearch("")}
                          className="border border-[var(--black-ink)] bg-[var(--grey-paper)] px-3 py-1.5 text-xs font-bold text-[var(--black-ink)] hover:bg-[var(--black-ink)] hover:text-[var(--white)] cursor-pointer"
                        >
                          Clear search
                        </button>
                      </div>
                    ) : (
                      <div className="border border-[var(--black-ink)] bg-[var(--white)] divide-y divide-[var(--grey-paper)] max-h-[52dvh] sm:max-h-[400px] overflow-y-auto">
                        {filteredStravaActivities.map((a) => (
                          <div
                            key={a.id}
                            className="flex items-center justify-between gap-2.5 sm:gap-3 px-3 py-2.5 sm:px-3.5 hover:bg-[var(--cream-tab)]/45 transition-colors"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="font-mono-tech font-bold text-[13px] text-[var(--black-ink)] truncate">
                                {a.name}
                              </div>
                              <div className="font-mono-tech text-[11px] text-[var(--grey-mid)] tabular-nums mt-0.5 leading-snug">
                                {a.type} · {a.distance_km.toFixed(1)} km · {formatDuration(a.moving_time_s)}
                                {a.average_heartrate ? ` · ${a.average_heartrate} bpm` : ""}
                                {a.start_date ? ` · ${formatStravaDate(a.start_date)}` : ""}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={!a.has_gps}
                              onClick={() => onPullStravaStream(String(a.id))}
                              title={a.has_gps ? "Load GPS & sensor stream onto HeatRunner" : "Indoor or manual activity without GPS"}
                              className="shrink-0 min-h-[38px] sm:min-h-0 border-[1.5px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] px-3 py-2 sm:py-1.5 font-mono-tech text-[11px] font-bold hover:bg-[var(--black-ink)] hover:text-[var(--orange-vivid)] disabled:bg-[var(--grey-paper)] disabled:text-[var(--grey-mid)] disabled:border-[var(--grey-mid)] disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                            >
                              {a.has_gps ? "Load" : "No GPS"}
                              <span className="hidden sm:inline">{a.has_gps ? " Route" : ""}</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : modal.oauthConfigured ? (
              <div className="bg-[var(--white)] border border-[var(--black-ink)] p-4 flex flex-wrap items-center justify-between gap-3">
                <p className="font-mono-tech text-xs text-[var(--black-ink)]">
                  Sign in with Strava to automatically fetch your recent runs and rides.
                </p>
                <button
                  type="button"
                  onClick={onConnectStrava}
                  className="border-[1.5px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] px-4 py-2 font-mono-tech text-xs font-bold hover:bg-[var(--black-ink)] hover:text-[var(--orange-vivid)] cursor-pointer whitespace-nowrap"
                >
                  Connect Strava
                </button>
              </div>
            ) : (
              <div className="bg-[var(--white)] border border-[var(--black-ink)] p-4 font-mono-tech text-xs space-y-2.5">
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
          <p className="bg-[var(--white)] border border-[var(--black-ink)] p-3 font-mono-tech text-xs">
            {modal.message}
          </p>
        )}
      </div>
    </div>
  );
};
