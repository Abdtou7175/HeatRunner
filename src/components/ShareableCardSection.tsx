import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Download, Share2 } from "lucide-react";
import type { DisciplineMode, SimulateResponse } from "../types/telemetry";
import {
  computeHeatPaceAnalysis,
  detectRouteHotSpots,
  formatElapsedTime,
  formatPaceOrSpeedValue,
  getRouteSegmentColor,
} from "../utils/heatInsights";
import { analyzeRouteGeometry } from "../utils/routeGeometry";

interface ShareableCardSectionProps {
  simData: SimulateResponse | null;
  routeName: string;
  dateIso: string;
  startHour: number;
  tzLabel: string;
  targetSpeedMs: number;
  mode: DisciplineMode;
}

type CardFormat = "square" | "story";
type CardTheme = "dark" | "light";
type CardColorMode = "wind" | "wbgt";

function formatClock(hourFloat: number): string {
  const totalMin = Math.round(hourFloat * 60);
  const h24 = Math.floor(totalMin / 60) % 24;
  const mins = totalMin % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mins).padStart(2, "0")} ${suffix}`;
}

function formatReadableDate(dateIso: string): string {
  const parts = dateIso.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateIso;
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  return dt.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function slugifyRouteName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/\([^)]*\)/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "route"
  );
}

function truncateCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 3 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

export const ShareableCardSection: React.FC<ShareableCardSectionProps> = ({
  simData,
  routeName,
  dateIso,
  startHour,
  tzLabel,
  targetSpeedMs,
  mode,
}) => {
  const [format, setFormat] = useState<CardFormat>("square");
  const [theme, setTheme] = useState<CardTheme>("dark");
  const [colorMode, setColorMode] = useState<CardColorMode>("wind");
  const [showHr, setShowHr] = useState(true);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [downloadStatus, setDownloadStatus] = useState<string | null>(null);
  const [fontsLoaded, setFontsLoaded] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let active = true;
    if (document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (active) setFontsLoaded(true);
      });
    } else {
      setFontsLoaded(true);
    }
    return () => {
      active = false;
    };
  }, []);

  const geometry = useMemo(() => {
    if (!simData?.segments.length) return null;
    return analyzeRouteGeometry(simData.segments, true);
  }, [simData]);

  const hotSpots = useMemo(() => {
    if (!simData?.segments.length) return null;
    return detectRouteHotSpots(simData.segments);
  }, [simData]);

  const paceAnalysis = useMemo(() => {
    if (!simData) return null;
    const effSpeed = simData.summary.mean_speed_ms || targetSpeedMs;
    return computeHeatPaceAnalysis(simData.summary, effSpeed, mode);
  }, [simData, targetSpeedMs, mode]);

  const { hasHr, avgHr, maxHr, hasCadence, avgCadence, maxCadence, totalDurationSec } =
    useMemo(() => {
      if (!simData?.segments.length) {
        return {
          hasHr: false,
          avgHr: null as number | null,
          maxHr: null as number | null,
          hasCadence: false,
          avgCadence: null as number | null,
          maxCadence: null as number | null,
          totalDurationSec: 0,
        };
      }
      const n = simData.segments.length;
      const minSamples = Math.max(3, Math.floor(n * 0.25));

      const hrs = simData.segments
        .map((s) => s.hr)
        .filter((v): v is number => v != null && Number.isFinite(v) && v > 30);
      const hrOk = hrs.length >= minSamples;
      const meanHr = hrOk ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null;
      const peakHr = hrOk ? Math.round(Math.max(...hrs)) : null;

      const cads = simData.segments
        .map((s) => s.cadence)
        .filter((v): v is number => v != null && Number.isFinite(v) && v > 20);
      const cadOk = cads.length >= minSamples;
      const meanCad = cadOk ? Math.round(cads.reduce((a, b) => a + b, 0) / cads.length) : null;
      const peakCad = cadOk ? Math.round(Math.max(...cads)) : null;

      let durSec = 0;
      for (const s of simData.segments) {
        durSec += 50 / Math.max(0.5, s.v_seg_ms || targetSpeedMs || 3.0);
      }

      return {
        hasHr: hrOk,
        avgHr: meanHr,
        maxHr: peakHr,
        hasCadence: cadOk,
        avgCadence: meanCad,
        maxCadence: peakCad,
        totalDurationSec: Math.round(durSec),
      };
    }, [simData, targetSpeedMs]);

  const renderCard = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !simData || !geometry || !paceAnalysis) return;

    const isStory = format === "story";
    const W = 1080;
    const H = isStory ? 1920 : 1080;
    canvas.width = W;
    canvas.height = H;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const isDark = theme === "dark";
    const palette = isDark
      ? {
          bg: "#0f0f0f",
          panel: "#171719",
          mapBg: "#0a0a0b",
          border: "#2f3033",
          strongBorder: "#f5f5f3",
          ink: "#f5f5f3",
          muted: "#a1a4a9",
          accent: "#f8521e",
          highlightBg: "#e4daad",
          highlightInk: "#040301",
          grid: "rgba(255,255,255,0.06)",
        }
      : {
          bg: "#f5f5f3",
          panel: "#ffffff",
          mapBg: "#111214",
          border: "#040301",
          strongBorder: "#040301",
          ink: "#040301",
          muted: "#4b4d50",
          accent: "#f15007",
          highlightBg: "#e4daad",
          highlightInk: "#040301",
          grid: "rgba(255,255,255,0.07)",
        };

    const pad = 64;
    const contentW = W - pad * 2;

    // Outer background + crisp poster frame
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = palette.strongBorder;
    ctx.lineWidth = 4;
    ctx.strokeRect(20, 20, W - 40, H - 40);

    // 1. Header Bar: HeatRunner brand + date/time
    let y = pad + 4;
    ctx.fillStyle = palette.accent;
    ctx.fillRect(pad, y + 2, 22, 22);

    ctx.fillStyle = palette.ink;
    ctx.font = "800 32px 'Plus Jakarta Sans', sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("HeatRunner", pad + 36, y + 24);

    ctx.fillStyle = palette.muted;
    ctx.font = "600 22px 'JetBrains Mono', monospace";
    ctx.textAlign = "right";
    const dateLine = `${formatReadableDate(dateIso)} · ${formatClock(startHour)} ${tzLabel}`;
    ctx.fillText(dateLine, W - pad, y + 22);

    y += 46;
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(W - pad, y);
    ctx.stroke();

    // 2. Route Title + subtitle
    y += 50;
    const cleanTitle = routeName.replace(/\s*\([^)]*km\)\s*$/i, "").trim() || "Activity Route";
    ctx.fillStyle = palette.ink;
    ctx.font = isStory
      ? "800 50px 'Plus Jakarta Sans', sans-serif"
      : "800 42px 'Plus Jakarta Sans', sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(truncateCanvasText(ctx, cleanTitle, contentW), pad, y);

    y += 34;
    const totalKm = (geometry.totalDistM / 1000).toFixed(1);
    const sportLabel = mode === "cycling" ? "Cycling" : "Running";
    ctx.fillStyle = palette.muted;
    ctx.font = "600 22px 'JetBrains Mono', monospace";
    ctx.fillText(
      `${totalKm} km · ${sportLabel} · ${simData.summary.ele_gain_m} m elev gain`,
      pad,
      y
    );

    // 3. Route Map Panel
    y += 28;
    const mapH = isStory ? 760 : 395;
    const mapX = pad;
    const mapY = y;
    const mapW = contentW;

    ctx.fillStyle = palette.mapBg;
    ctx.fillRect(mapX, mapY, mapW, mapH);
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2;
    ctx.strokeRect(mapX, mapY, mapW, mapH);

    // Map subtle grid
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    const gStep = 56;
    ctx.beginPath();
    for (let gx = mapX + gStep; gx < mapX + mapW; gx += gStep) {
      ctx.moveTo(gx, mapY);
      ctx.lineTo(gx, mapY + mapH);
    }
    for (let gy = mapY + gStep; gy < mapY + mapH; gy += gStep) {
      ctx.moveTo(mapX, gy);
      ctx.lineTo(mapX + mapW, gy);
    }
    ctx.stroke();

    // Project route into map panel
    const segs = geometry.segments;
    if (segs.length >= 2) {
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLon = Infinity;
      let maxLon = -Infinity;
      for (const s of segs) {
        if (s.visLat < minLat) minLat = s.visLat;
        if (s.visLat > maxLat) maxLat = s.visLat;
        if (s.visLon < minLon) minLon = s.visLon;
        if (s.visLon > maxLon) maxLon = s.visLon;
      }
      const midLat = (minLat + maxLat) * 0.5;
      const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
      const spanLon = Math.max(1e-5, (maxLon - minLon) * cosLat);
      const spanLat = Math.max(1e-5, maxLat - minLat);

      const mPadX = 72;
      const mPadTop = 58;
      const mPadBot = 78;
      const usableW = mapW - mPadX * 2;
      const usableH = mapH - mPadTop - mPadBot;
      const scale = Math.min(usableW / spanLon, usableH / spanLat);
      const drawnW = spanLon * scale;
      const drawnH = spanLat * scale;
      const ox = mapX + (mapW - drawnW) * 0.5;
      const oy = mapY + mPadTop + (usableH - drawnH) * 0.5;

      const pts = segs.map((s) => ({
        x: ox + (s.visLon - minLon) * cosLat * scale,
        y: oy + (maxLat - s.visLat) * scale,
      }));

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // Casing
      ctx.strokeStyle = "rgba(0,0,0,0.9)";
      ctx.lineWidth = isStory ? 18 : 14;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();

      // Colored route segments
      ctx.lineWidth = isStory ? 10 : 8;
      for (let i = 0; i < segs.length - 1; i++) {
        ctx.strokeStyle = getRouteSegmentColor(segs[i], colorMode);
        ctx.beginPath();
        ctx.moveTo(pts[i].x, pts[i].y);
        ctx.lineTo(pts[i + 1].x, pts[i + 1].y);
        ctx.stroke();
      }

      // Subtle hot-spot marker at peak heat stretch
      if (hotSpots) {
        const hp = pts[hotSpots.hottest.midIdx];
        if (hp) {
          ctx.fillStyle = "rgba(248, 82, 30, 0.3)";
          ctx.beginPath();
          ctx.arc(hp.x, hp.y, 20, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#f8521e";
          ctx.strokeStyle = "#ffffff";
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(hp.x, hp.y, 9, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }

      // Start & Finish square pins
      const drawPin = (pt: { x: number; y: number }, text: string, bg: string, fg: string) => {
        ctx.fillStyle = bg;
        ctx.fillRect(pt.x - 14, pt.y - 14, 28, 28);
        ctx.strokeStyle = "#040301";
        ctx.lineWidth = 2;
        ctx.strokeRect(pt.x - 14, pt.y - 14, 28, 28);
        ctx.fillStyle = fg;
        ctx.font = "700 16px 'JetBrains Mono', monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(text, pt.x, pt.y + 1);
      };
      drawPin(pts[0], "S", "#e4daad", "#040301");
      drawPin(pts[pts.length - 1], "F", "#252525", "#f5f5f3");

      // Color ramp legend along bottom-left of map panel
      const legX = mapX + 24;
      const legY = mapY + mapH - 40;
      const legW = 240;
      const legH = 12;
      const grad = ctx.createLinearGradient(legX, 0, legX + legW, 0);
      if (colorMode === "wind") {
        grad.addColorStop(0, "#b91c1c");
        grad.addColorStop(0.25, "#f97316");
        grad.addColorStop(0.45, "#f8fafc");
        grad.addColorStop(0.75, "#2589e6");
        grad.addColorStop(1, "#143bb8");
      } else {
        grad.addColorStop(0, "#9ca3af");
        grad.addColorStop(0.35, "#e4daad");
        grad.addColorStop(0.65, "#f59e0b");
        grad.addColorStop(1, "#f15007");
      }
      ctx.fillStyle = grad;
      ctx.fillRect(legX, legY, legW, legH);
      ctx.strokeStyle = "rgba(255,255,255,0.25)";
      ctx.lineWidth = 1;
      ctx.strokeRect(legX, legY, legW, legH);

      ctx.fillStyle = "#d7d8d8";
      ctx.font = "600 16px 'JetBrains Mono', monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        colorMode === "wind" ? "Low airflow  →  Cool headwind" : "Cooler  →  Peak heat",
        legX + legW + 16,
        legY + 6
      );

      ctx.restore();
    }

    // 4. Metric Grid (6 cards: 3x2 on square, 2x3 on story)
    y = mapY + mapH + (isStory ? 44 : 28);
    const cols = isStory ? 2 : 3;
    const rows = isStory ? 3 : 2;
    const gap = 20;
    const cardW = (contentW - gap * (cols - 1)) / cols;
    const cardH = isStory ? 205 : 138;

    const cadUnit = mode === "cycling" ? "rpm" : "spm";
    const showHrCard = showHr && hasHr && avgHr != null;

    const hrSlot = showHrCard
      ? {
          label: "Avg heart rate",
          value: `${avgHr} bpm`,
          sub: maxHr != null ? `Peak ${maxHr} bpm` : "Recorded telemetry",
        }
      : {
          label: "Elevation gain",
          value: `${simData.summary.ele_gain_m} m`,
          sub: `Peak ${simData.summary.ele_max_m} m`,
        };

    const cadenceSlot =
      hasCadence && avgCadence != null
        ? {
            label: "Avg cadence",
            value: `${avgCadence} ${cadUnit}`,
            sub: maxCadence != null ? `Peak ${maxCadence} ${cadUnit}` : "Avg rhythm",
          }
        : showHrCard
          ? {
              label: "Elevation gain",
              value: `${simData.summary.ele_gain_m} m`,
              sub: `Peak ${simData.summary.ele_max_m} m`,
            }
          : {
              label: "Est. fluid loss",
              value: `${simData.summary.total_fluid_loss_l.toFixed(2)} L`,
              sub: `${simData.summary.mean_sweat_l_hr.toFixed(1)} L/hr sweat`,
            };

    // Top 3 = core performance stats (Time, Pace/Speed, True Effort)
    // Bottom 3 = supporting conditions & telemetry (Air Temp, Heart Rate, Cadence)
    const metrics: Array<{
      label: string;
      value: string;
      sub: string;
      highlight?: boolean;
    }> = [
      {
        label: "Time",
        value: formatElapsedTime(totalDurationSec),
        sub: `${totalKm} km ${sportLabel.toLowerCase()}`,
      },
      {
        label: mode === "cycling" ? "Route speed" : "Route pace",
        value: formatPaceOrSpeedValue(paceAnalysis.actualSpeedMs, mode),
        sub: `${simData.summary.ele_gain_m} m elev gain`,
      },
      {
        label: "True effort (12°C)",
        value: formatPaceOrSpeedValue(paceAnalysis.coolEquivalentSpeedMs, mode),
        sub: paceAnalysis.isCoolConditions
          ? "Cool weather"
          : mode === "cycling"
            ? `+${paceAnalysis.deltaKmh.toFixed(1)} km/h effort`
            : `${paceAnalysis.deltaSecPerKm}s/km faster feel`,
        highlight: true,
      },
      {
        label: "Air temp",
        value: `${simData.summary.ta_mean_c.toFixed(1)} °C`,
        sub: `Feels ${simData.summary.mean_wbgt_c.toFixed(1)} °C · ${Math.round(simData.summary.rh_mean_pct)}% RH`,
      },
      hrSlot,
      cadenceSlot,
    ];

    metrics.forEach((m, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const cx = pad + col * (cardW + gap);
      const cy = y + row * (cardH + gap);

      ctx.fillStyle = m.highlight ? palette.highlightBg : palette.panel;
      ctx.fillRect(cx, cy, cardW, cardH);
      ctx.strokeStyle = m.highlight ? palette.accent : palette.border;
      ctx.lineWidth = m.highlight ? 3 : 2;
      ctx.strokeRect(cx, cy, cardW, cardH);

      const textMain = m.highlight ? palette.highlightInk : palette.ink;
      const textSub = m.highlight ? "#303030" : palette.muted;

      ctx.fillStyle = textSub;
      ctx.font = isStory
        ? "600 21px 'JetBrains Mono', monospace"
        : "600 17px 'JetBrains Mono', monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(m.label, cx + 22, cy + (isStory ? 44 : 34));

      ctx.fillStyle = textMain;
      ctx.font = isStory
        ? "800 44px 'JetBrains Mono', monospace"
        : "800 34px 'JetBrains Mono', monospace";
      ctx.fillText(m.value, cx + 22, cy + (isStory ? 116 : 86));

      ctx.fillStyle = m.highlight ? "#c2410c" : textSub;
      ctx.font = isStory
        ? "600 20px 'JetBrains Mono', monospace"
        : "600 16px 'JetBrains Mono', monospace";
      ctx.fillText(
        truncateCanvasText(ctx, m.sub, cardW - 44),
        cx + 22,
        cy + cardH - (isStory ? 28 : 18)
      );
    });

    // 5. Bottom Hot-Spot Callout Banner
    const footerY = y + rows * cardH + (rows - 1) * gap + (isStory ? 40 : 24);
    const footerH = H - pad - footerY;
    if (footerH >= 56) {
      ctx.fillStyle = palette.panel;
      ctx.fillRect(pad, footerY, contentW, footerH);
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 2;
      ctx.strokeRect(pad, footerY, contentW, footerH);

      const midY = footerY + footerH * 0.5;
      ctx.fillStyle = palette.accent;
      ctx.fillRect(pad + 20, midY - 7, 14, 14);

      const spotText = hotSpots
        ? `Toughest stretch: km ${hotSpots.hottest.startKm.toFixed(1)}–${hotSpots.hottest.endKm.toFixed(1)} (${hotSpots.hottest.primaryStat})`
        : "Heat & wind summary generated by HeatRunner";

      ctx.fillStyle = palette.ink;
      ctx.font = isStory
        ? "700 23px 'JetBrains Mono', monospace"
        : "700 19px 'JetBrains Mono', monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(truncateCanvasText(ctx, spotText, contentW - 220), pad + 48, midY);

      ctx.fillStyle = palette.muted;
      ctx.font = "600 18px 'JetBrains Mono', monospace";
      ctx.textAlign = "right";
      ctx.fillText("HeatRunner", W - pad - 20, midY);
    }
  }, [
    simData,
    geometry,
    paceAnalysis,
    hotSpots,
    format,
    theme,
    colorMode,
    showHr,
    hasHr,
    avgHr,
    maxHr,
    hasCadence,
    avgCadence,
    maxCadence,
    totalDurationSec,
    routeName,
    dateIso,
    startHour,
    tzLabel,
    mode,
  ]);

  useEffect(() => {
    renderCard();
  }, [renderCard, fontsLoaded]);

  if (!simData || !geometry || !paceAnalysis) {
    return null;
  }

  const handleDownloadPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `heatrunner-${slugifyRouteName(routeName)}-${format}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setDownloadStatus("Saved PNG");
      window.setTimeout(() => setDownloadStatus(null), 2200);
    }, "image/png");
  };

  const handleCopyPng = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      if (
        typeof navigator === "undefined" ||
        !navigator.clipboard?.write ||
        typeof ClipboardItem === "undefined"
      ) {
        setCopyStatus("Use Download PNG in this browser");
        window.setTimeout(() => setCopyStatus(null), 3000);
        return;
      }
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png")
      );
      if (!blob) throw new Error("Canvas export failed");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopyStatus("Image copied!");
      window.setTimeout(() => setCopyStatus(null), 2400);
    } catch {
      setCopyStatus("Clipboard blocked. Use Download PNG.");
      window.setTimeout(() => setCopyStatus(null), 3000);
    }
  };

  return (
    <section
      id="sec-share-card"
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-4 py-5 sm:px-8 sm:py-8 font-mono-tech"
      aria-label="Shareable summary card"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-b border-[var(--black-ink)] pb-3">
        <h2 className="font-display text-base sm:text-lg font-extrabold tracking-tight text-[var(--black-ink)]">
          Shareable summary card
        </h2>
      </div>

      <div className="mt-4 sm:mt-6 grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
        {/* Live Canvas Preview */}
        <div className="lg:col-span-7 flex justify-center items-center bg-[var(--grey-paper)] border border-[var(--black-ink)] p-3 sm:p-6">
          <canvas
            ref={canvasRef}
            className={`block border border-[var(--black-ink)] shadow-[4px_4px_0_var(--black-ink)] sm:shadow-[6px_6px_0_var(--black-ink)] h-auto ${
              format === "story"
                ? "w-full max-w-[230px] sm:max-w-[290px]"
                : "w-full max-w-[320px] sm:max-w-[440px]"
            }`}
            aria-label="Preview of shareable HeatRunner summary image"
          />
        </div>

        {/* Customization & Export Controls */}
        <div className="lg:col-span-5 border border-[var(--black-ink)] bg-[var(--grey-paper)]/50 p-3.5 sm:p-5 flex flex-col gap-4 sm:gap-5">
          <div className="flex items-center gap-2 text-xs font-bold text-[var(--black-ink)] border-b border-[var(--black-ink)]/20 pb-2.5 sm:pb-3">
            <Share2 className="w-4 h-4 text-[var(--orange-safety)]" strokeWidth={2.2} />
            <span>Customize card style</span>
          </div>

          {/* Format Toggle */}
          <div className="flex flex-col gap-1.5 sm:gap-2">
            <span className="text-xs text-[var(--grey-dark)]">Format</span>
            <div className="grid grid-cols-2 border border-[var(--black-ink)] bg-[var(--white)]">
              <button
                type="button"
                onClick={() => setFormat("square")}
                className={`px-3 py-2.5 sm:py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                  format === "square"
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                    : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]/60"
                }`}
              >
                Square (1:1)
              </button>
              <button
                type="button"
                onClick={() => setFormat("story")}
                className={`px-3 py-2.5 sm:py-2 text-xs font-bold border-l border-[var(--black-ink)] cursor-pointer whitespace-nowrap transition-colors ${
                  format === "story"
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                    : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]/60"
                }`}
              >
                Story (9:16)
              </button>
            </div>
          </div>

          {/* Theme Toggle */}
          <div className="flex flex-col gap-1.5 sm:gap-2">
            <span className="text-xs text-[var(--grey-dark)]">Theme</span>
            <div className="grid grid-cols-2 border border-[var(--black-ink)] bg-[var(--white)]">
              <button
                type="button"
                onClick={() => setTheme("dark")}
                className={`px-3 py-2.5 sm:py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                  theme === "dark"
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                    : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]/60"
                }`}
              >
                Carbon Dark
              </button>
              <button
                type="button"
                onClick={() => setTheme("light")}
                className={`px-3 py-2.5 sm:py-2 text-xs font-bold border-l border-[var(--black-ink)] cursor-pointer whitespace-nowrap transition-colors ${
                  theme === "light"
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                    : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]/60"
                }`}
              >
                Editorial Light
              </button>
            </div>
          </div>

          {/* Route Color Mode */}
          <div className="flex flex-col gap-1.5 sm:gap-2">
            <span className="text-xs text-[var(--grey-dark)]">Route color layer</span>
            <div className="grid grid-cols-2 border border-[var(--black-ink)] bg-[var(--white)]">
              <button
                type="button"
                onClick={() => setColorMode("wind")}
                className={`px-3 py-2.5 sm:py-2 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                  colorMode === "wind"
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                    : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]/60"
                }`}
              >
                Wind Relief
              </button>
              <button
                type="button"
                onClick={() => setColorMode("wbgt")}
                className={`px-3 py-2.5 sm:py-2 text-xs font-bold border-l border-[var(--black-ink)] cursor-pointer whitespace-nowrap transition-colors ${
                  colorMode === "wbgt"
                    ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                    : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]/60"
                }`}
              >
                Perceived Temp
              </button>
            </div>
          </div>

          {/* Optional Heart Rate Toggle */}
          {hasHr && (
            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-xs text-[var(--grey-dark)]">Include average heart rate</span>
              <div className="inline-flex border border-[var(--black-ink)] bg-[var(--white)]">
                <button
                  type="button"
                  onClick={() => setShowHr(true)}
                  className={`px-3 py-2 sm:py-1.5 text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                    showHr
                      ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                      : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]/60"
                  }`}
                >
                  Show
                </button>
                <button
                  type="button"
                  onClick={() => setShowHr(false)}
                  className={`px-3 py-2 sm:py-1.5 text-xs font-bold border-l border-[var(--black-ink)] cursor-pointer whitespace-nowrap transition-colors ${
                    !showHr
                      ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                      : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]/60"
                  }`}
                >
                  Hide
                </button>
              </div>
            </div>
          )}

          {/* Export Actions */}
          <div className="pt-3 border-t border-[var(--black-ink)]/20 flex flex-col gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={handleDownloadPng}
              className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 border-[2px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] shadow-[4px_4px_0_var(--black-ink)] px-4 py-3 text-sm font-bold hover:bg-[var(--black-ink)] hover:text-[var(--orange-vivid)] hover:shadow-[2px_2px_0_var(--orange-safety)] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none cursor-pointer whitespace-nowrap transition-all"
            >
              {downloadStatus ? (
                <>
                  <Check className="w-4 h-4" strokeWidth={2.5} />
                  <span>{downloadStatus}</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" strokeWidth={2.25} />
                  <span>Download PNG ({format === "story" ? "1080×1920" : "1080×1080"})</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleCopyPng}
              className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-4 py-2.5 text-xs font-bold hover:bg-[var(--cream-tab)] cursor-pointer whitespace-nowrap transition-colors"
            >
              {copyStatus === "Image copied!" ? (
                <Check className="w-4 h-4 text-[#15803d]" strokeWidth={2.5} />
              ) : (
                <Copy className="w-4 h-4" strokeWidth={2.2} />
              )}
              <span>{copyStatus ?? "Copy Image to Clipboard"}</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
