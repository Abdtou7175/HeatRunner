import React, { useEffect, useRef } from "react";
import { hexToRgb } from "../../utils/wrappedInsights";

interface WrappedFluidCanvasProps {
  /** Base hex background tint driving the slide palette */
  bgHex: string;
  /** Primary wave/streamline accent hex */
  waveColorA: string;
  /** Secondary wave/streamline accent hex */
  waveColorB: string;
  /** Optional rich radial glow color A (defaults to waveColorA) */
  glowColorA?: string;
  /** Optional rich radial glow color B (defaults to waveColorB) */
  glowColorB?: string;
  /** Line opacity scale (0.05..0.6) */
  intensity?: number;
  /** Ambient glow bloom opacity (0..0.85) */
  glowOpacity?: number;
  /** Real wind direction in degrees wind comes FROM */
  windFromDeg: number;
  /** Real wind speed in m/s */
  windSpeedMs: number;
  /** Real perceived temp (WBGT °C) driving wave turbulence */
  wbgtC: number;
  /** Optional real avg HR bpm adding subtle flow pulse */
  avgHrBpm: number | null;
  /** Whether animation is paused (hold-to-pause or reduced motion) */
  paused?: boolean;
}

interface StreamParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  speedMul: number;
  size: number;
}

/**
 * DPR-scaled, delta-time 60/120/144/180Hz+ Canvas 2D fluid dynamics layer.
 * Renders rich drifting multi-stop radial color blooms, layered harmonic contour waves,
 * and real-direction wind streamlines with subtle cursor/touch repulsion.
 */
export const WrappedFluidCanvas: React.FC<WrappedFluidCanvasProps> = ({
  bgHex,
  waveColorA,
  waveColorB,
  glowColorA,
  glowColorB,
  intensity = 0.28,
  glowOpacity = 0.55,
  windFromDeg,
  windSpeedMs,
  wbgtC,
  avgHrBpm,
  paused = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({
    bgHex,
    waveColorA,
    waveColorB,
    glowColorA: glowColorA ?? waveColorA,
    glowColorB: glowColorB ?? waveColorB,
    intensity,
    glowOpacity,
    windFromDeg,
    windSpeedMs,
    wbgtC,
    avgHrBpm,
    paused,
  });
  propsRef.current = {
    bgHex,
    waveColorA,
    waveColorB,
    glowColorA: glowColorA ?? waveColorA,
    glowColorB: glowColorB ?? waveColorB,
    intensity,
    glowOpacity,
    windFromDeg,
    windSpeedMs,
    wbgtC,
    avgHrBpm,
    paused,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let width = Math.max(1, window.innerWidth);
    let height = Math.max(1, window.innerHeight);
    let dpr = Math.min(2, window.devicePixelRatio || 1);

    const resize = () => {
      try {
        width = Math.max(1, window.innerWidth);
        height = Math.max(1, window.innerHeight);
        dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.max(1, Math.floor(width * dpr));
        canvas.height = Math.max(1, Math.floor(height * dpr));
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      } catch {
        // Ignore transient resize errors
      }
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(document.documentElement);

    const pointer = { x: -9999, y: -9999, nx: 0, ny: 0, active: false };
    const onPointerMove = (e: PointerEvent) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.nx = (e.clientX / Math.max(1, width) - 0.5) * 2;
      pointer.ny = (e.clientY / Math.max(1, height) - 0.5) * 2;
      pointer.active = true;
    };
    const onPointerLeave = () => {
      pointer.active = false;
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerleave", onPointerLeave, { passive: true });

    const particleCount = width < 640 ? 32 : 54;
    const particles: StreamParticle[] = [];
    const spawn = (randomPos: boolean): StreamParticle => ({
      x: randomPos ? Math.random() * width : -30 + Math.random() * (width + 60),
      y: randomPos ? Math.random() * height : -30 + Math.random() * (height + 60),
      vx: 0,
      vy: 0,
      life: randomPos ? Math.random() * 4 : 0,
      maxLife: 2.8 + Math.random() * 3.4,
      speedMul: 0.65 + Math.random() * 0.85,
      size: 1.4 + Math.random() * 1.6,
    });
    for (let i = 0; i < particleCount; i++) particles.push(spawn(true));

    // Smoothly interpolated RGB triplets so slide mood transitions never snap
    let curA = hexToRgb(propsRef.current.waveColorA);
    let curB = hexToRgb(propsRef.current.waveColorB);
    let curGA = hexToRgb(propsRef.current.glowColorA);
    let curGB = hexToRgb(propsRef.current.glowColorB);
    let curBg = hexToRgb(propsRef.current.bgHex);

    let simTime = 0;
    let lastTs = performance.now();
    let rafId = 0;

    const drawFrame = (dt: number) => {
      try {
        const p = propsRef.current;
        const targetA = hexToRgb(p.waveColorA);
        const targetB = hexToRgb(p.waveColorB);
        const targetGA = hexToRgb(p.glowColorA);
        const targetGB = hexToRgb(p.glowColorB);
        const targetBg = hexToRgb(p.bgHex);
        const blend = 1 - Math.exp(-dt * 5.2);
        for (let c = 0; c < 3; c++) {
          curA[c] += (targetA[c] - curA[c]) * blend;
          curB[c] += (targetB[c] - curB[c]) * blend;
          curGA[c] += (targetGA[c] - curGA[c]) * blend;
          curGB[c] += (targetGB[c] - curGB[c]) * blend;
          curBg[c] += (targetBg[c] - curBg[c]) * blend;
        }

        if (!p.paused && !prefersReduced) {
          simTime += dt;
        }

        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = `rgb(${curBg[0] | 0}, ${curBg[1] | 0}, ${curBg[2] | 0})`;
        ctx.fillRect(0, 0, width, height);

        const safeWbgt = Number.isFinite(p.wbgtC) ? p.wbgtC : 18;
        const safeWindMs = Number.isFinite(p.windSpeedMs) ? p.windSpeedMs : 3.2;
        const safeWindDeg = Number.isFinite(p.windFromDeg) ? p.windFromDeg : 220;

        const heatFactor = Math.max(0.25, Math.min(1.6, (safeWbgt - 8) / 18));
        const windNorm = Math.max(0.35, Math.min(2.2, safeWindMs / 3.8));
        const bpm = p.avgHrBpm && Number.isFinite(p.avgHrBpm) ? Math.max(90, Math.min(200, p.avgHrBpm)) : 145;
        const hrPulse = Math.sin((simTime * Math.PI * 2 * bpm) / 60) * 0.5 + 0.5;
        const windTowardRad = ((safeWindDeg + 180) * Math.PI) / 180;
        const wx = Math.sin(windTowardRad);
        const wy = -Math.cos(windTowardRad);

        const parX = pointer.active ? pointer.nx * 20 : 0;
        const parY = pointer.active ? pointer.ny * 14 : 0;
        const maxDim = Math.max(width, height);

        // 0. Lush drifting multi-stop radial color blooms (GPU-cheap giant radial gradients)
        const go = Math.max(0, Math.min(0.9, Number.isFinite(p.glowOpacity) ? p.glowOpacity : 0.55));
        if (go > 0.01) {
          const g1x = width * (0.72 + Math.sin(simTime * 0.28) * 0.14) - parX * 0.6;
          const g1y = height * (0.28 + Math.cos(simTime * 0.22) * 0.12) - parY * 0.6;
          const g1r = maxDim * (0.58 + 0.06 * hrPulse);
          const grad1 = ctx.createRadialGradient(g1x, g1y, 0, g1x, g1y, g1r);
          grad1.addColorStop(0, `rgba(${curGA[0] | 0}, ${curGA[1] | 0}, ${curGA[2] | 0}, ${(go * 0.92).toFixed(3)})`);
          grad1.addColorStop(0.5, `rgba(${curGA[0] | 0}, ${curGA[1] | 0}, ${curGA[2] | 0}, ${(go * 0.28).toFixed(3)})`);
          grad1.addColorStop(1, `rgba(${curGA[0] | 0}, ${curGA[1] | 0}, ${curGA[2] | 0}, 0)`);
          ctx.fillStyle = grad1;
          ctx.fillRect(0, 0, width, height);

          const g2x = width * (0.2 + Math.cos(simTime * 0.24) * 0.14) + parX * 0.5;
          const g2y = height * (0.8 + Math.sin(simTime * 0.3) * 0.1) + parY * 0.5;
          const g2r = maxDim * 0.56;
          const grad2 = ctx.createRadialGradient(g2x, g2y, 0, g2x, g2y, g2r);
          grad2.addColorStop(0, `rgba(${curGB[0] | 0}, ${curGB[1] | 0}, ${curGB[2] | 0}, ${(go * 0.78).toFixed(3)})`);
          grad2.addColorStop(0.55, `rgba(${curGB[0] | 0}, ${curGB[1] | 0}, ${curGB[2] | 0}, ${(go * 0.22).toFixed(3)})`);
          grad2.addColorStop(1, `rgba(${curGB[0] | 0}, ${curGB[1] | 0}, ${curGB[2] | 0}, 0)`);
          ctx.fillStyle = grad2;
          ctx.fillRect(0, 0, width, height);
        }

        // 1. Bolder layered harmonic fluid contour ribbons
        const waveLayers = width < 640 ? 6 : 8;
        const stepX = width < 640 ? 28 : 22;
        const baseIntensity = Number.isFinite(p.intensity) ? Math.max(0.05, Math.min(0.65, p.intensity)) : 0.28;

        ctx.save();
        ctx.lineCap = "round";
        for (let layer = 0; layer < waveLayers; layer++) {
          const frac = layer / Math.max(1, waveLayers - 1);
          const yBase = height * (0.12 + frac * 0.8) + parY * (frac - 0.5);
          const amp = (20 + 28 * heatFactor) * (0.65 + 0.45 * Math.sin(frac * Math.PI));
          const freq = 0.0022 + frac * 0.0014;
          const speed = (0.45 + frac * 0.26) * (0.7 + windNorm * 0.35);
          const phase = simTime * speed * (wx >= 0 ? 1 : -1) + layer * 1.15;

          const r = (curA[0] * (1 - frac) + curB[0] * frac) | 0;
          const g = (curA[1] * (1 - frac) + curB[1] * frac) | 0;
          const b = (curA[2] * (1 - frac) + curB[2] * frac) | 0;
          const alpha = baseIntensity * (0.48 + 0.38 * Math.sin(frac * Math.PI) + 0.1 * hrPulse);

          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.75, alpha).toFixed(3)})`;
          ctx.lineWidth = layer % 2 === 0 ? 2.4 : 1.5;
          ctx.beginPath();
          for (let x = -stepX; x <= width + stepX; x += stepX) {
            const xn = x + parX * (0.3 + frac * 0.5);
            let y =
              yBase +
              Math.sin(xn * freq + phase) * amp +
              Math.cos(xn * freq * 1.85 - phase * 0.7 + layer) * (amp * 0.36);

            if (pointer.active) {
              const dx = x - pointer.x;
              const dy = y - pointer.y;
              const d2 = dx * dx + dy * dy;
              if (d2 < 36000) {
                const force = (1 - d2 / 36000) * 28;
                y += (dy >= 0 ? 1 : -1) * force;
              }
            }
            if (x === -stepX) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        ctx.restore();

        // 2. Real-direction wind streamline trails
        const flowSpeed = (36 + safeWindMs * 11) * (0.85 + 0.2 * heatFactor);
        ctx.save();
        ctx.lineCap = "round";
        for (let i = 0; i < particles.length; i++) {
          const pt = particles[i];
          const prevX = pt.x;
          const prevY = pt.y;

          if (!p.paused && !prefersReduced) {
            const curl =
              Math.sin(pt.x * 0.0032 + simTime * 0.8) * Math.cos(pt.y * 0.0032 - simTime * 0.65);
            const angle = Math.atan2(wy, wx) + curl * (0.38 * heatFactor);
            let vx = Math.cos(angle) * flowSpeed * pt.speedMul;
            let vy = Math.sin(angle) * flowSpeed * pt.speedMul;

            if (pointer.active) {
              const dx = pt.x - pointer.x;
              const dy = pt.y - pointer.y;
              const d = Math.hypot(dx, dy);
              if (d > 1 && d < 160) {
                const push = ((160 - d) / 160) * 140;
                vx += (dx / d) * push;
                vy += (dy / d) * push;
              }
            }

            pt.vx = vx;
            pt.vy = vy;
            pt.x += vx * dt;
            pt.y += vy * dt;
            pt.life += dt;

            if (
              pt.life > pt.maxLife ||
              pt.x < -80 ||
              pt.x > width + 80 ||
              pt.y < -80 ||
              pt.y > height + 80
            ) {
              const fresh = spawn(false);
              if (Math.random() < 0.72) {
                fresh.x = width * 0.5 - wx * width * 0.56 + (Math.random() - 0.5) * width;
                fresh.y = height * 0.5 - wy * height * 0.56 + (Math.random() - 0.5) * height;
              }
              particles[i] = fresh;
              continue;
            }
          }

          const lifeFrac = pt.life / Math.max(0.1, pt.maxLife);
          const fade = Math.sin(Math.min(1, Math.max(0, lifeFrac)) * Math.PI);
          const tailLen = prefersReduced ? 24 : Math.min(58, Math.max(16, flowSpeed * 0.44 * pt.speedMul));
          const dx = pt.x - prevX;
          const dy = pt.y - prevY;
          const dLen = Math.hypot(dx, dy);
          const tx = dLen > 0.1 ? prevX - (dx / dLen) * tailLen : pt.x - wx * tailLen;
          const ty = dLen > 0.1 ? prevY - (dy / dLen) * tailLen : pt.y - wy * tailLen;

          const r = curB[0] | 0;
          const g = curB[1] | 0;
          const b = curB[2] | 0;
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.8, fade * baseIntensity * 1.25).toFixed(3)})`;
          ctx.lineWidth = pt.size;
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
        }
        ctx.restore();
      } catch {
        // Guard against transient canvas exceptions during slide transitions
      }
    };

    if (prefersReduced) {
      drawFrame(0.016);
    } else {
      const tick = (ts: number) => {
        const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
        lastTs = ts;
        drawFrame(dt);
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fixed inset-0 w-full h-full pointer-events-none select-none"
      style={{ zIndex: 0 }}
    />
  );
};
