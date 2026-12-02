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
import { formatHourClock, getTodayLocalIso, getUserTimeZoneInfo } from "./utils/timezone";

export default function App() {
  const [routeName, setRouteName] = useState("Loading Demo Route...");
  const [segments, setSegments] = useState<RouteSegment[]>([]);
  const [dateIso, setDateIso] = useState(() => getTodayLocalIso());
  const [dateSource, setDateSource] = useState<"file" | "manual" | "demo">("demo");
  const tzInfo = getUserTimeZoneInfo(dateIso);
  const [startHour, setStartHour] = useState(9.5);
  const [targetSpeedMs, setTargetSpeedMs] = useState(1000 / 265); // 4:25 /km
  const [useDynamicPace, setUseDynamicPace] = useState(true);
  const [mode, setMode] = useState<DisciplineMode>("running");
  const [useMetar, setUseMetar] = useState(false);
  const [matrixMetric, setMatrixMetric] = useState<MatrixMetric>("wbgt");

  const [enrichData, setEnrichData] = useState<EnrichResponse | null>(null);
  const [simData, setSimData] = useState<SimulateResponse | null>(null);
  const [calibration, setCalibration] = useState<CalibrationResult | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [modal, setModal] = useState<ModalState>({ type: "closed" });

  // Strava access token stored strictly in React memory (never localStorage/cookies)
  const [stravaToken, setStravaToken] = useState<string | null>(null);
  const [stravaAthlete, setStravaAthlete] = useState<string | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const latestParamsRef = useRef({ useMetar, startHour, targetSpeedMs, mode, useDynamicPace });
  latestParamsRef.current = { useMetar, startHour, targetSpeedMs, mode, useDynamicPace };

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
      dynamicPace: boolean = latestParamsRef.current.useDynamicPace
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
          mass_kg: 70.0,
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
      dynamicPace: boolean = latestParamsRef.current.useDynamicPace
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
        await runSimulation(updatedSegs, enriched, dIso, hr, spd, disc, dynamicPace);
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
      setTargetSpeedMs(demoMeanSpd);
      setDateIso(todayIso);
      setDateSource("demo");
      setCalibration(null);
      await enrichAndSimulate(
        data.segments,
        todayIso,
        useMetar,
        startHour,
        demoMeanSpd,
        mode,
        useDynamicPace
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

      setRouteName(nextName);
      setSegments(msg.segments);
      setDateIso(nextDate);
      setDateSource(msg.hasRealTimestamp ? "file" : "demo");
      setMode(nextMode);
      setTargetSpeedMs(nextSpeed);
      if (msg.hasRealTimestamp && typeof msg.startHourLocal === "number") {
        setStartHour(nextHour);
      }
      setCalibration(null);
      enrichAndSimulate(
        msg.segments,
        nextDate,
        p.useMetar,
        nextHour,
        nextSpeed,
        nextMode,
        p.useDynamicPace
      );
    };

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

  return (
    <div className="min-h-screen bg-[var(--black-ink)] text-[var(--black-ink)]">
      <TopBar routeName={routeName} onOpenBenchmarks={handleOpenBenchmarks} />

      <main className="bento-grid-shell">
        {/* HERO HEADLINE CELL */}
        <section className="col-span-12 bg-[var(--orange-vivid)] px-5 py-5 flex flex-col justify-between">
          <div className="flex flex-col gap-3">
            <h1
              className="font-display font-extrabold uppercase tracking-tighter leading-[0.9] text-[clamp(2rem,4.3vw,3.9rem)]"
              style={{ textWrap: "balance" }}
            >
              First-Principles Thermal Route Telemetry.
            </h1>
            <p className="max-w-[68ch] text-sm font-semibold leading-relaxed">
              Second-by-second biophysical heat strain modeling for running and cycling routes with
              50-meter segments, gridded radiation, 2D apparent-wind vectors, and Liljegren WBGT physics.
            </p>
          </div>
        </section>

        {/* INGESTION & ACTION BUTTON BAR */}
        <section
          className="col-span-12 bg-[var(--grey-paper)] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3"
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
                runSimulation(segments, enrichData, dateIso, startHour, targetSpeedMs, mode, useDynamicPace)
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
              onClick={handleCalibrate}
              className="border-[1.5px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] px-3.5 py-2.5 font-mono-tech text-xs font-bold uppercase tracking-wide hover:bg-[var(--black-ink)] hover:text-[var(--white)] transition-colors cursor-pointer whitespace-nowrap"
            >
              Calibrate Cardiac Drift
            </button>
          </div>
        </section>

        {/* 3D THERMAL RIBBON VIEWPORT + WHAT-IF CONTROLS */}
        <ThermalMapViewport simData={simData} enrichData={enrichData} isLoading={isLoading} />

        <SimulationControls
          dateIso={dateIso}
          dateSource={dateSource}
          tzLabel={tzInfo.shortName}
          startHour={startHour}
          targetSpeedMs={targetSpeedMs}
          mode={mode}
          useMetar={useMetar}
          useDynamicPace={useDynamicPace}
          hasRecordedPace={hasRecordedPace}
          recordedMeanSpeedMs={recordedMeanSpeedMs}
          simData={simData}
          onDateChange={(nextDate) => {
            setDateIso(nextDate);
            setDateSource("manual");
            enrichAndSimulate(
              segments,
              nextDate,
              useMetar,
              startHour,
              targetSpeedMs,
              mode,
              useDynamicPace
            );
          }}
          onStartHourChange={(hr) => setStartHour(hr)}
          onStartHourCommit={() =>
            runSimulation(segments, enrichData, dateIso, startHour, targetSpeedMs, mode, useDynamicPace)
          }
          onTargetSpeedChange={(spd) => setTargetSpeedMs(spd)}
          onTargetSpeedCommit={() =>
            runSimulation(segments, enrichData, dateIso, startHour, targetSpeedMs, mode, useDynamicPace)
          }
          onDynamicPaceChange={(enabled) => {
            setUseDynamicPace(enabled);
            runSimulation(segments, enrichData, dateIso, startHour, targetSpeedMs, mode, enabled);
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
              useDynamicPace
            );
          }}
          onModeChange={(nextMode) => {
            const nextSpeed = nextMode === "running" ? 1000 / 265 : 32 / 3.6;
            setMode(nextMode);
            setTargetSpeedMs(nextSpeed);
            runSimulation(segments, enrichData, dateIso, startHour, nextSpeed, nextMode, useDynamicPace);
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
              useDynamicPace
            );
          }}
          onRecalculate={() =>
            runSimulation(segments, enrichData, dateIso, startHour, targetSpeedMs, mode, useDynamicPace)
          }
          onReset={() => {
            const defaultSpd = hasRecordedPace ? recordedMeanSpeedMs : 1000 / 265;
            const todayIso = getTodayLocalIso();
            setDateIso(todayIso);
            setDateSource("demo");
            setStartHour(9.5);
            setMode("running");
            setUseDynamicPace(true);
            setTargetSpeedMs(defaultSpd);
            enrichAndSimulate(segments, todayIso, useMetar, 9.5, defaultSpd, "running", true);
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
