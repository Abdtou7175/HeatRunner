import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityTelemetrySection } from "./components/ActivityTelemetrySection";
import { ArchitectureDossier } from "./components/ArchitectureDossier";
import { FeasibilityHeatmap } from "./components/FeasibilityHeatmap";
import { RunOverviewSection } from "./components/RunOverviewSection";
import { SimulationControls } from "./components/SimulationControls";
import { TelemetryModal, type ModalState } from "./components/TelemetryModal";
import { ThermalMapViewport } from "./components/ThermalMapViewport";
import { TopBar } from "./components/TopBar";
import type {
  BenchmarkReport,
  CalibrationResult,
  DisciplineMode,
  EnrichResponse,
  MatrixMetric,
  RouteSegment,
  SimulateResponse,
} from "./types/telemetry";
import {
  deleteSavedRoute,
  listSavedRoutes,
  makeRouteSlotId,
  saveRouteSlot,
  type SavedRouteSlot,
} from "./utils/routeLibrary";
import { formatHourClock, getTodayLocalIso, getUserTimeZoneInfo } from "./utils/timezone";

export default function App() {
  const [routeName, setRouteName] = useState("Loading Demo Route...");
  const [segments, setSegments] = useState<RouteSegment[]>([]);
  const [dateIso, setDateIso] = useState(() => getTodayLocalIso());
  const [originalDateIso, setOriginalDateIso] = useState<string | null>(null);
  const [dateSource, setDateSource] = useState<"file" | "manual" | "demo">("demo");
  const tzInfo = getUserTimeZoneInfo(dateIso);
  const [startHour, setStartHour] = useState(9.5);
  const [targetSpeedMs, setTargetSpeedMs] = useState(1000 / 265); // 4:25 /km
  const [massKg, setMassKg] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem("thermgrid_mass_kg"));
      return Number.isFinite(raw) && raw >= 40 && raw <= 140 ? Math.round(raw) : 70;
    } catch {
      return 70;
    }
  });
  const [useDynamicPace, setUseDynamicPace] = useState(true);
  const [mode, setMode] = useState<DisciplineMode>("running");
  const [useMetar, setUseMetar] = useState(false);
  const [matrixMetric, setMatrixMetric] = useState<MatrixMetric>("wbgt");

  const [enrichData, setEnrichData] = useState<EnrichResponse | null>(null);
  const [simData, setSimData] = useState<SimulateResponse | null>(null);
  const [calibration, setCalibration] = useState<CalibrationResult | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [modal, setModal] = useState<ModalState>({ type: "closed" });

  // Browser-persisted GPX/Strava route slots (never stores OAuth tokens)
  const [savedRoutes, setSavedRoutes] = useState<SavedRouteSlot[]>([]);
  const [activeSlotId, setActiveSlotId] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState(false);

  // Strava access token stored strictly in React memory (never localStorage/cookies)
  const [stravaToken, setStravaToken] = useState<string | null>(null);
  const [stravaAthlete, setStravaAthlete] = useState<string | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const latestParamsRef = useRef({
    useMetar,
    startHour,
    targetSpeedMs,
    massKg,
    mode,
    useDynamicPace,
    dateIso,
    dateSource,
  });
  latestParamsRef.current = {
    useMetar,
    startHour,
    targetSpeedMs,
    massKg,
    mode,
    useDynamicPace,
    dateIso,
    dateSource,
  };

  const { hasRecordedPace, recordedMeanSpeedMs } = useMemo(() => {
    const valid = segments
      .map((s) => s.velocity_ms)
      .filter((v): v is number => v != null && Number.isFinite(v) && v >= 0.8 && v <= 18.0);
    const hasRec = segments.length >= 2 && valid.length >= Math.floor(segments.length * 0.5);
    const meanRec =
      valid.length > 0 ? valid.reduce((a, b) => a + b, 0) / valid.length : targetSpeedMs;
    return { hasRecordedPace: hasRec, recordedMeanSpeedMs: Number(meanRec.toFixed(2)) };
  }, [segments, targetSpeedMs]);

  const runSimulation = useCallback(
    async (
      segs: RouteSegment[],
      enrich: EnrichResponse | null,
      dIso: string,
      hr: number,
      spd: number,
      disc: DisciplineMode,
      dynamicPace: boolean = latestParamsRef.current.useDynamicPace,
      mass: number = latestParamsRef.current.massKg
    ) => {
      if (segs.length < 2) return;
      const tz = getUserTimeZoneInfo(dIso);
      const res = await fetch("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          segments: segs,
          hourly_weather: enrich?.hourly_weather ?? null,
          date_iso: dIso,
          start_hour: hr,
          target_speed_ms: spd,
          use_dynamic_pace: dynamicPace,
          mode: disc,
          mass_kg: mass,
          tz_offset_min: tz.offsetMinutes,
        }),
      });
      if (!res.ok) {
        const err = (await res.json()) as { error?: string };
        throw new Error(err.error || "Simulation request failed");
      }
      const data = (await res.json()) as SimulateResponse;
      setSimData(data);
    },
    []
  );

  const enrichAndSimulate = useCallback(
    async (
      rawSegs: RouteSegment[],
      dIso: string,
      metar: boolean,
      hr: number,
      spd: number,
      disc: DisciplineMode,
      dynamicPace: boolean = latestParamsRef.current.useDynamicPace,
      mass: number = latestParamsRef.current.massKg
    ) => {
      if (rawSegs.length < 2) return;
      setIsLoading(true);
      try {
        const tz = getUserTimeZoneInfo(dIso);
        const enrichRes = await fetch("/api/enrich", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            segments: rawSegs,
            date_iso: dIso,
            use_metar: metar,
            tz_name: tz.timeZone,
            tz_offset_min: tz.offsetMinutes,
          }),
        });
        let enriched: EnrichResponse | null = null;
        let updatedSegs = rawSegs;
        if (enrichRes.ok) {
          enriched = (await enrichRes.json()) as EnrichResponse;
          setEnrichData(enriched);
          if (enriched.seg_micro.length === rawSegs.length) {
            updatedSegs = rawSegs.map((s, i) => ({
              ...s,
              ele: enriched!.seg_micro[i].ele,
              albedo: enriched!.seg_micro[i].albedo,
              surface: enriched!.seg_micro[i].surface,
            }));
            for (let i = 0; i < updatedSegs.length - 1; i++) {
              updatedSegs[i].grade = Number(
                Math.max(
                  -0.45,
                  Math.min(0.45, (updatedSegs[i + 1].ele - updatedSegs[i].ele) / 50.0)
                ).toFixed(4)
              );
            }
            setSegments(updatedSegs);
          }
        }
        await runSimulation(updatedSegs, enriched, dIso, hr, spd, disc, dynamicPace, mass);
      } catch (err) {
        setModal({
          type: "error",
          title: "Simulation Error",
          message: err instanceof Error ? err.message : "Failed to enrich or simulate route.",
        });
      } finally {
        setIsLoading(false);
      }
    },
    [runSimulation]
  );

  const persistRouteSlot = useCallback(
    async (
      name: string,
      segs: RouteSegment[],
      dIso: string,
      hr: number,
      meanSpd: number,
      sport: DisciplineMode,
      origDateIso: string | null = null
    ) => {
      if (segs.length < 2) return;
      const id = makeRouteSlotId(name, segs);
      const cleanTitle = name.replace(/\s*\([^)]*km\)\s*$/i, "").trim() || "Saved Route";
      const distanceKm = Number(((segs.length * 50) / 1000).toFixed(1));
      const slot: SavedRouteSlot = {
        id,
        name: cleanTitle,
        distanceKm,
        segCount: segs.length,
        sport,
        savedAtIso: new Date().toISOString(),
        dateIso: dIso,
        originalDateIso: origDateIso,
        startHour: hr,
        meanSpeedMs: Number(meanSpd.toFixed(2)),
        hasHr: segs.some((s) => s.hr != null && s.hr > 30),
        hasCadence: segs.some((s) => s.cadence != null && s.cadence > 20),
        segments: segs,
      };
      const updated = await saveRouteSlot(slot);
      setSavedRoutes(updated);
      setActiveSlotId(id);
    },
    []
  );

  const loadDemoRoute = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/demo-route");
      const data = (await res.json()) as { name: string; segments: RouteSegment[] };
      const todayIso = getTodayLocalIso();
      const vels = data.segments
        .map((s) => s.velocity_ms)
        .filter((v): v is number => v != null && Number.isFinite(v) && v >= 0.8 && v <= 18.0);
      const demoMeanSpd = vels.length
        ? Number((vels.reduce((a, b) => a + b, 0) / vels.length).toFixed(2))
        : targetSpeedMs;
      setRouteName(data.name);
      setSegments(data.segments);
      setActiveSlotId(null);
      setTargetSpeedMs(demoMeanSpd);
      setDateIso(todayIso);
      setOriginalDateIso(null);
      setDateSource("demo");
      setCalibration(null);
      await enrichAndSimulate(
        data.segments,
        todayIso,
        useMetar,
        startHour,
        demoMeanSpd,
        mode,
        useDynamicPace,
        latestParamsRef.current.massKg
      );
    } catch (err) {
      setIsLoading(false);
      setModal({
        type: "error",
        title: "Demo Route Load Failed",
        message: err instanceof Error ? err.message : "Unable to fetch demo route.",
      });
    }
  }, [enrichAndSimulate, mode, startHour, targetSpeedMs, useDynamicPace, useMetar]);

  // Initialize Web Worker & load demo route on mount
  useEffect(() => {
    const worker = new Worker(new URL("./workers/activityWorker.ts", import.meta.url), {
      type: "module",
    });
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data as {
        ok: boolean;
        error?: string;
        name?: string;
        totalKm?: number;
        dateIso?: string;
        startHourLocal?: number;
        hasRealTimestamp?: boolean;
        meanSpeedMs?: number;
        detectedSport?: "running" | "cycling" | null;
        rawCount?: number;
        segments?: RouteSegment[];
      };
      if (!msg.ok || !msg.segments) {
        setIsLoading(false);
        setModal({
          type: "error",
          title: "Activity Ingestion Error",
          message: msg.error || "Could not parse activity file.",
        });
        return;
      }
      const p = latestParamsRef.current;
      const nextName = `${msg.name ?? "Activity"} (${msg.totalKm ?? 0} km)`;
      const nextDate = msg.dateIso ?? getTodayLocalIso();
      const nextHour =
        msg.hasRealTimestamp && typeof msg.startHourLocal === "number"
          ? msg.startHourLocal
          : p.startHour;
      const nextMode = msg.detectedSport ?? p.mode;
      const nextSpeed =
        typeof msg.meanSpeedMs === "number" && msg.meanSpeedMs >= 0.8 && msg.meanSpeedMs <= 18.0
          ? msg.meanSpeedMs
          : p.targetSpeedMs;

      const origDate = msg.hasRealTimestamp && msg.dateIso ? msg.dateIso : null;
      setRouteName(nextName);
      setSegments(msg.segments);
      setDateIso(nextDate);
      setOriginalDateIso(origDate);
      setDateSource(msg.hasRealTimestamp ? "file" : "demo");
      setMode(nextMode);
      setTargetSpeedMs(nextSpeed);
      if (msg.hasRealTimestamp && typeof msg.startHourLocal === "number") {
        setStartHour(nextHour);
      }
      setCalibration(null);
      persistRouteSlot(nextName, msg.segments, nextDate, nextHour, nextSpeed, nextMode, origDate);
      enrichAndSimulate(
        msg.segments,
        nextDate,
        p.useMetar,
        nextHour,
        nextSpeed,
        nextMode,
        p.useDynamicPace,
        p.massKg
      );
    };

    listSavedRoutes().then(setSavedRoutes);
    loadDemoRoute();

    return () => {
      worker.terminate();
      workerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for Strava OAuth popup postMessage
  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      const origin = event.origin;
      if (!origin.endsWith(".run.app") && !origin.includes("localhost")) {
        return;
      }
      if (event.data?.type === "STRAVA_OAUTH_SUCCESS" && event.data?.accessToken) {
        const token = String(event.data.accessToken);
        const athleteName = String(event.data.athleteName || "Strava Athlete");
        setStravaToken(token);
        setStravaAthlete(athleteName);

        try {
          const r = await fetch("/api/strava/activities", {
            headers: { Authorization: `Bearer ${token}` },
          });
          const acts = r.ok ? await r.json() : [];
          const urlRes = await fetch("/api/auth/strava/url");
          const urlJson = await urlRes.json();
          setModal({
            type: "strava",
            oauthConfigured: Boolean(urlJson.configured),
            oauthUrl: urlJson.url ?? null,
            redirectUri: urlJson.redirectUri ?? "",
            stravaToken: token,
            athleteName,
            activities: Array.isArray(acts) ? acts : [],
          });
        } catch {
          // Modal fallback handled
        }
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !workerRef.current) return;
    setIsLoading(true);
    const buffer = await file.arrayBuffer();
    workerRef.current.postMessage({ type: "PARSE_FILE", payload: { name: file.name, buffer } }, [
      buffer,
    ]);
    e.target.value = "";
  };

  const handleOpenStrava = async () => {
    try {
      const r = await fetch("/api/auth/strava/url");
      const info = (await r.json()) as {
        configured: boolean;
        redirectUri: string;
        url: string | null;
      };
      let activities: Array<{
        id: number;
        name: string;
        type: string;
        distance_km: number;
        start_date: string;
      }> = [];
      if (stravaToken) {
        const ar = await fetch("/api/strava/activities", {
          headers: { Authorization: `Bearer ${stravaToken}` },
        });
        if (ar.ok) activities = await ar.json();
      }
      setModal({
        type: "strava",
        oauthConfigured: info.configured,
        oauthUrl: info.url,
        redirectUri: info.redirectUri,
        stravaToken,
        athleteName: stravaAthlete,
        activities,
      });
    } catch (err) {
      setModal({
        type: "error",
        title: "Strava Configuration Error",
        message: err instanceof Error ? err.message : "Unable to load Strava OAuth metadata.",
      });
    }
  };

  const handleStartStravaOAuth = (url: string) => {
    const popup = window.open(url, "strava_oauth_popup", "width=600,height=700");
    if (!popup) {
      setModal({
        type: "error",
        title: "Popup Blocked",
        message: "Please allow popups for this site to connect your Strava account.",
      });
    }
  };

  const handlePullStravaStream = (activityId: string, token: string) => {
    if (!workerRef.current) return;
    setModal({ type: "closed" });
    setIsLoading(true);
    workerRef.current.postMessage({
      type: "PULL_STRAVA",
      payload: { activityId, accessToken: token },
    });
  };

  const handleCalibrate = async () => {
    if (!simData || segments.length < 10) return;
    try {
      const res = await fetch("/api/calibrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          segments,
          wbgt_eff: simData.segments.map((s) => s.wbgt_eff),
          s_net_w: simData.segments.map((s) => s.s_net_w),
        }),
      });
      const cal = (await res.json()) as CalibrationResult;
      setCalibration(cal);
      setModal({ type: "calibration", data: cal });
    } catch (err) {
      setModal({
        type: "error",
        title: "Calibration Error",
        message: err instanceof Error ? err.message : "Cardiac drift calibration failed.",
      });
    }
  };

  const handleOpenBenchmarks = async () => {
    try {
      const res = await fetch("/api/benchmarks");
      const data = (await res.json()) as BenchmarkReport;
      setModal({ type: "benchmarks", data });
    } catch (err) {
      setModal({
        type: "error",
        title: "Benchmark Error",
        message: err instanceof Error ? err.message : "Unable to execute verification benchmarks.",
      });
    }
  };

  const handleExportCsv = () => {
    if (!simData) return;
    const rows = simData.matrix.rows;
    const header = [
      "Pace",
      ...Array.from({ length: 24 }, (_, h) => formatHourClock(h)),
    ].join(",");
    const lines = rows.map((r) => {
      const arr = matrixMetric === "wbgt" ? r.wbgt_by_hour : r.drift_by_hour;
      return [r.label, ...arr].join(",");
    });
    const blob = new Blob([[header, ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `therm-grid-${matrixMetric}-${dateIso}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const handleSaveCurrentRoute = async () => {
    if (segments.length < 2) return;
    await persistRouteSlot(
      routeName,
      segments,
      dateIso,
      startHour,
      targetSpeedMs,
      mode,
      originalDateIso
    );
    setSaveFeedback(true);
    setTimeout(() => setSaveFeedback(false), 1600);
  };

  const handleLoadSavedSlot = (slot: SavedRouteSlot) => {
    const p = latestParamsRef.current;
    const slotOrigDate =
      slot.originalDateIso !== undefined ? slot.originalDateIso : slot.dateIso || null;
    const preserveCustomDate = p.dateSource === "manual";
    const nextDate = preserveCustomDate ? p.dateIso : slot.dateIso || getTodayLocalIso();
    const nextHour = preserveCustomDate ? p.startHour : slot.startHour;
    setRouteName(`${slot.name} (${slot.distanceKm} km)`);
    setSegments(slot.segments);
    setActiveSlotId(slot.id);
    setOriginalDateIso(slotOrigDate);
    setMode(slot.sport);
    setTargetSpeedMs(slot.meanSpeedMs);
    if (!preserveCustomDate) {
      setDateIso(nextDate);
      setDateSource(slotOrigDate ? "file" : "demo");
      setStartHour(nextHour);
    }
    setCalibration(null);
    enrichAndSimulate(
      slot.segments,
      nextDate,
      p.useMetar,
      nextHour,
      slot.meanSpeedMs,
      slot.sport,
      p.useDynamicPace,
      p.massKg
    );
  };

  const handleDeleteSavedSlot = async (id: string) => {
    const updated = await deleteSavedRoute(id);
    setSavedRoutes(updated);
    if (activeSlotId === id) setActiveSlotId(null);
  };

  return (
    <div className="min-h-screen bg-[var(--black-ink)] text-[var(--black-ink)]">
      <TopBar />

      <main className="bento-grid-shell">
        {/* INGESTION & ACTION BUTTON BAR + SAVED ROUTE SLOTS */}
        <section
          className="col-span-12 bg-[var(--grey-paper)] px-5 py-3.5 flex flex-col gap-3"
          aria-label="Activity ingestion and solver triggers"
        >
          <div className="flex flex-wrap gap-2 items-center">
            <input
              ref={fileInputRef}
              type="file"
              accept=".gpx"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() =>
                runSimulation(
                  segments,
                  enrichData,
                  dateIso,
                  startHour,
                  targetSpeedMs,
                  mode,
                  useDynamicPace,
                  massKg
                )
              }
              className="border-[1.5px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] shadow-[3px_3px_0_var(--black-ink)] px-4 py-2.5 font-mono-tech text-xs font-bold uppercase tracking-wide hover:bg-[var(--black-ink)] hover:text-[var(--orange-vivid)] transition-colors cursor-pointer whitespace-nowrap"
            >
              Run Simulation
            </button>
            <button
              type="button"
              onClick={handleUploadClick}
              className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-3.5 py-2.5 font-mono-tech text-xs font-bold uppercase tracking-wide hover:bg-[var(--black-ink)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
            >
              Upload .GPX
            </button>
            <button
              type="button"
              onClick={handleOpenStrava}
              className="border-[1.5px] border-[var(--black-ink)] bg-[var(--black-carbon)] text-[var(--orange-vivid)] px-3.5 py-2.5 font-mono-tech text-xs font-bold uppercase tracking-wide hover:bg-[var(--cobalt)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
            >
              {stravaToken ? "Strava Connected" : "Connect Strava OAuth"}
            </button>
            <button
              type="button"
              onClick={loadDemoRoute}
              className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-3.5 py-2.5 font-mono-tech text-xs font-bold uppercase tracking-wide hover:bg-[var(--black-ink)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
            >
              Load Demo Route (12.4 km)
            </button>
            <button
              type="button"
              disabled={segments.length < 2}
              onClick={handleSaveCurrentRoute}
              className="border-[1.5px] border-[var(--black-ink)] bg-[var(--cream-tab)] text-[var(--black-ink)] px-3.5 py-2.5 font-mono-tech text-xs font-bold uppercase tracking-wide hover:bg-[var(--black-ink)] hover:text-[var(--white)] disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap"
            >
              {saveFeedback ? "Saved Slot ✓" : "Save Route"}
            </button>
            <button
              type="button"
              onClick={handleCalibrate}
              className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-3.5 py-2.5 font-mono-tech text-xs font-bold uppercase tracking-wide hover:bg-[var(--black-ink)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
            >
              Calibrate Cardiac Drift
            </button>
          </div>

          {savedRoutes.length > 0 && (
            <div className="pt-2.5 border-t border-[var(--black-ink)]/25 flex flex-wrap items-center gap-2">
              <span className="font-mono-tech text-[11px] font-bold uppercase text-[var(--grey-dark)] mr-1 whitespace-nowrap">
                Saved Routes:
              </span>
              {savedRoutes.map((slot) => {
                const isActive = activeSlotId === slot.id;
                return (
                  <div
                    key={slot.id}
                    className={`inline-flex items-stretch border border-[var(--black-ink)] font-mono-tech text-[11px] ${
                      isActive
                        ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                        : "bg-[var(--white)] text-[var(--black-ink)]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleLoadSavedSlot(slot)}
                      className="px-2.5 py-1 font-bold uppercase hover:underline cursor-pointer whitespace-nowrap tabular-nums"
                    >
                      {slot.name} · {slot.distanceKm} km{slot.hasHr ? " · HR" : ""}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteSavedSlot(slot.id)}
                      aria-label={`Remove saved route ${slot.name}`}
                      title="Remove saved route"
                      className={`px-2 py-1 border-l border-[var(--black-ink)]/40 font-bold cursor-pointer hover:bg-[var(--orange-vivid)] hover:text-[var(--black-ink)] ${
                        isActive ? "text-[var(--grey-paper)]" : "text-[var(--grey-mid)]"
                      }`}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* 3D THERMAL RIBBON VIEWPORT + WHAT-IF CONTROLS */}
        <ThermalMapViewport simData={simData} enrichData={enrichData} mode={mode} isLoading={isLoading} />

        <SimulationControls
          dateIso={dateIso}
          originalDateIso={originalDateIso}
          dateSource={dateSource}
          tzLabel={tzInfo.shortName}
          startHour={startHour}
          targetSpeedMs={targetSpeedMs}
          massKg={massKg}
          mode={mode}
          useMetar={useMetar}
          useDynamicPace={useDynamicPace}
          hasRecordedPace={hasRecordedPace}
          recordedMeanSpeedMs={recordedMeanSpeedMs}
          simData={simData}
          onDateChange={(nextDate) => {
            setDateIso(nextDate);
            setDateSource(originalDateIso && nextDate === originalDateIso ? "file" : "manual");
            enrichAndSimulate(
              segments,
              nextDate,
              useMetar,
              startHour,
              targetSpeedMs,
              mode,
              useDynamicPace,
              massKg
            );
          }}
          onRestoreOriginalDate={() => {
            if (!originalDateIso) return;
            setDateIso(originalDateIso);
            setDateSource("file");
            enrichAndSimulate(
              segments,
              originalDateIso,
              useMetar,
              startHour,
              targetSpeedMs,
              mode,
              useDynamicPace,
              massKg
            );
          }}
          onStartHourChange={(hr) => setStartHour(hr)}
          onStartHourCommit={() =>
            runSimulation(
              segments,
              enrichData,
              dateIso,
              startHour,
              targetSpeedMs,
              mode,
              useDynamicPace,
              massKg
            )
          }
          onTargetSpeedChange={(spd) => setTargetSpeedMs(spd)}
          onTargetSpeedCommit={() =>
            runSimulation(
              segments,
              enrichData,
              dateIso,
              startHour,
              targetSpeedMs,
              mode,
              useDynamicPace,
              massKg
            )
          }
          onMassKgChange={(nextMass) => {
            const clamped = Math.max(40, Math.min(140, Math.round(nextMass)));
            setMassKg(clamped);
            try {
              localStorage.setItem("thermgrid_mass_kg", String(clamped));
            } catch {
              // Ignore storage quota errors
            }
          }}
          onMassKgCommit={() =>
            runSimulation(
              segments,
              enrichData,
              dateIso,
              startHour,
              targetSpeedMs,
              mode,
              useDynamicPace,
              massKg
            )
          }
          onDynamicPaceChange={(enabled) => {
            setUseDynamicPace(enabled);
            runSimulation(
              segments,
              enrichData,
              dateIso,
              startHour,
              targetSpeedMs,
              mode,
              enabled,
              massKg
            );
          }}
          onMatchRecordedPace={() => {
            setTargetSpeedMs(recordedMeanSpeedMs);
            runSimulation(
              segments,
              enrichData,
              dateIso,
              startHour,
              recordedMeanSpeedMs,
              mode,
              useDynamicPace,
              massKg
            );
          }}
          onModeChange={(nextMode) => {
            const nextSpeed = nextMode === "running" ? 1000 / 265 : 32 / 3.6;
            setMode(nextMode);
            setTargetSpeedMs(nextSpeed);
            runSimulation(
              segments,
              enrichData,
              dateIso,
              startHour,
              nextSpeed,
              nextMode,
              useDynamicPace,
              massKg
            );
          }}
          onMetarChange={(nextMetar) => {
            setUseMetar(nextMetar);
            enrichAndSimulate(
              segments,
              dateIso,
              nextMetar,
              startHour,
              targetSpeedMs,
              mode,
              useDynamicPace,
              massKg
            );
          }}
          onRecalculate={() =>
            runSimulation(
              segments,
              enrichData,
              dateIso,
              startHour,
              targetSpeedMs,
              mode,
              useDynamicPace,
              massKg
            )
          }
          onReset={() => {
            const defaultSpd = hasRecordedPace ? recordedMeanSpeedMs : 1000 / 265;
            const todayIso = getTodayLocalIso();
            setDateIso(todayIso);
            setDateSource("demo");
            setStartHour(9.5);
            setMode("running");
            setMassKg(70);
            try {
              localStorage.setItem("thermgrid_mass_kg", "70");
            } catch {
              // Ignore storage errors
            }
            setUseDynamicPace(true);
            setTargetSpeedMs(defaultSpd);
            enrichAndSimulate(segments, todayIso, useMetar, 9.5, defaultSpd, "running", true, 70);
          }}
        />

        {/* DEDICATED PACE, HEART RATE & CADENCE TELEMETRY SECTION */}
        <ActivityTelemetrySection
          segments={segments}
          simData={simData}
          mode={mode}
          useDynamicPace={useDynamicPace}
          onToggleDynamicPace={(enabled) => {
            setUseDynamicPace(enabled);
            runSimulation(segments, enrichData, dateIso, startHour, targetSpeedMs, mode, enabled);
          }}
        />

        {/* YOUR RUN OVERVIEW: SYNTHESIZED BIOPHYSICAL INTELLIGENCE */}
        <RunOverviewSection
          routeName={routeName}
          dateIso={dateIso}
          tzLabel={tzInfo.shortName}
          startHour={startHour}
          targetSpeedMs={targetSpeedMs}
          mode={mode}
          segments={segments}
          simData={simData}
          enrichData={enrichData}
          calibration={calibration}
          isLoading={isLoading}
          onApplyStartHour={(hr) => {
            setStartHour(hr);
            runSimulation(segments, enrichData, dateIso, hr, targetSpeedMs, mode, useDynamicPace);
          }}
          onApplySpeed={(spd) => {
            setTargetSpeedMs(spd);
            runSimulation(segments, enrichData, dateIso, startHour, spd, mode, useDynamicPace);
          }}
          onCalibrate={handleCalibrate}
        />

        {/* 24-HOUR START-TIME x PACE FEASIBILITY HEATMAP */}
        <FeasibilityHeatmap
          rows={simData?.matrix.rows ?? []}
          metric={matrixMetric}
          tzLabel={tzInfo.shortName}
          startHour={startHour}
          targetSpeedMs={targetSpeedMs}
          calibration={calibration}
          onMetricChange={setMatrixMetric}
          onSelectCell={(hr, spd) => {
            setStartHour(hr);
            setTargetSpeedMs(spd);
            runSimulation(segments, enrichData, dateIso, hr, spd, mode, useDynamicPace);
          }}
          onExportCsv={handleExportCsv}
        />

        {/* 4-COLUMN LIVE BIOPHYSICAL TELEMETRY STRIPS (KEPT SIDE-BY-SIDE PER USER) */}
        <ArchitectureDossier
          simData={simData}
          enrichData={enrichData}
          onInspectMeteo={() => setModal({ type: "meteo", enrich: enrichData })}
          onInspectSchema={() =>
            setModal({ type: "schema", segments, simSegments: simData?.segments })
          }
          onRunBenchmarks={handleOpenBenchmarks}
          onCalibrate={handleCalibrate}
        />

        {/* FOOTER */}
        <footer className="col-span-12 bg-[var(--black-carbon)] text-[var(--grey-paper)] px-5 py-4 flex flex-wrap justify-between items-center gap-3 font-mono-tech text-xs">
          <div>ThermGrid Route Heat-Balance · Liljegren WBGT &amp; ISO 7933 Physics</div>
          <div>GPX &amp; Strava Stream Analysis</div>
        </footer>
      </main>

      <TelemetryModal
        modal={modal}
        onClose={() => setModal({ type: "closed" })}
        onStartStravaOAuth={handleStartStravaOAuth}
        onPullStravaStream={handlePullStravaStream}
      />
    </div>
  );
}
