import React, { useState } from "react";
import type {
  BenchmarkReport,
  CalibrationResult,
  EnrichResponse,
  RouteSegment,
  SimulatedSegment,
} from "../types/telemetry";
import { formatHourClock } from "../utils/timezone";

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
      oauthUrl: string | null;
      redirectUri: string;
      stravaToken: string | null;
      athleteName: string | null;
      activities: Array<{
        id: number;
        name: string;
        type: string;
        distance_km: number;
        start_date: string;
      }>;
    }
  | { type: "error"; title: string; message: string };

interface TelemetryModalProps {
  modal: ModalState;
  onClose: () => void;
  onStartStravaOAuth: (url: string) => void;
  onPullStravaStream: (activityId: string, token: string) => void;
}

export const TelemetryModal: React.FC<TelemetryModalProps> = ({
  modal,
  onClose,
  onStartStravaOAuth,
  onPullStravaStream,
}) => {
  const [manualActId, setManualActId] = useState("");
  const [manualToken, setManualToken] = useState("");

  if (modal.type === "closed") return null;

  const titleMap: Record<Exclude<ModalState["type"], "closed">, string> = {
    benchmarks: "NOAA / ISO 7243 Reference Verification",
    calibration: "Empirical Cardiac Drift Regression (GAP / HR)",
    meteo: "24-Hour Meteorological, Humidity & Solar Profile",
    schema: "50-Meter Micro-Segment Biophysical Telemetry",
    apis: "Stateless Telemetry API & External Sources",
    strava: "Strava API v3 Client-Side Stream Ingestion",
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
          <strong className="font-mono-tech text-sm uppercase">{titleMap[modal.type]}</strong>
          <button
            type="button"
            onClick={onClose}
            className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] px-3 py-1.5 font-mono-tech text-xs font-bold uppercase hover:bg-[var(--black-ink)] hover:text-[var(--white)] cursor-pointer"
          >
            Close
          </button>
        </div>

        {modal.type === "benchmarks" && (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono-tech text-xs bg-[var(--white)] border border-[var(--black-ink)] p-3">
              <div>
                <span className="block text-[10px] text-[var(--grey-mid)]">STANDARD</span>
                <strong>ISO 7243 / NOAA</strong>
              </div>
              <div>
                <span className="block text-[10px] text-[var(--grey-mid)]">MAX DELTA</span>
                <strong>±{modal.data.verified_max_error_c}°C</strong>
              </div>
              <div>
                <span className="block text-[10px] text-[var(--grey-mid)]">300-SEG LATENCY</span>
                <strong>{modal.data.measured_300_seg_latency_ms} ms</strong>
              </div>
              <div>
                <span className="block text-[10px] text-[var(--grey-mid)]">SUITE STATUS</span>
                <strong className={modal.data.all_passed ? "text-emerald-700" : "text-red-700"}>
                  {modal.data.all_passed ? "ALL PASSED" : "FAILED"}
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
                      <td className="p-2 font-bold">{c.passed ? "PASS" : "FAIL"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="font-mono-tech text-xs flex gap-4">
              <span>Dead-zone buoyancy floor: {modal.data.deadzone_check_passed ? "PASS" : "FAIL"}</span>
              <span>Minetti level baseline (3.60 J/kg/m): {modal.data.minetti_check_passed ? "PASS" : "FAIL"}</span>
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
                  segment-level <strong>WBGT_eff</strong> and Net Heat Storage <strong>S</strong> across{" "}
                  <strong>{modal.data.segments_analyzed}</strong> micro-segments.
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono-tech text-xs bg-[var(--white)] border border-[var(--black-ink)] p-3">
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">BASELINE EF</span>
                    <strong>{modal.data.baseline_ef}</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">FINAL EF</span>
                    <strong>{modal.data.final_ef}</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">EF DECAY</span>
                    <strong>{modal.data.ef_decay_total_pct}%</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">PERSONAL THRESHOLD</span>
                    <strong className="text-[var(--orange-safety)]">
                      {modal.data.personal_wbgt_threshold_c} °C WBGT
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">WBGT SLOPE</span>
                    <strong>{modal.data.wbgt_sensitivity_pct_per_c} %/°C</strong>
                  </div>
                  <div>
                    <span className="block text-[10px] text-[var(--grey-mid)]">MODEL FIT R²</span>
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
                SOURCE: <strong>{modal.enrich?.sources.weather ?? "Loading..."}</strong>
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
                      <th className="p-2">WBGT</th>
                      <th className="p-2">S_net</th>
                      <th className="p-2">Sweat</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modal.simSegments.filter((_, i) => i % 5 === 0).map((seg) => (
                      <tr key={seg.idx} className="border-t border-[var(--grey-paper)]">
                        <td className="p-1.5 font-bold">#{seg.idx}</td>
                        <td className="p-1.5 uppercase">{seg.surface}</td>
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
                        <td className="p-1.5">{seg.s_net_w} W</td>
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
            <p className="leading-relaxed">
              Pulls 1 Hz streams (<code>latlng, time, altitude, velocity_smooth, heartrate, grade_smooth</code>)
              inside the browser Web Worker with zero server-side file storage.
            </p>

            {modal.oauthConfigured && modal.oauthUrl ? (
              <div className="bg-[var(--white)] border border-[var(--black-ink)] p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono-tech font-bold">
                    {modal.stravaToken
                      ? `Connected as ${modal.athleteName || "Strava Athlete"}`
                      : "OAuth Popup Ready"}
                  </span>
                  <button
                    type="button"
                    onClick={() => onStartStravaOAuth(modal.oauthUrl!)}
                    className="border-[1.5px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] px-3 py-1.5 font-mono-tech font-bold uppercase cursor-pointer"
                  >
                    {modal.stravaToken ? "Reconnect Strava" : "Authorize via Strava"}
                  </button>
                </div>

                {modal.activities.length > 0 && modal.stravaToken && (
                  <div className="border-t border-[var(--grey-paper)] pt-2 space-y-1.5">
                    <div className="font-mono-tech font-bold">Recent Activities:</div>
                    {modal.activities.map((a) => (
                      <div
                        key={a.id}
                        className="flex items-center justify-between border border-[var(--grey-paper)] px-2.5 py-1.5"
                      >
                        <span>
                          <strong>{a.name}</strong> ({a.type} · {a.distance_km} km)
                        </span>
                        <button
                          type="button"
                          onClick={() => onPullStravaStream(String(a.id), modal.stravaToken!)}
                          className="border border-[var(--black-ink)] bg-[var(--black-carbon)] text-[var(--orange-vivid)] px-2.5 py-1 font-mono-tech uppercase cursor-pointer"
                        >
                          Load Streams
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="bg-[var(--white)] border border-[var(--black-ink)] p-3 font-mono-tech text-[11px] space-y-1">
                <div>
                  <strong>OAuth Secrets Not Set:</strong> Configure <code>STRAVA_CLIENT_ID</code> and{" "}
                  <code>STRAVA_CLIENT_SECRET</code> in Secrets with callback URL:
                </div>
                <div className="break-all bg-[var(--grey-paper)] p-1.5">{modal.redirectUri}</div>
              </div>
            )}

            <div className="border-t border-[var(--black-ink)] pt-3">
              <div className="font-mono-tech font-bold mb-2">Direct Activity ID + Bearer Token Pull:</div>
              <label className="block font-mono-tech text-[11px] font-bold">STRAVA ACTIVITY ID</label>
              <input
                value={manualActId}
                onChange={(e) => setManualActId(e.target.value)}
                placeholder="e.g. 1234567890"
                className="w-full border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] px-2.5 py-2 font-mono-tech text-xs mt-1 mb-2.5"
              />
              <label className="block font-mono-tech text-[11px] font-bold">
                OAUTH ACCESS TOKEN (SCOPE: activity:read)
              </label>
              <input
                type="password"
                value={manualToken}
                onChange={(e) => setManualToken(e.target.value)}
                placeholder="Paste Strava OAuth Bearer token"
                className="w-full border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] px-2.5 py-2 font-mono-tech text-xs mt-1 mb-3"
              />
              <button
                type="button"
                onClick={() => {
                  if (manualActId.trim() && manualToken.trim()) {
                    onPullStravaStream(manualActId.trim(), manualToken.trim());
                  }
                }}
                className="border-[1.5px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] px-4 py-2 font-mono-tech text-xs font-bold uppercase cursor-pointer"
              >
                Pull 1 Hz Streams in Worker
              </button>
            </div>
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
