import React from "react";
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
  onClose: () => void;
  onConnectStrava: () => void;
  onRefreshStrava: () => void;
  onDisconnectStrava: () => void;
  onPullStravaStream: (activityId: string) => void;
}

function formatStravaDate(iso: string): string {
  if (!iso) return "";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso.slice(0, 10);
  return new Date(parsed).toLocaleDateString(undefined, {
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
  onClose,
  onConnectStrava,
  onRefreshStrava,
  onDisconnectStrava,
  onPullStravaStream,
}) => {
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

  return (
    <div
      className="fixed inset-0 bg-[#040301]/80 z-50 flex items-center justify-center p-5"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-[var(--grey-paper)] border-2 border-[var(--black-ink)] shadow-[8px_8px_0_var(--orange-safety)] max-w-2xl w-full p-5 max-h-[88vh] overflow-y-auto">
        <div className="flex justify-between items-center border-b border-[var(--black-ink)] pb-2.5 mb-4">
          <strong className="font-mono-tech text-sm">{titleMap[modal.type]}</strong>
          <button
            type="button"
            onClick={onClose}
            className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] px-3 py-1.5 font-mono-tech text-xs font-bold hover:bg-[var(--black-ink)] hover:text-[var(--white)] cursor-pointer"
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
                <div className="bg-[var(--white)] border border-[var(--black-ink)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono-tech font-bold text-[var(--black-ink)]">
                    Signed in as {modal.athleteName || "Strava Athlete"}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onRefreshStrava}
                      disabled={Boolean(modal.loading)}
                      className="border border-[var(--black-ink)] bg-[var(--grey-paper)] text-[var(--black-ink)] px-2.5 py-1 font-mono-tech text-[11px] font-bold hover:bg-[var(--black-ink)] hover:text-[var(--white)] disabled:opacity-50 cursor-pointer"
                    >
                      Refresh
                    </button>
                    <button
                      type="button"
                      onClick={onDisconnectStrava}
                      className="border border-[var(--black-ink)] bg-[var(--white)] text-[var(--grey-dark)] px-2.5 py-1 font-mono-tech text-[11px] font-bold hover:bg-[var(--black-ink)] hover:text-[var(--white)] cursor-pointer"
                    >
                      Disconnect
                    </button>
                  </div>
                </div>

                {modal.loading ? (
                  <div className="bg-[var(--white)] border border-[var(--black-ink)] p-6 text-center font-mono-tech text-xs text-[var(--grey-dark)]">
                    Loading your recent Strava activities...
                  </div>
                ) : modal.activities.length === 0 ? (
                  <div className="bg-[var(--white)] border border-[var(--black-ink)] p-5 text-center font-mono-tech text-xs text-[var(--grey-dark)]">
                    No recent activities found on this Strava account.
                  </div>
                ) : (
                  <div className="border border-[var(--black-ink)] bg-[var(--white)] divide-y divide-[var(--grey-paper)] max-h-[420px] overflow-y-auto">
                    {modal.activities.map((a) => (
                      <div
                        key={a.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[var(--cream-tab)]/45 transition-colors"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-mono-tech font-bold text-[13px] text-[var(--black-ink)] truncate">
                            {a.name}
                          </div>
                          <div className="font-mono-tech text-[11px] text-[var(--grey-mid)] tabular-nums mt-0.5">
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
                          className="shrink-0 border-[1.5px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] px-3 py-1.5 font-mono-tech text-[11px] font-bold hover:bg-[var(--black-ink)] hover:text-[var(--orange-vivid)] disabled:bg-[var(--grey-paper)] disabled:text-[var(--grey-mid)] disabled:border-[var(--grey-mid)] disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                        >
                          {a.has_gps ? "Load Route" : "No GPS"}
                        </button>
                      </div>
                    ))}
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
