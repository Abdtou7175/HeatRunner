import React, { useMemo, useState } from "react";
import type { DisciplineMode, RouteSegment, SimulateResponse } from "../types/telemetry";
import { analyzeActivityTelemetry, formatSpeedMetric } from "../utils/telemetryInsights";

interface ActivityTelemetrySectionProps {
  segments: RouteSegment[];
  simData: SimulateResponse | null;
  mode: DisciplineMode;
  useDynamicPace: boolean;
  onToggleDynamicPace: (next: boolean) => void;
}

type ChannelKey = "pace" | "hr" | "cadence" | "wbgt" | "storage" | "wind";

interface ChannelDef {
  key: ChannelKey;
  label: string;
  color: string;
  unit: string;
  available: boolean;
  getVal: (idx: number) => number | null;
  formatVal: (v: number) => string;
}

export const ActivityTelemetrySection: React.FC<ActivityTelemetrySectionProps> = ({
  segments,
  simData,
  mode,
  useDynamicPace,
  onToggleDynamicPace,
}) => {
  const [activeChannels, setActiveChannels] = useState<Record<ChannelKey, boolean>>({
    pace: true,
    hr: true,
    cadence: true,
    wbgt: true,
    storage: false,
    wind: false,
  });
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const analysis = useMemo(() => {
    if (!simData || simData.segments.length < 2) return null;
    return analyzeActivityTelemetry({
      rawSegments: segments,
      simData,
      mode,
    });
  }, [segments, simData, mode]);

  if (!simData || !analysis) {
    return null;
  }

  const segs = simData.segments;
  const n = segs.length;
  const totalKm = Number(((n * 50) / 1000).toFixed(1));

  const channels: ChannelDef[] = [
    {
      key: "pace",
      label: mode === "running" ? "Pace" : "Speed",
      color: "#38bdf8",
      unit: mode === "running" ? "/km" : "km/h",
      available: true,
      getVal: (i) => segs[i]?.v_seg_ms ?? null,
      formatVal: (v) => formatSpeedMetric(v, mode),
    },
    {
      key: "hr",
      label: "Heart Rate",
      color: "#f8521e",
      unit: "bpm",
      available: analysis.hasHr,
      getVal: (i) => {
        const h = segs[i]?.hr;
        return h != null && h > 25 ? h : null;
      },
      formatVal: (v) => `${Math.round(v)} bpm`,
    },
    {
      key: "cadence",
      label: "Cadence",
      color: "#e4daad",
      unit: analysis.cadenceUnit,
      available: analysis.hasCadence,
      getVal: (i) => {
        const c = segs[i]?.cadence;
        return c != null && c > 20 ? c : null;
      },
      formatVal: (v) => `${Math.round(v)} ${analysis.cadenceUnit}`,
    },
    {
      key: "wbgt",
      label: "WBGT",
      color: "#f59e0b",
      unit: "°C",
      available: true,
      getVal: (i) => segs[i]?.wbgt_eff ?? null,
      formatVal: (v) => `${v.toFixed(1)} °C`,
    },
    {
      key: "storage",
      label: "Heat Storage",
      color: "#fb7185",
      unit: "W",
      available: true,
      getVal: (i) => segs[i]?.s_net_w ?? null,
      formatVal: (v) => `${v > 0 ? "+" : ""}${Math.round(v)} W`,
    },
    {
      key: "wind",
      label: "Wind Relief",
      color: "#22d3ee",
      unit: "m/s",
      available: true,
      getVal: (i) => segs[i]?.v_app_ms ?? null,
      formatVal: (v) => `${v.toFixed(1)} m/s`,
    },
  ];

  const enabledChannels = channels.filter((c) => c.available && activeChannels[c.key]);
  const visibleChannels = enabledChannels.length > 0 ? enabledChannels : [channels[0]];

  const toggleChannel = (key: ChannelKey) => {
    setActiveChannels((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      const count = channels.filter((c) => c.available && next[c.key]).length;
      if (count === 0) return prev; // Keep at least one channel visible
      return next;
    });
  };

  // Precompute normalized domains for each visible channel
  const channelScales = visibleChannels.map((ch) => {
    const vals: number[] = [];
    for (let i = 0; i < n; i++) {
      const v = ch.getVal(i);
      if (v != null && Number.isFinite(v)) vals.push(v);
    }
    const rawMin = vals.length ? Math.min(...vals) : 0;
    const rawMax = vals.length ? Math.max(...vals) : 1;
    const span = Math.max(ch.key === "wbgt" ? 1.5 : ch.key === "pace" ? 0.5 : 5, rawMax - rawMin);
    const pad = span * 0.08;
    const min = rawMin - pad;
    const max = rawMax + pad;
    return {
      ch,
      rawMin,
      rawMax,
      min,
      max,
    };
  });

  const chartW = 940;
  const chartH = 310;
  const padL = visibleChannels.length === 1 ? 64 : 22;
  const padR = 18;
  const padTop = 18;
  const padBot = 30;
  const innerW = chartW - padL - padR;
  const innerH = chartH - padTop - padBot;

  const xForIdx = (i: number) => padL + (i / Math.max(1, n - 1)) * innerW;
  const yForNorm = (val: number, min: number, max: number) => {
    const t = Math.max(0, Math.min(1, (val - min) / Math.max(1e-6, max - min)));
    return padTop + (1 - t) * innerH;
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * chartW;
    const norm = Math.max(0, Math.min(1, (relX - padL) / innerW));
    setHoverIdx(Math.round(norm * (n - 1)));
  };

  const activeIdx = hoverIdx !== null && segs[hoverIdx] ? hoverIdx : Math.floor(n / 2);
  const activeSeg = segs[activeIdx];
  const activeKm = ((activeSeg.idx * 50) / 1000).toFixed(2);
  const activeRaw = segments[activeIdx];
  const singleScale = channelScales.length === 1 ? channelScales[0] : null;
  const crosshairX = xForIdx(activeIdx);

  return (
    <section
      id="sec-telemetry-channels"
      className="col-span-12 flex flex-col gap-[1px] bg-[var(--black-ink)]"
      aria-label="Activity Telemetry Overlay"
    >
      {/* FULL-WIDTH OVERLAID TELEMETRY GRAPH */}
      <div className="bg-[var(--black-carbon)] text-[var(--grey-paper)] p-5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--grey-dark)] pb-3">
          <div>
            <h2 className="font-display text-lg font-extrabold uppercase tracking-tight text-[var(--white)]">
              Activity Telemetry Overlay (0 – {totalKm} km)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {channels.map((ch) => {
              const active = ch.available && activeChannels[ch.key];
              return (
                <button
                  key={ch.key}
                  type="button"
                  disabled={!ch.available}
                  onClick={() => toggleChannel(ch.key)}
                  className={`border px-2.5 py-1.5 font-mono-tech text-[11px] font-bold uppercase whitespace-nowrap shrink-0 transition-colors flex items-center gap-1.5 ${
                    !ch.available
                      ? "border-[var(--grey-dark)] text-[var(--grey-mid)] opacity-45 cursor-not-allowed"
                      : active
                        ? "bg-[#191918] text-[var(--white)] cursor-pointer"
                        : "border-[var(--grey-dark)] text-[#989a9b] hover:text-[var(--white)] cursor-pointer"
                  }`}
                  style={active ? { borderColor: ch.color } : undefined}
                >
                  <span
                    className="w-2 h-2 inline-block shrink-0"
                    style={{ backgroundColor: ch.available ? ch.color : "#6a6c6f" }}
                  />
                  <span>
                    {ch.label}
                    {!ch.available ? " (N/A)" : ""}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* LIVE / SEGMENT VALUE STRIP FOR ACTIVE CHANNELS */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 py-1.5 border-b border-[var(--grey-dark)] font-mono-tech text-xs tabular-nums">
          {channelScales.map(({ ch, rawMin, rawMax }) => {
            const val = ch.getVal(activeIdx);
            return (
              <div key={ch.key}>
                <span className="block text-[10px] text-[#989a9b] uppercase">
                  {ch.label} {hoverIdx !== null ? `@ ${activeKm}km` : "Range"}
                </span>
                <strong className="text-sm" style={{ color: ch.color }}>
                  {hoverIdx !== null
                    ? val != null
                      ? ch.formatVal(val)
                      : "--"
                    : ch.key === "pace"
                      ? formatSpeedMetric(analysis.meanSpeedMs, mode)
                      : ch.key === "hr" && analysis.hrMean
                        ? `${analysis.hrMean} bpm`
                        : ch.key === "cadence" && analysis.cadenceMean
                          ? `${analysis.cadenceMean} ${analysis.cadenceUnit}`
                          : `${ch.formatVal(rawMin)} – ${ch.formatVal(rawMax)}`}
                </strong>
                {hoverIdx === null && (
                  <span className="block text-[10px] text-[#7c7e80]">
                    {ch.formatVal(rawMin)} – {ch.formatVal(rawMax)}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        {/* SINGLE OVERLAID MULTI-CHANNEL SVG */}
        <div className="relative">
          <svg
            viewBox={`0 0 ${chartW} ${chartH}`}
            className="w-full h-[300px] sm:h-[330px] cursor-crosshair select-none block"
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverIdx(null)}
            role="img"
            aria-label="Overlaid pace, heart rate, cadence, WBGT, heat storage, and wind relief graph"
          >
            <rect
              x={padL}
              y={padTop}
              width={innerW}
              height={innerH}
              fill="#121211"
              stroke="#272725"
              strokeWidth="1"
            />

            {/* Subtle horizontal reference lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((t) => {
              const y = padTop + t * innerH;
              const singleLabel = singleScale
                ? singleScale.ch.formatVal(
                    singleScale.max - t * (singleScale.max - singleScale.min)
                  )
                : null;
              return (
                <g key={t}>
                  <line
                    x1={padL}
                    y1={y}
                    x2={padL + innerW}
                    y2={y}
                    stroke="#242422"
                    strokeWidth="1"
                    strokeDasharray={t === 0 || t === 1 ? undefined : "3 3"}
                  />
                  {singleLabel && (
                    <text
                      x={padL - 6}
                      y={y + 3}
                      textAnchor="end"
                      fill="#989a9b"
                      fontSize="9.5"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {singleLabel}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Overlaid curves */}
            {channelScales.map(({ ch, min, max }) => {
              const pts: string[] = [];
              for (let i = 0; i < n; i++) {
                const v = ch.getVal(i);
                if (v != null && Number.isFinite(v)) {
                  pts.push(`${xForIdx(i).toFixed(1)},${yForNorm(v, min, max).toFixed(1)}`);
                }
              }
              if (pts.length < 2) return null;
              const activeVal = ch.getVal(activeIdx);
              return (
                <g key={ch.key}>
                  <polyline
                    fill="none"
                    stroke={ch.color}
                    strokeWidth={visibleChannels.length <= 2 ? "2.3" : "1.9"}
                    strokeOpacity="0.92"
                    points={pts.join(" ")}
                  />
                  {activeVal != null && Number.isFinite(activeVal) && (
                    <circle
                      cx={crosshairX}
                      cy={yForNorm(activeVal, min, max)}
                      r="4"
                      fill={ch.color}
                      stroke="#ffffff"
                      strokeWidth="1.2"
                    />
                  )}
                </g>
              );
            })}

            {/* Dead-zone ticks along chart baseline */}
            {segs.map((seg, i) =>
              seg.deadzone ? (
                <rect
                  key={seg.idx}
                  x={xForIdx(i) - 1}
                  y={padTop + innerH - 4}
                  width="3"
                  height="4"
                  fill="#f8521e"
                />
              ) : null
            )}

            {/* Vertical crosshair */}
            <line
              x1={crosshairX}
              y1={padTop}
              x2={crosshairX}
              y2={padTop + innerH}
              stroke="#f5f5f3"
              strokeWidth="1"
              strokeDasharray="3 3"
              strokeOpacity="0.7"
            />

            {/* Distance ticks */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => (
              <text
                key={frac}
                x={padL + frac * innerW}
                y={chartH - 9}
                textAnchor={frac === 0 ? "start" : frac === 1 ? "end" : "middle"}
                fill="#b4b6b8"
                fontSize="10"
                fontFamily="JetBrains Mono, monospace"
              >
                {(frac * totalKm).toFixed(1)} km
              </text>
            ))}
          </svg>

          {/* Compact floating HUD readout on hover */}
          {hoverIdx !== null && (
            <div
              className="pointer-events-none absolute top-3 z-10 bg-[#040301]/95 border border-[var(--grey-mid)] px-3 py-2 font-mono-tech text-[11px] tabular-nums min-w-[175px]"
              style={
                activeIdx > n * 0.65
                  ? { left: "16px" }
                  : { right: "16px" }
              }
            >
              <div className="font-bold text-[var(--white)] border-b border-[var(--grey-dark)] pb-1 mb-1">
                KM {activeKm} · SEG #{activeSeg.idx}
              </div>
              <div className="space-y-0.5">
                {channelScales.map(({ ch }) => {
                  const val = ch.getVal(activeIdx);
                  return (
                    <div key={ch.key} className="flex justify-between gap-3">
                      <span style={{ color: ch.color }}>{ch.label}</span>
                      <strong className="text-[var(--white)]">
                        {val != null ? ch.formatVal(val) : "--"}
                      </strong>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="pt-2 border-t border-[var(--grey-dark)] flex flex-wrap justify-between gap-2 font-mono-tech text-[11px] text-[#b4b6b8] tabular-nums">
          <span>
            SEG #{activeSeg.idx} · KM {activeKm} ({activeSeg.surface.toUpperCase()} · ALB{" "}
            {activeSeg.albedo}) · ELE {activeSeg.ele.toFixed(0)}m (
            {activeRaw ? `${(activeRaw.grade * 100).toFixed(1)}%` : "0.0%"})
          </span>
          <span>
            Air <strong className="text-[var(--white)]">{activeSeg.ta_c}°C</strong> · WBGT{" "}
            <strong className="text-[var(--white)]">{activeSeg.wbgt_eff}°C</strong> · S_net{" "}
            <strong className="text-[var(--orange-safety)]">{activeSeg.s_net_w} W</strong> · v_app{" "}
            <strong className="text-[#22d3ee]">{activeSeg.v_app_ms} m/s</strong>
            {activeSeg.deadzone && (
              <strong className="text-[var(--orange-vivid)]"> · [DEAD-ZONE]</strong>
            )}
          </span>
        </div>
      </div>

      {/* FULL-WIDTH STACKED BIOMETRIC INSIGHTS */}
      <div className="bg-[var(--white)] text-[var(--black-ink)] p-5 flex flex-col gap-4">
        <div className="font-mono-tech text-xs font-bold uppercase text-[var(--grey-dark)] border-b border-[var(--black-ink)] pb-2 flex justify-between items-center">
          <span>Biometric Effort Insights</span>
          <span className="text-[11px] text-[var(--cobalt)]">
            {analysis.hasHr && analysis.hasCadence
              ? "PACE · HR · CAD"
              : analysis.hasHr
                ? "PACE · HR"
                : "PACE STREAM"}
          </span>
        </div>

        <div className="flex flex-col divide-y divide-dashed divide-[var(--grey-paper)]">
          {analysis.insights.map((card, i) => (
            <div key={card.label} className={i === 0 ? "pb-3" : "py-3 first:pt-0 last:pb-0"}>
              <div className="font-mono-tech text-[10px] font-bold uppercase text-[var(--grey-mid)]">
                {card.label}
              </div>
              <div className="font-display text-sm font-extrabold uppercase leading-snug mt-0.5">
                {card.headline}
              </div>
              <p className="text-xs leading-relaxed text-[#1d1d1b] mt-1">{card.detail}</p>
            </div>
          ))}
        </div>

        <div className="pt-3 border-t border-[var(--black-ink)] flex flex-wrap items-center justify-between gap-3">
          <div className="font-mono-tech text-[11px] leading-tight">
            <strong className="block uppercase">Per-Segment Real Pace</strong>
            <span className="text-[var(--grey-dark)]">
              {analysis.hasRecordedPace
                ? useDynamicPace
                  ? "Active in solver & matrix"
                  : "Disabled (fixed slider)"
                : "No pace stream (fixed)"}
            </span>
          </div>
          <button
            type="button"
            disabled={!analysis.hasRecordedPace}
            onClick={() => onToggleDynamicPace(!useDynamicPace)}
            className={`border-[1.5px] border-[var(--black-ink)] px-3 py-1.5 font-mono-tech text-xs font-bold uppercase whitespace-nowrap shrink-0 transition-colors ${
              !analysis.hasRecordedPace
                ? "bg-[#d0d0cc] text-[var(--grey-mid)] cursor-not-allowed"
                : useDynamicPace
                  ? "bg-[var(--orange-safety)] text-[var(--black-ink)] cursor-pointer hover:bg-[var(--black-ink)] hover:text-[var(--orange-vivid)]"
                  : "bg-[var(--grey-paper)] text-[var(--black-ink)] cursor-pointer hover:bg-[var(--black-ink)] hover:text-[var(--white)]"
            }`}
          >
            {useDynamicPace && analysis.hasRecordedPace ? "Dynamic: ON" : "Dynamic: OFF"}
          </button>
        </div>
      </div>
    </section>
  );
};
