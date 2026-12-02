import React from "react";
import type { EnrichResponse, SimulateResponse } from "../types/telemetry";

interface ArchitectureDossierProps {
  simData: SimulateResponse | null;
  enrichData: EnrichResponse | null;
  onInspectMeteo: () => void;
  onInspectSchema: () => void;
  onRunBenchmarks: () => void;
  onCalibrate: () => void;
}

function degToCompass(deg: number): string {
  const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

function fmtSigned(val: number, unit = ""): string {
  const sign = val > 0 ? "+" : "";
  return `${sign}${val}${unit}`;
}

export const ArchitectureDossier: React.FC<ArchitectureDossierProps> = ({
  simData,
  enrichData,
  onInspectMeteo,
  onInspectSchema,
  onRunBenchmarks,
  onCalibrate,
}) => {
  const s = simData?.summary;
  const totalSegs = simData?.segments.length ?? 0;
  const metar = enrichData?.sources.metar;

  return (
    <section
      id="sec-dossier"
      className="col-span-12 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[1px] bg-[var(--black-ink)]"
      aria-label="Live Biophysical Telemetry Breakdown"
    >
      {/* 01 · ATMOSPHERE & PSYCHROMETRICS */}
      <article className="bg-[var(--orange-safety)] text-[var(--black-ink)] p-5 flex flex-col justify-between min-h-[340px]">
        <div>
          <div className="flex justify-between items-start border-b border-current pb-2.5">
            <span className="font-display text-5xl font-extrabold leading-none tracking-tighter">01</span>
            <span className="font-mono-tech text-[11px] font-bold uppercase text-right">
              Atmosphere &amp;
              <br />
              Psychrometrics
            </span>
          </div>

          <div className="my-3.5">
            <div className="flex items-baseline justify-between border-b border-dashed border-current pb-2 mb-2.5">
              <span className="font-mono-tech text-[11px] font-bold uppercase">Air Temp (T_a)</span>
              <div className="text-right font-mono-tech tabular-nums">
                <strong className="font-display text-2xl font-extrabold">
                  {s ? `${s.ta_mean_c}°C` : "--"}
                </strong>
                <span className="block text-[10px] font-bold">
                  {s ? `${s.ta_min_c}° – ${s.ta_max_c}°C` : "--"}
                </span>
              </div>
            </div>

            <dl className="font-mono-tech text-xs space-y-1.5 tabular-nums">
              <div className="flex justify-between gap-2">
                <dt className="font-bold">Dew Point (T_d)</dt>
                <dd className="font-extrabold">{s ? `${s.td_mean_c}°C` : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="font-bold">Rel. Humidity (RH)</dt>
                <dd className="font-extrabold">{s ? `${s.rh_mean_pct}%` : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="font-bold">Vapor Deficit (VPD)</dt>
                <dd className="font-extrabold">{s ? `${s.vpd_mean_kpa} kPa` : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="font-bold">Baro Pressure</dt>
                <dd className="font-extrabold">{s ? `${s.pressure_mean_mb} hPa` : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2 border-t border-dashed border-current pt-1.5 text-[11px]">
                <dt className="font-bold">METAR Baseline</dt>
                <dd className="font-bold text-right">
                  {metar ? `${metar.icao} (${metar.temp_c ?? "--"}°C)` : "ERA5 Grid Only"}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        <div className="flex justify-between items-center pt-2.5 border-t border-current">
          <button
            type="button"
            onClick={onInspectMeteo}
            className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase hover:bg-[var(--black-ink)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
          >
            24h Meteo Table
          </button>
          <div className="dossier-barcode" aria-hidden="true" />
        </div>
      </article>

      {/* 02 · SOLAR RADIATION, SURFACE & DEM */}
      <article className="bg-[var(--black-carbon)] text-[var(--grey-paper)] p-5 flex flex-col justify-between min-h-[340px]">
        <div>
          <div className="flex justify-between items-start border-b border-current pb-2.5">
            <span className="font-display text-5xl font-extrabold leading-none tracking-tighter">02</span>
            <span className="font-mono-tech text-[11px] font-bold uppercase text-right">
              Solar, Surface
              <br />
              &amp; DEM 90M
            </span>
          </div>

          <div className="my-3.5">
            <div className="flex items-baseline justify-between border-b border-dashed border-[var(--grey-mid)] pb-2 mb-2.5">
              <span className="font-mono-tech text-[11px] font-bold uppercase">Solar GHI</span>
              <div className="text-right font-mono-tech tabular-nums">
                <strong className="font-display text-2xl font-extrabold text-[var(--orange-safety)]">
                  {s ? `${s.mean_ghi_wm2} W/m²` : "--"}
                </strong>
                <span className="block text-[10px] text-[#b4b6b8]">
                  {s ? `Solar Zenith θz ${s.mean_solar_zenith_deg}°` : "--"}
                </span>
              </div>
            </div>

            <dl className="font-mono-tech text-xs space-y-1.5 tabular-nums">
              <div className="flex justify-between gap-2">
                <dt className="text-[#b4b6b8]">Direct Normal (DNI)</dt>
                <dd className="font-bold text-[var(--white)]">{s ? `${s.dni_mean_wm2} W/m²` : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[#b4b6b8]">Diffuse Horiz. (DHI)</dt>
                <dd className="font-bold text-[var(--white)]">{s ? `${s.dhi_mean_wm2} W/m²` : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[#b4b6b8]">Ground Albedo (α)</dt>
                <dd className="font-bold text-[var(--white)]">{s ? s.mean_albedo.toFixed(2) : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[#b4b6b8]">Globe Rise (T_g−T_a)</dt>
                <dd className="font-bold text-[var(--white)]">
                  {s ? fmtSigned(Number((s.mean_tg_c - s.ta_mean_c).toFixed(1)), "°C") : "--"}
                </dd>
              </div>
              <div className="flex justify-between gap-2 border-t border-dashed border-[var(--grey-mid)] pt-1.5 text-[11px]">
                <dt className="text-[#b4b6b8]">DEM Elevation</dt>
                <dd className="font-bold text-[var(--orange-safety)]">
                  {s ? `${s.ele_min_m}–${s.ele_max_m}m (+${s.ele_gain_m}m)` : "--"}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        <div className="flex justify-between items-center pt-2.5 border-t border-current">
          <button
            type="button"
            onClick={onInspectSchema}
            className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase hover:bg-[var(--orange-safety)] transition-colors cursor-pointer whitespace-nowrap"
          >
            Segment Table
          </button>
          <div className="dossier-barcode" aria-hidden="true" />
        </div>
      </article>

      {/* 03 · WIND KINEMATICS & LILJEGREN WBGT */}
      <article className="bg-[var(--grey-paper)] text-[var(--black-ink)] p-5 flex flex-col justify-between min-h-[340px]">
        <div>
          <div className="flex justify-between items-start border-b border-current pb-2.5">
            <span className="font-display text-5xl font-extrabold leading-none tracking-tighter">03</span>
            <span className="font-mono-tech text-[11px] font-bold uppercase text-right">
              Wind Vectors
              <br />
              &amp; Liljegren WBGT
            </span>
          </div>

          <div className="my-3.5">
            <div className="flex items-baseline justify-between border-b border-dashed border-current pb-2 mb-2.5">
              <span className="font-mono-tech text-[11px] font-bold uppercase">Mean / Peak WBGT</span>
              <div className="text-right font-mono-tech tabular-nums">
                <strong className="font-display text-2xl font-extrabold text-[var(--orange-safety)]">
                  {s ? `${s.mean_wbgt_c}°C` : "--"}
                </strong>
                <span className="block text-[10px] font-bold">
                  {s ? `Peak ${s.peak_wbgt_c}°C` : "--"}
                </span>
              </div>
            </div>

            <dl className="font-mono-tech text-xs space-y-1.5 tabular-nums">
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--grey-dark)]">Nat. Wet-Bulb (T_nw)</dt>
                <dd className="font-extrabold">{s ? `${s.mean_tnw_c}°C` : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--grey-dark)]">Black Globe (T_g)</dt>
                <dd className="font-extrabold">{s ? `${s.mean_tg_c}°C` : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--grey-dark)]">10m Meteo Wind</dt>
                <dd className="font-extrabold">
                  {s
                    ? `${s.wind_10m_mean_ms} m/s ${degToCompass(s.wind_from_mean_deg)} (${s.wind_from_mean_deg}°)`
                    : "--"}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--grey-dark)]">Apparent Wind (v_app)</dt>
                <dd className="font-extrabold">
                  {s ? `${s.v_app_mean_ms} m/s (min ${s.v_app_min_ms})` : "--"}
                </dd>
              </div>
              <div className="flex justify-between gap-2 border-t border-dashed border-current pt-1.5 text-[11px]">
                <dt className="font-bold">Tailwind Dead-Zones</dt>
                <dd className="font-extrabold text-[var(--orange-safety)]">
                  {s ? `${s.deadzone_count} / ${totalSegs} SEGS` : "--"}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        <div className="flex justify-between items-center pt-2.5 border-t border-current">
          <button
            type="button"
            onClick={onRunBenchmarks}
            className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase hover:bg-[var(--black-ink)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
          >
            Verify ISO 7243
          </button>
          <div className="dossier-barcode" aria-hidden="true" />
        </div>
      </article>

      {/* 04 · METABOLIC HEAT BALANCE & FLUID LOSS */}
      <article className="bg-[var(--white)] text-[var(--black-ink)] p-5 flex flex-col justify-between min-h-[340px]">
        <div>
          <div className="flex justify-between items-start border-b border-current pb-2.5">
            <span className="font-display text-5xl font-extrabold leading-none tracking-tighter">04</span>
            <span className="font-mono-tech text-[11px] font-bold uppercase text-right">
              Heat Balance
              <br />
              &amp; Sweat Loss
            </span>
          </div>

          <div className="my-3.5">
            <div className="flex items-baseline justify-between border-b border-dashed border-current pb-2 mb-2.5">
              <span className="font-mono-tech text-[11px] font-bold uppercase">Net Storage (S)</span>
              <div className="text-right font-mono-tech tabular-nums">
                <strong className="font-display text-2xl font-extrabold text-[var(--orange-vivid)]">
                  {s ? fmtSigned(s.mean_s_net_w, " W") : "--"}
                </strong>
                <span className="block text-[10px] font-bold">
                  {s ? `Core Drift +${s.mean_core_drift_c_hr}°C/hr` : "--"}
                </span>
              </div>
            </div>

            <dl className="font-mono-tech text-xs space-y-1.5 tabular-nums">
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--grey-dark)]">Metabolic (M − W)</dt>
                <dd className="font-extrabold">{s ? `${s.mean_h_prod_w} W` : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--grey-dark)]">Dry Load (R + C)</dt>
                <dd className="font-extrabold">{s ? fmtSigned(s.mean_r_plus_c_w, " W") : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--grey-dark)]">Evap Ceiling (E_max)</dt>
                <dd className="font-extrabold">{s ? `${s.mean_e_max_w} W` : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--grey-dark)]">Aero Drag (P_aero)</dt>
                <dd className="font-extrabold">{s ? fmtSigned(s.mean_p_aero_w, " W") : "--"}</dd>
              </div>
              <div className="flex justify-between gap-2 border-t border-dashed border-current pt-1.5 text-[11px]">
                <dt className="font-bold">Est. Fluid Loss</dt>
                <dd className="font-extrabold">
                  {s ? `${s.mean_sweat_l_hr} L/hr (${s.total_fluid_loss_l}L / ${s.est_duration_min}m)` : "--"}
                </dd>
              </div>
            </dl>
          </div>
        </div>

        <div className="flex justify-between items-center pt-2.5 border-t border-current">
          <button
            type="button"
            onClick={onCalibrate}
            className="border-[1.5px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] shadow-[3px_3px_0_var(--black-ink)] px-3.5 py-2 font-mono-tech text-xs font-bold uppercase hover:bg-[var(--black-ink)] hover:text-[var(--orange-vivid)] transition-colors cursor-pointer whitespace-nowrap"
          >
            Calibrate Profile
          </button>
          <div className="dossier-barcode" aria-hidden="true" />
        </div>
      </article>
    </section>
  );
};
