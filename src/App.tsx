import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Flame,
  Link2,
  Map as MapIcon,
  Route,
  Share2,
  Upload,
} from "lucide-react";
import { ActivityTelemetrySection } from "./components/ActivityTelemetrySection";
import { BetterStartTimes } from "./components/BetterStartTimes";
import { HeatAcclimatizationSection } from "./components/HeatAcclimatizationSection";
import { ShareableCardSection } from "./components/ShareableCardSection";
import { SimulationControls } from "./components/SimulationControls";
import {
  TelemetryModal,
  type ModalState,
  type StravaActivitySummary,
} from "./components/TelemetryModal";
import {
  ThermalMapViewport,
  type MapPreviewPending,
  type MapPreviewTransition,
} from "./components/ThermalMapViewport";
import { TopBar } from "./components/TopBar";
import { TrueEffortPaceSection } from "./components/TrueEffortPaceSection";
import { useIsMobile } from "./hooks/useIsMobile";
import type {
  DisciplineMode,
  EnrichResponse,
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
import { getTodayLocalIso, getUserTimeZoneInfo } from "./utils/timezone";

type MobileTab = "route" | "insights" | "acclim" | "share";

export default function App() {
  const isMobile = useIsMobile();
  const [mobileTab, setMobileTab] = useState<MobileTab>("route");
  const [routeName, setRouteName] = useState("Loading Demo Route...");
  const [segments, setSegments] = useState<RouteSegment[]>([]);
  const [dateIso, setDateIso] = useState(() => getTodayLocalIso());
  const [originalDateIso, setOriginalDateIso] = useState<string | null>(null);
  const [dateSource, setDateSource] = useState<"file" | "manual" | "demo">("demo");
  const tzInfo = getUserTimeZoneInfo(dateIso);
  const [startHour, setStartHour] = useState(9.5);
  const [targetSpeedMs, setTargetSpeedMs] = useState(1000 / 265); // 4:25 /km
  const massKg = 65;
  const useDynamicPace = true;
  const [mode, setMode] = useState<DisciplineMode>("running");
  const [useMetar, setUseMetar] = useState(false);

  const [enrichData, setEnrichData] = useState<EnrichResponse | null>(null);
  const [simData, setSimData] = useState<SimulateResponse | null>(null);
  const [previewPending, setPreviewPending] = useState<MapPreviewPending | null>(null);
  const [previewTransition, setPreviewTransition] = useState<MapPreviewTransition | null>(null);
  const previewSeqRef = useRef(0);
  const [isLoading, setIsLoading] = useState(true);
  const [modal, setModal] = useState<ModalState>({ type: "closed" });

  // Browser-persisted GPX/Strava route slots (never stores OAuth tokens)
  const [savedRoutes, setSavedRoutes] = useState<SavedRouteSlot[]>([]);
  const [activeSlotId, setActiveSlotId] = useState<string | null>(null);

  // Strava OAuth session status (tokens stay strictly server-side in HttpOnly cookie)
  const [stravaStatusChecked, setStravaStatusChecked] = useState(false);
  const [stravaConnected, setStravaConnected] = useState(false);
  const [stravaConnecting, setStravaConnecting] = useState(false);
  const [stravaAthlete, setStravaAthlete] = useState<string | null>(null);
  const [stravaAvatarUrl, setStravaAvatarUrl] = useState<string | null>(null);
  const [stravaAvatarFailed, setStravaAvatarFailed] = useState(false);
  const [activeStravaActivity, setActiveStravaActivity] = useState<{
    id: string;
    startEpochSec: number | null;
  } | null>(null);
  const stravaPopupRef = useRef<Window | null>(null);
  const stravaPollRef = useRef<number | null>(null);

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

  const fetchSimulation = useCallback(
    async (
      segs: RouteSegment[],
      enrich: EnrichResponse | null,
      dIso: string,
      hr: number,
      spd: number,
      disc: DisciplineMode,
      dynamicPace: boolean = latestParamsRef.current.useDynamicPace,
      mass: number = latestParamsRef.current.massKg
    ): Promise<SimulateResponse | null> => {
      if (segs.length < 2) return null;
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
      return (await res.json()) as SimulateResponse;
    },
    []
  );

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
      const data = await fetchSimulation(segs, enrich, dIso, hr, spd, disc, dynamicPace, mass);
      if (data) setSimData(data);
    },
    [fetchSimulation]
  );

  const handleSwitchMobileTab = useCallback((tab: MobileTab) => {
    setMobileTab(tab);
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    if (tab === "route") {
      requestAnimationFrame(() => {
        window.dispatchEvent(new Event("resize"));
      });
    }
  }, []);

  const handlePreviewStartHour = useCallback(
    async (targetHr: number) => {
      if (segments.length < 2) return;
      const seq = ++previewSeqRef.current;
      const prevHour = startHour;
      const prevSim = simData;

      if (isMobile) {
        setMobileTab("route");
        window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
        requestAnimationFrame(() => {
          window.dispatchEvent(new Event("resize"));
        });
      } else {
        // Scroll smoothly up to the map so the user sees the current map first
        document
          .getElementById("sec-viewport")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }

      if (!prevSim) {
        setStartHour(targetHr);
        await runSimulation(
          segments,
          enrichData,
          dateIso,
          targetHr,
          targetSpeedMs,
          mode,
          useDynamicPace,
          massKg
        );
        return;
      }

      setPreviewPending({ fromHour: prevHour, toHour: targetHr });

      try {
        // Fetch the new simulation in parallel with a brief hold so scroll completes and old map registers clearly
        const [nextSim] = await Promise.all([
          fetchSimulation(
            segments,
            enrichData,
            dateIso,
            targetHr,
            targetSpeedMs,
            mode,
            useDynamicPace,
            massKg
          ),
          new Promise<void>((resolve) => window.setTimeout(resolve, 900)),
        ]);

        if (previewSeqRef.current !== seq) return;
        setPreviewPending(null);

        if (nextSim) {
          setStartHour(targetHr);
          setSimData(nextSim);
          setPreviewTransition({
            id: Date.now(),
            fromHour: prevHour,
            toHour: targetHr,
            fromSim: prevSim,
            toSim: nextSim,
          });
        }
      } catch (err) {
        if (previewSeqRef.current !== seq) return;
        setPreviewPending(null);
        setModal({
          type: "error",
          title: "Simulation Error",
          message: err instanceof Error ? err.message : "Failed to preview start time.",
        });
      }
    },
    [
      dateIso,
      enrichData,
      fetchSimulation,
      isMobile,
      massKg,
      mode,
      runSimulation,
      segments,
      simData,
      startHour,
      targetSpeedMs,
      useDynamicPace,
    ]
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
      const data = (await res.json()) as {
        name: string;
        totalKm?: number;
        startTsIso?: string;
        meanSpeedMs?: number;
        mode?: DisciplineMode;
        segments: RouteSegment[];
      };
      const hasDemoTs =
        typeof data.startTsIso === "string" && Number.isFinite(Date.parse(data.startTsIso));
      let demoDateIso = getTodayLocalIso();
      let demoStartHour = startHour;
      if (hasDemoTs && data.startTsIso) {
        const startDateObj = new Date(data.startTsIso);
        const y = startDateObj.getFullYear();
        const m = String(startDateObj.getMonth() + 1).padStart(2, "0");
        const d = String(startDateObj.getDate()).padStart(2, "0");
        demoDateIso = `${y}-${m}-${d}`;
        const localHours = startDateObj.getHours() + startDateObj.getMinutes() / 60;
        demoStartHour = Math.min(23.5, Math.max(0, Math.round(localHours * 2) / 2));
      }
      const vels = data.segments
        .map((s) => s.velocity_ms)
        .filter((v): v is number => v != null && Number.isFinite(v) && v >= 0.8 && v <= 18.0);
      const demoMeanSpd =
        typeof data.meanSpeedMs === "number" && data.meanSpeedMs >= 0.8 && data.meanSpeedMs <= 18.0
          ? data.meanSpeedMs
          : vels.length
            ? Number((vels.reduce((a, b) => a + b, 0) / vels.length).toFixed(2))
            : targetSpeedMs;
      const demoMode: DisciplineMode = data.mode === "cycling" ? "cycling" : "running";
      setRouteName(data.name);
      setSegments(data.segments);
      setActiveStravaActivity(null);
      setActiveSlotId(null);
      setMode(demoMode);
      setTargetSpeedMs(demoMeanSpd);
      setDateIso(demoDateIso);
      setOriginalDateIso(hasDemoTs ? demoDateIso : null);
      setDateSource(hasDemoTs ? "file" : "demo");
      setStartHour(demoStartHour);
      await enrichAndSimulate(
        data.segments,
        demoDateIso,
        useMetar,
        demoStartHour,
        demoMeanSpd,
        demoMode,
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
  }, [enrichAndSimulate, startHour, targetSpeedMs, useDynamicPace, useMetar]);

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

  const stopStravaPoll = useCallback(() => {
    if (stravaPollRef.current !== null) {
      window.clearInterval(stravaPollRef.current);
      stravaPollRef.current = null;
    }
  }, []);

  const openStravaActivities = useCallback(async (force = false) => {
    setModal({
      type: "strava",
      oauthConfigured: true,
      connected: true,
      loading: true,
      redirectUri: `${window.location.origin}/auth/callback`,
      callbackDomain: window.location.host,
      athleteName: stravaAthlete,
      activities: [],
    });

    try {
      const url = force ? "/api/strava/activities?force=1" : "/api/strava/activities";
      const r = await fetch(url, { credentials: "include" });
      if (r.status === 401) {
        setStravaConnected(false);
        setStravaAthlete(null);
        setModal({
          type: "strava",
          oauthConfigured: true,
          connected: false,
          redirectUri: `${window.location.origin}/auth/callback`,
          callbackDomain: window.location.host,
          athleteName: null,
          activities: [],
        });
        return;
      }
      if (!r.ok) {
        const err = (await r.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || "Unable to fetch Strava activities.");
      }
      const data = (await r.json()) as {
        athleteName?: string;
        activities?: StravaActivitySummary[];
      };
      const name = data.athleteName || stravaAthlete || "Strava Athlete";
      setStravaConnected(true);
      setStravaAthlete(name);
      setModal({
        type: "strava",
        oauthConfigured: true,
        connected: true,
        loading: false,
        redirectUri: `${window.location.origin}/auth/callback`,
        callbackDomain: window.location.host,
        athleteName: name,
        activities: Array.isArray(data.activities) ? data.activities : [],
      });
    } catch (err) {
      setModal({
        type: "error",
        title: "Strava Load Error",
        message: err instanceof Error ? err.message : "Failed to load Strava activities.",
      });
    }
  }, [stravaAthlete]);

  // Refresh Strava session metadata (name + avatar URL) from server status endpoint
  const syncStravaStatus = useCallback(async () => {
    try {
      const r = await fetch("/api/auth/strava/status", { credentials: "include" });
      if (!r.ok) return null;
      const status = (await r.json()) as {
        connected?: boolean;
        athleteName?: string | null;
        athleteAvatarUrl?: string | null;
      } | null;
      if (status?.connected) {
        setStravaConnected(true);
        setStravaAthlete(status.athleteName ?? "Strava Athlete");
        setStravaAvatarUrl(status.athleteAvatarUrl ?? null);
        setStravaAvatarFailed(false);
      }
      return status;
    } catch {
      return null;
    }
  }, []);

  // Check existing HttpOnly Strava session on mount
  useEffect(() => {
    syncStravaStatus().finally(() => {
      setStravaStatusChecked(true);
    });
  }, [syncStravaStatus]);

  // Listen for exact same-origin Strava OAuth popup completion
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!stravaPopupRef.current || event.source !== stravaPopupRef.current) return;

      if (event.data?.type === "OAUTH_AUTH_SUCCESS") {
        stopStravaPoll();
        stravaPopupRef.current = null;
        setStravaConnecting(false);
        setStravaConnected(true);
        void syncStravaStatus();
        openStravaActivities();
      } else if (event.data?.type === "OAUTH_AUTH_ERROR") {
        stopStravaPoll();
        stravaPopupRef.current = null;
        setStravaConnecting(false);
        setModal({
          type: "error",
          title: "Strava Connection Failed",
          message: String(event.data.error || "Unable to connect your Strava account."),
        });
      }
    };
    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
      stopStravaPoll();
    };
  }, [openStravaActivities, stopStravaPoll, syncStravaStatus]);

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !workerRef.current) return;
    setActiveStravaActivity(null);
    setIsLoading(true);
    if (isMobile) handleSwitchMobileTab("route");
    const buffer = await file.arrayBuffer();
    workerRef.current.postMessage({ type: "PARSE_FILE", payload: { name: file.name, buffer } }, [
      buffer,
    ]);
    e.target.value = "";
  };

  const startStravaOAuthPopup = useCallback(async () => {
    setStravaConnecting(true);
    try {
      const r = await fetch("/api/auth/strava/url", { credentials: "include" });
      const info = (await r.json()) as {
        configured: boolean;
        redirectUri: string;
        callbackDomain: string;
        url: string | null;
      };

      if (!info.configured || !info.url) {
        setStravaConnecting(false);
        setModal({
          type: "strava",
          oauthConfigured: false,
          connected: false,
          redirectUri: info.redirectUri,
          callbackDomain: info.callbackDomain,
          athleteName: null,
          activities: [],
        });
        return;
      }

      const popup = window.open(info.url, "strava_oauth_popup", "width=600,height=700");
      if (!popup) {
        setStravaConnecting(false);
        setModal({
          type: "error",
          title: "Popup Blocked",
          message: "Please allow popups for this site to connect your Strava account.",
        });
        return;
      }

      stravaPopupRef.current = popup;
      stopStravaPoll();
      stravaPollRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopStravaPoll();
        stravaPopupRef.current = null;
        setStravaConnecting(false);
        // Re-check status in case a COOP header severed window.opener
        const status = await syncStravaStatus();
        if (status?.connected) {
          openStravaActivities();
        }
      }, 500);
    } catch (err) {
      setStravaConnecting(false);
      setModal({
        type: "error",
        title: "Strava Configuration Error",
        message: err instanceof Error ? err.message : "Unable to start Strava sign-in.",
      });
    }
  }, [openStravaActivities, stopStravaPoll, syncStravaStatus]);

  const handleOpenStrava = () => {
    if (stravaConnected) {
      openStravaActivities();
    } else {
      startStravaOAuthPopup();
    }
  };

  const handleDisconnectStrava = async () => {
    try {
      await fetch("/api/auth/strava/logout", {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // Clear local state regardless
    }
    setStravaConnected(false);
    setStravaAthlete(null);
    setStravaAvatarUrl(null);
    setStravaAvatarFailed(false);
    setActiveStravaActivity(null);
    setModal({ type: "closed" });
  };

  const handlePullStravaStream = (activityId: string) => {
    if (!workerRef.current) return;
    let startEpochSec: number | null = null;
    if (modal.type === "strava") {
      const match = modal.activities.find((a) => String(a.id) === String(activityId));
      if (match?.start_date) {
        const parsed = Date.parse(match.start_date);
        if (Number.isFinite(parsed)) {
          startEpochSec = Math.floor(parsed / 1000);
        }
      }
    }
    setActiveStravaActivity({ id: activityId, startEpochSec });
    setModal({ type: "closed" });
    setIsLoading(true);
    if (isMobile) handleSwitchMobileTab("route");
    workerRef.current.postMessage({
      type: "PULL_STRAVA",
      payload: { activityId },
    });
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
    setActiveStravaActivity(null);
    setActiveSlotId(slot.id);
    setOriginalDateIso(slotOrigDate);
    setMode(slot.sport);
    setTargetSpeedMs(slot.meanSpeedMs);
    if (!preserveCustomDate) {
      setDateIso(nextDate);
      setDateSource(slotOrigDate ? "file" : "demo");
      setStartHour(nextHour);
    }
    if (isMobile) handleSwitchMobileTab("route");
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

  const tabClass = (tab: MobileTab) =>
    isMobile && mobileTab !== tab ? "hidden" : "contents";

  return (
    <div className="min-h-dvh bg-[var(--white)] md:bg-[var(--black-ink)] text-[var(--black-ink)] pb-[calc(4rem+env(safe-area-inset-bottom,0px))] md:pb-0">
      <TopBar routeName={routeName} />

      <main className="bento-grid-shell">
        <div className={tabClass("route")}>
          {/* INGESTION ACTION BAR + SAVED ROUTE SLOTS */}
          <section
            className="col-span-12 bg-[var(--grey-paper)] px-3 py-3 md:px-5 md:py-4 flex flex-col gap-2.5 md:gap-3.5"
            aria-label="Activity route sources"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".gpx"
              onChange={handleFileChange}
              className="hidden"
            />
            <div className="grid grid-cols-3 gap-2 md:gap-3.5">
              <button
                type="button"
                onClick={handleUploadClick}
                className="group min-h-[44px] flex items-center justify-center gap-1.5 md:gap-3 border-[2px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] shadow-[2px_2px_0_var(--black-ink)] md:shadow-[4px_4px_0_var(--black-ink)] px-2 py-2.5 md:px-5 md:py-3.5 hover:bg-[var(--cream-tab)] hover:shadow-[2px_2px_0_var(--black-ink)] hover:translate-x-[1px] hover:translate-y-[1px] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none transition-all cursor-pointer"
              >
                <Upload className="w-4 h-4 md:w-5 md:h-5 shrink-0" strokeWidth={2.25} />
                <span className="font-mono-tech text-xs md:text-[15px] font-bold tracking-tight whitespace-nowrap">
                  <span className="md:hidden">GPX</span>
                  <span className="hidden md:inline">Upload .GPX</span>
                </span>
              </button>

              <button
                type="button"
                onClick={handleOpenStrava}
                disabled={stravaConnecting}
                className="group min-h-[44px] flex flex-col items-center justify-center gap-0.5 md:gap-1 border-[2px] border-[var(--black-ink)] bg-[var(--orange-safety)] text-[var(--black-ink)] shadow-[2px_2px_0_var(--black-ink)] md:shadow-[4px_4px_0_var(--black-ink)] px-2 py-2 md:px-5 md:py-2.5 hover:bg-[var(--black-ink)] hover:text-[var(--orange-vivid)] hover:shadow-[2px_2px_0_var(--orange-safety)] hover:translate-x-[1px] hover:translate-y-[1px] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none disabled:opacity-70 transition-all cursor-pointer"
              >
                <span className="inline-flex items-center justify-center gap-1.5 md:gap-2.5 max-w-full">
                  {stravaConnected ? (
                    stravaAvatarUrl && !stravaAvatarFailed ? (
                      <img
                        src={stravaAvatarUrl}
                        alt={stravaAthlete ? `${stravaAthlete} Strava avatar` : "Strava avatar"}
                        referrerPolicy="no-referrer"
                        onError={() => setStravaAvatarFailed(true)}
                        className="w-5 h-5 md:w-6 md:h-6 rounded-full object-cover shrink-0 border border-[var(--black-ink)] bg-[var(--white)]"
                      />
                    ) : (
                      <CheckCircle2
                        className="w-4 h-4 md:w-5 md:h-5 shrink-0 text-[#4ade80] fill-[#040301]"
                        strokeWidth={2.35}
                      />
                    )
                  ) : (
                    <Link2 className="w-4 h-4 md:w-5 md:h-5 shrink-0" strokeWidth={2.25} />
                  )}
                  <span className="font-mono-tech text-xs md:text-[15px] font-bold tracking-tight whitespace-nowrap">
                    <span className="md:hidden">
                      {stravaConnecting ? "Linking..." : stravaConnected ? "Analyze" : "Strava"}
                    </span>
                    <span className="hidden md:inline">
                      {stravaConnecting
                        ? "Connecting Strava..."
                        : stravaConnected
                          ? "Analyze Strava Route"
                          : "Connect Strava"}
                    </span>
                  </span>
                </span>
                {stravaConnected && !stravaConnecting && (
                  <span className="font-mono-tech text-[10px] md:text-[11px] font-semibold leading-none opacity-85 truncate max-w-full">
                    <span className="md:hidden">
                      {stravaAthlete ? stravaAthlete : "Pick a run"}
                    </span>
                    <span className="hidden md:inline">
                      {stravaAthlete
                        ? `Connected · ${stravaAthlete}`
                        : "Strava connected · Pick a run"}
                    </span>
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={loadDemoRoute}
                className="group min-h-[44px] flex items-center justify-center gap-1.5 md:gap-3 border-[2px] border-[var(--black-ink)] bg-[var(--white)] text-[var(--black-ink)] shadow-[2px_2px_0_var(--black-ink)] md:shadow-[4px_4px_0_var(--black-ink)] px-2 py-2.5 md:px-5 md:py-3.5 hover:bg-[var(--cream-tab)] hover:shadow-[2px_2px_0_var(--black-ink)] hover:translate-x-[1px] hover:translate-y-[1px] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none transition-all cursor-pointer"
              >
                <Route className="w-4 h-4 md:w-5 md:h-5 shrink-0" strokeWidth={2.25} />
                <span className="font-mono-tech text-xs md:text-[15px] font-bold tracking-tight whitespace-nowrap">
                  <span className="md:hidden">Demo</span>
                  <span className="hidden md:inline">Load Demo Route (10.0 km)</span>
                </span>
              </button>
            </div>

            {savedRoutes.length > 0 && (
              <div className="hidden md:flex pt-2.5 border-t border-[var(--black-ink)]/25 flex-wrap items-center gap-2">
                <span className="font-mono-tech text-[11px] font-bold text-[var(--grey-dark)] mr-1 whitespace-nowrap shrink-0">
                  Saved Routes:
                </span>
                {savedRoutes.slice(0, 3).map((slot) => {
                  const isActive = activeSlotId === slot.id;
                  return (
                    <div
                      key={slot.id}
                      className={`shrink-0 inline-flex items-stretch border border-[var(--black-ink)] font-mono-tech text-[11px] ${
                        isActive
                          ? "bg-[var(--black-ink)] text-[var(--orange-vivid)]"
                          : "bg-[var(--white)] text-[var(--black-ink)]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleLoadSavedSlot(slot)}
                        className="px-2.5 py-1 font-bold hover:underline cursor-pointer whitespace-nowrap tabular-nums"
                      >
                        {slot.name} · {slot.distanceKm} km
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
          <ThermalMapViewport
          simData={simData}
          enrichData={enrichData}
          mode={mode}
          isLoading={isLoading}
          previewPending={previewPending}
          previewTransition={previewTransition}
          onRevertPreview={handlePreviewStartHour}
        />

        <SimulationControls
          dateIso={dateIso}
          originalDateIso={originalDateIso}
          dateSource={dateSource}
          tzLabel={tzInfo.shortName}
          startHour={startHour}
          targetSpeedMs={targetSpeedMs}
          mode={mode}
          useMetar={useMetar}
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
        />

        </div>

        <div className={tabClass("acclim")}>
          {/* 2-YEAR HEAT ACCLIMATIZATION TRACKER */}
          <HeatAcclimatizationSection
            stravaStatusChecked={stravaStatusChecked}
            stravaConnected={stravaConnected}
            stravaConnecting={stravaConnecting}
            onConnectStrava={startStravaOAuthPopup}
          />
        </div>

        <div className={tabClass("insights")}>
          {/* DEDICATED EFFORT INSIGHTS, TRUE EFFORT PACE, BETTER START TIMES & TELEMETRY */}
          <ActivityTelemetrySection
            segments={segments}
            simData={simData}
            mode={mode}
            activityName={routeName}
            stravaActivityId={activeStravaActivity?.id ?? null}
            activityStartEpochSec={activeStravaActivity?.startEpochSec ?? null}
            activityDateIso={dateIso}
          >
            {/* HEAT-ADJUSTED TRUE EFFORT PACE */}
            <TrueEffortPaceSection
              simData={simData}
              targetSpeedMs={targetSpeedMs}
              mode={mode}
            />

            {/* PRACTICAL COOLER START-TIME ALTERNATIVES */}
            <BetterStartTimes
              rows={simData?.matrix.rows ?? []}
              hourlyWeather={enrichData?.hourly_weather ?? []}
              tzLabel={tzInfo.shortName}
              startHour={startHour}
              targetSpeedMs={targetSpeedMs}
              onSelectHour={handlePreviewStartHour}
            />
          </ActivityTelemetrySection>
        </div>

        <div className={tabClass("share")}>
          {/* SHAREABLE PNG SUMMARY CARD STUDIO */}
          <ShareableCardSection
            simData={simData}
            routeName={routeName}
            dateIso={dateIso}
            startHour={startHour}
            tzLabel={tzInfo.shortName}
            targetSpeedMs={targetSpeedMs}
            mode={mode}
          />
        </div>

        {/* FOOTER (Desktop) */}
        <footer className="hidden md:flex col-span-12 bg-[var(--black-carbon)] text-[var(--grey-paper)] px-5 py-5 flex-row items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="h-2.5 w-2.5 shrink-0 bg-[var(--orange-vivid)]" aria-hidden="true" />
            <span className="font-display font-bold text-sm tracking-tight text-[var(--white)]">
              HeatRunner
            </span>
            <span className="text-[var(--grey-mid)]" aria-hidden="true">·</span>
            <span className="font-mono-tech text-xs text-[var(--grey-paper)]/80">
              Thermodynamic Analysis for Runners &amp; Cyclists
            </span>
          </div>
          <p className="font-mono-tech text-xs text-[var(--grey-paper)]/70">
            Route heat, wind &amp; pacing analysis
          </p>
        </footer>
      </main>

      {/* MOBILE-EXCLUSIVE BOTTOM TAB NAVIGATION (< 768px) */}
      <nav
        aria-label="Mobile sections"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[var(--black-carbon)] border-t-2 border-[var(--black-ink)] pb-safe"
      >
        <div className="grid grid-cols-4 h-16">
          {(
            [
              { id: "route", label: "Route", Icon: MapIcon },
              { id: "acclim", label: "Acclim", Icon: Flame },
              { id: "insights", label: "Insights", Icon: Activity },
              { id: "share", label: "Share", Icon: Share2 },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = mobileTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleSwitchMobileTab(id)}
                aria-current={active ? "page" : undefined}
                className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] font-mono-tech text-[11px] font-bold tracking-tight transition-colors cursor-pointer ${
                  active
                    ? "text-[var(--orange-vivid)] bg-[var(--black-ink)]"
                    : "text-[var(--grey-paper)]/70 active:text-[var(--white)]"
                }`}
              >
                {active && (
                  <span
                    className="absolute top-0 inset-x-3 h-[2.5px] bg-[var(--orange-vivid)]"
                    aria-hidden="true"
                  />
                )}
                <Icon className="w-[18px] h-[18px]" strokeWidth={active ? 2.4 : 1.9} />
                <span className="whitespace-nowrap leading-none">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <TelemetryModal
        modal={modal}
        stravaAvatarUrl={stravaAvatarUrl && !stravaAvatarFailed ? stravaAvatarUrl : null}
        onStravaAvatarError={() => setStravaAvatarFailed(true)}
        onClose={() => setModal({ type: "closed" })}
        onConnectStrava={startStravaOAuthPopup}
        onRefreshStrava={() => openStravaActivities(true)}
        onDisconnectStrava={handleDisconnectStrava}
        onPullStravaStream={handlePullStravaStream}
      />
    </div>
  );
}
