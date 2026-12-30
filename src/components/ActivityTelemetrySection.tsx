import React, { useMemo, useState } from "react";
import type { DisciplineMode, RouteSegment, SimulateResponse } from "../types/telemetry";
import { useIsMobile } from "../hooks/useIsMobile";
import { analyzeActivityTelemetry, formatSpeedMetric } from "../utils/telemetryInsights";

interface ActivityTelemetrySectionProps {
  segments: RouteSegment[];
  simData: SimulateResponse | null;
  mode: DisciplineMode;
  children?: React.ReactNode;
}

type ChannelKey = "pace" | "hr" | "cadence" | "wbgt" | "wind";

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
  children,
}) => {
  const [activeChannels, setActiveChannels] = useState<Record<ChannelKey, boolean>>({
    pace: false,
    hr: true,
    cadence: false,
    wbgt: false,
    wind: true,
  });
  const isMobile = useIsMobile();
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
    return children ? <>{children}</> : null;
  }

  const segs = simData.segments;
  const n = segs.length;
  const cumDistM: number[] = [0];
  for (let i = 1; i < n; i++) {
    cumDistM.push(cumDistM[i - 1] + (segs[i - 1].dist_m && segs[i - 1].dist_m! > 0 ? segs[i - 1].dist_m! : 50));
  }
  const totalM = n > 0 ? cumDistM[n - 1] + (segs[n - 1].dist_m && segs[n - 1].dist_m! > 0 ? segs[n - 1].dist_m! : 50) : 0;
  const totalKm = Number((totalM / 1000).toFixed(1));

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
      label: "Perceived Temp",
      color: "#f59e0b",
      unit: "°C",
      available: true,
      getVal: (i) => segs[i]?.wbgt_eff ?? null,
      formatVal: (v) => `${v.toFixed(1)} °C`,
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

  // Light binomial smoothing for display curves only so 50m GPS/turn jitter doesn't obscure trends
  const smoothSeries = (raw: Array<number | null>, passes: number): Array<number | null> => {
    let cur = raw.slice();
    for (let p = 0; p < passes; p++) {
      const next = cur.slice();
      for (let i = 1; i < cur.length - 1; i++) {
        const a = cur[i - 1];
        const b = cur[i];
        const c = cur[i + 1];
        if (a != null && b != null && c != null) {
          next[i] = 0.25 * a + 0.5 * b + 0.25 * c;
        }
      }
      cur = next;
    }
    return cur;
  };

  const channelCount = visibleChannels.length;
  const hasMultiAxis = channelCount >= 2;
  const isMultiOverlay = channelCount >= 3;

  const chartW = isMobile ? 360 : 940;
  const padL = isMobile ? 50 : 68;
  const padR = isMobile ? (hasMultiAxis ? 50 : 12) : hasMultiAxis ? 68 : 20;
  const padTop = 16;
  const padBot = 30;
  const innerW = chartW - padL - padR;
  const innerH = isMobile ? 205 : isMultiOverlay ? 296 : 272;
  const chartH = padTop + innerH + padBot;

  // Precompute domains, smoothed display series, and gently staggered vertical bands on one unified canvas
  const channelScales = visibleChannels.map((ch, idx) => {
    const rawSeries: Array<number | null> = new Array(n);
    const vals: number[] = [];
    for (let i = 0; i < n; i++) {
      const v = ch.getVal(i);
      if (v != null && Number.isFinite(v)) {
        rawSeries[i] = v;
        vals.push(v);
      } else {
        rawSeries[i] = null;
      }
    }
    const passes = ch.key === "wind" || ch.key === "pace" || ch.key === "cadence" ? 2 : 1;
    const displaySeries = smoothSeries(rawSeries, passes);
    const rawMin = vals.length ? Math.min(...vals) : 0;
    const rawMax = vals.length ? Math.max(...vals) : 1;
    const span = Math.max(ch.key === "wbgt" ? 1.5 : ch.key === "pace" ? 0.5 : 5, rawMax - rawMin);
    const pad = span * 0.08;
    const min = rawMin - pad;
    const max = rawMax + pad;

    let bandTop = padTop + 4;
    let bandBottom = padTop + innerH - 4;
    if (channelCount === 2) {
      if (idx === 0) {
        bandTop = padTop + 4;
        bandBottom = padTop + innerH * 0.62;
      } else {
        bandTop = padTop + innerH * 0.42;
        bandBottom = padTop + innerH - 4;
      }
    } else if (channelCount >= 3) {
      // Gently stagger overlapping bands across the single graph so 3–5 curves stay legible
      const bandFrac = Math.max(0.44, 0.62 - (channelCount - 2) * 0.06);
      const stepFrac = (1 - bandFrac) / (channelCount - 1);
      const startFrac = idx * stepFrac;
      bandTop = padTop + 4 + startFrac * (innerH - 8);
      bandBottom = bandTop + bandFrac * (innerH - 8);
    }

    return {
      ch,
      rawMin,
      rawMax,
      min,
      max,
      displaySeries,
      bandTop,
      bandBottom,
    };
  });

  const xForIdx = (i: number) => padL + (i / Math.max(1, n - 1)) * innerW;
  const yForBand = (val: number, min: number, max: number, bandTop: number, bandBottom: number) => {
    const t = Math.max(0, Math.min(1, (val - min) / Math.max(1e-6, max - min)));
    return bandTop + (1 - t) * (bandBottom - bandTop);
  };

  const updateHoverFromClientX = (clientX: number, svgEl: SVGSVGElement) => {
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((clientX - rect.left) / rect.width) * chartW;
    const norm = Math.max(0, Math.min(1, (relX - padL) / innerW));
    setHoverIdx(Math.round(norm * (n - 1)));
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === "touch" && e.buttons === 0) return;
    updateHoverFromClientX(e.clientX, e.currentTarget);
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    updateHoverFromClientX(e.clientX, e.currentTarget);
  };

  const handleTouchMove = (e: React.TouchEvent<SVGSVGElement>) => {
    const touch = e.touches[0];
    if (!touch) return;
    updateHoverFromClientX(touch.clientX, e.currentTarget);
  };

  const activeIdx = hoverIdx !== null && segs[hoverIdx] ? hoverIdx : Math.floor(n / 2);
  const activeSeg = segs[activeIdx];
  const activeKm = ((cumDistM[activeIdx] ?? activeSeg.idx * 50) / 1000).toFixed(2);
  const crosshairX = xForIdx(activeIdx);

  return (
    <section
      id="sec-telemetry-channels"
      className="col-span-12 scroll-mt-12 flex flex-col bg-[var(--white)]"
      aria-label="Activity Telemetry Overlay"
    >
      {children}

      {/* FULL-WIDTH OVERLAID TELEMETRY GRAPH */}
      <div className="bg-[var(--black-carbon)] text-[var(--fixed-paper)] px-4 py-6 sm:px-8 sm:py-7 flex flex-col gap-4">
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2.5 sm:gap-4 border-b border-white/10 pb-3">
          <div>
            <h2 className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-[var(--fixed-white)]">
              Activity Telemetry
            </h2>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar sm:flex-wrap">
            {channels.filter((ch) => ch.available).map((ch) => {
              const active = activeChannels[ch.key];
              return (
                <button
                  key={ch.key}
                  type="button"
                  onClick={() => toggleChannel(ch.key)}
                  aria-pressed={active}
                  className={`min-h-[40px] sm:min-h-[30px] px-3.5 sm:px-2.5 border font-mono-tech text-xs sm:text-[11px] font-bold whitespace-nowrap shrink-0 transition-colors flex items-center gap-1.5 cursor-pointer ${
                    active
                      ? "bg-white/[0.06] text-[var(--fixed-white)]"
                      : "border-white/15 text-[#989a9b] hover:border-white/35 hover:text-[var(--fixed-white)]"
                  }`}
                  style={active ? { borderColor: ch.color } : undefined}
                >
                  <span
                    className="w-2 h-2 inline-block shrink-0"
                    style={{ backgroundColor: ch.color }}
                    aria-hidden="true"
                  />
                  <span>{ch.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* LIVE / SEGMENT VALUE STRIP FOR ACTIVE CHANNELS */}
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-x-6 sm:gap-x-8 gap-y-2 pb-3 border-b border-white/10 font-mono-tech text-xs tabular-nums">
          {channelScales.map(({ ch, rawMin, rawMax }) => {
            const val = ch.getVal(activeIdx);
            return (
              <div key={ch.key}>
                <span className="block text-xs sm:text-[10px] text-[#989a9b]">
                  {ch.label} {hoverIdx !== null ? `@ ${activeKm} km` : "range"}
                </span>
                <strong className="text-base sm:text-sm" style={{ color: ch.color }}>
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
              </div>
            );
          })}
        </div>

        {/* MULTI-CHANNEL TELEMETRY SVG (UNIFIED SINGLE-GRAPH OVERLAY) */}
        <div className="relative">
          <svg
            viewBox={`0 0 ${chartW} ${chartH}`}
            className="w-full cursor-crosshair select-none block h-auto sm:h-[345px] touch-pan-y"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onTouchMove={handleTouchMove}
            onMouseLeave={() => {
              if (!isMobile) setHoverIdx(null);
            }}
            role="img"
            aria-label="Overlaid pace, heart rate, cadence, perceived temperature, and wind relief graph"
          >
            <defs>
              {channelScales.map(({ ch }) => (
                <linearGradient
                  key={ch.key}
                  id={`telemetry-fill-${ch.key}`}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop offset="0%" stopColor={ch.color} stopOpacity="0.2" />
                  <stop offset="100%" stopColor={ch.color} stopOpacity="0.02" />
                </linearGradient>
              ))}
            </defs>

            {/* Unified plot canvas for all active channels */}
            <g>
              <rect
                x={padL}
                y={padTop}
                width={innerW}
                height={innerH}
                fill="#111110"
                stroke="#2a2a27"
                strokeWidth="1"
              />
              {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                const y = padTop + t * innerH;
                return (
                  <line
                    key={t}
                    x1={padL}
                    y1={y}
                    x2={padL + innerW}
                    y2={y}
                    stroke="#242422"
                    strokeWidth="1"
                    strokeDasharray={t === 0 || t === 1 ? undefined : "3 3"}
                  />
                );
              })}
              {/* Clean left Y-axis (channel 0) and right Y-axis (channel 1) without overlapping labels */}
              {channelScales.slice(0, 2).map(({ ch, min, max, bandTop, bandBottom }, idx) => {
                const isRight = idx === 1;
                const xPos = isRight ? padL + innerW + (isMobile ? 5 : 8) : padL - (isMobile ? 5 : 8);
                const anchor = isRight ? "start" : "end";
                const fracList = isMobile
                  ? [0, 1]
                  : hasMultiAxis
                    ? [0, 0.5, 1]
                    : [0, 0.25, 0.5, 0.75, 1];
                return (
                  <g key={`axis-${ch.key}`}>
                    {fracList.map((f) => {
                      const val = max - f * (max - min);
                      const y = bandTop + f * (bandBottom - bandTop);
                      const compactText = isMobile
                        ? ch.key === "hr"
                          ? `${Math.round(val)}`
                          : ch.key === "wind"
                            ? `${val.toFixed(1)}`
                            : ch.key === "wbgt"
                              ? `${val.toFixed(0)}°`
                              : ch.formatVal(val).replace(/\s*(bpm|m\/s|spm|rpm)$/i, "")
                        : ch.formatVal(val);
                      return (
                        <text
                          key={f}
                          x={xPos}
                          y={y + 3}
                          textAnchor={anchor}
                          fill={ch.color}
                          fillOpacity="0.92"
                          fontSize={isMobile ? "12" : "9.5"}
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {compactText}
                        </text>
                      );
                    })}
                  </g>
                );
              })}
            </g>

            {/* Vertical distance gridlines */}
            {[0.25, 0.5, 0.75].map((frac) => (
              <line
                key={`vgrid-${frac}`}
                x1={padL + frac * innerW}
                y1={padTop}
                x2={padL + frac * innerW}
                y2={padTop + innerH}
                stroke="#222220"
                strokeWidth="1"
                strokeDasharray="3 4"
              />
            ))}

            {/* Overlaid curves with crisp dark separation halos */}
            {channelScales.map(({ ch, min, max, displaySeries, bandTop, bandBottom }, idx) => {
              const coords: Array<{ x: number; y: number }> = [];
              for (let i = 0; i < n; i++) {
                const v = displaySeries[i];
                if (v != null && Number.isFinite(v)) {
                  coords.push({
                    x: xForIdx(i),
                    y: yForBand(v, min, max, bandTop, bandBottom),
                  });
                }
              }
              if (coords.length < 2) return null;
              const linePts = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
              const baseFillY = padTop + innerH;
              const areaPts = `${coords[0].x.toFixed(1)},${baseFillY.toFixed(1)} ${linePts} ${coords[
                coords.length - 1
              ].x.toFixed(1)},${baseFillY.toFixed(1)}`;
              const showFill = channelCount === 1 || (channelCount === 2 && idx === 1);
              const activeVal = displaySeries[activeIdx] ?? ch.getVal(activeIdx);

              return (
                <g key={ch.key}>
                  {showFill && (
                    <polygon fill={`url(#telemetry-fill-${ch.key})`} points={areaPts} />
                  )}
                  <polyline
                    fill="none"
                    stroke="#121211"
                    strokeWidth={isMultiOverlay ? "3.6" : "4.4"}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    strokeOpacity="0.9"
                    points={linePts}
                  />
                  <polyline
                    fill="none"
                    stroke={ch.color}
                    strokeWidth={isMultiOverlay ? "2.0" : "2.4"}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    strokeOpacity="0.96"
                    points={linePts}
                  />
                  {activeVal != null && Number.isFinite(activeVal) && (
                    <circle
                      cx={crosshairX}
                      cy={yForBand(activeVal, min, max, bandTop, bandBottom)}
                      r={isMultiOverlay ? "3.8" : "4.2"}
                      fill={ch.color}
                      stroke="#ffffff"
                      strokeWidth="1.4"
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
            {(isMobile ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((frac) => (
              <text
                key={frac}
                x={padL + frac * innerW}
                y={chartH - 8}
                textAnchor={frac === 0 ? "start" : frac === 1 ? "end" : "middle"}
                fill="#b4b6b8"
                fontSize={isMobile ? "12" : "10"}
                fontFamily="JetBrains Mono, monospace"
              >
                {(frac * totalKm).toFixed(1)} km
              </text>
            ))}
          </svg>

          {/* Compact floating HUD readout on hover (desktop only; mobile uses the readable strip above) */}
          {hoverIdx !== null && (
            <div
              className="hidden sm:block pointer-events-none absolute top-3 z-10 bg-[#040301]/95 border border-[var(--grey-mid)] px-3 py-2 font-mono-tech text-[11px] tabular-nums min-w-[175px]"
              style={
                activeIdx > n * 0.65
                  ? { left: "78px" }
                  : { right: hasMultiAxis ? "78px" : "28px" }
              }
            >
              <div className="font-bold text-[var(--fixed-white)] border-b border-[#3a3a3e] pb-1 mb-1">
                {activeKm} km · Seg #{activeSeg.idx}
              </div>
              <div className="space-y-0.5">
                {channelScales.map(({ ch }) => {
                  const val = ch.getVal(activeIdx);
                  return (
                    <div key={ch.key} className="flex justify-between gap-3">
                      <span style={{ color: ch.color }}>{ch.label}</span>
                      <strong className="text-[var(--fixed-white)]">
                        {val != null ? ch.formatVal(val) : "--"}
                      </strong>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-white/10 flex flex-wrap justify-between sm:justify-end items-center gap-2 font-mono-tech text-xs sm:text-[11px] text-[#b4b6b8] tabular-nums">
          <span>
            Air <strong className="text-[var(--fixed-white)]">{activeSeg.ta_c}°C</strong> · Perceived{" "}
            <strong className="text-[var(--fixed-white)]">{activeSeg.wbgt_eff}°C</strong> · Wind{" "}
            <strong className="text-[#22d3ee]">{activeSeg.v_app_ms} m/s</strong>
            {activeSeg.deadzone && (
              <strong className="text-[var(--orange-vivid)]"> · [Dead-zone]</strong>
            )}
          </span>
        </div>
      </div>
    </section>
  );
};
