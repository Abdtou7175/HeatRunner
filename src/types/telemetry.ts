export type DisciplineMode = "running" | "cycling";
export type MatrixMetric = "wbgt" | "drift";

export interface RouteSegment {
  lat: number;
  lon: number;
  ele: number;
  bearing: number;
  grade: number;
  dist_m: number;
  hr: number | null;
  cadence?: number | null;
  velocity_ms: number | null;
  albedo: number;
  surface: string;
}

export interface HourlyWeatherPoint {
  hour: number;
  ta_c: number;
  td_c: number;
  vpd_kpa: number;
  wind_speed_10m: number;
  wind_dir_10m: number;
  dni: number;
  dhi: number;
  p_mb: number;
}

export interface EnrichResponse {
  hourly_weather: HourlyWeatherPoint[];
  seg_micro: Array<{
    ele: number;
    albedo: number;
    surface: string;
  }>;
  sources: {
    weather: string;
    dem: string;
    osm: string;
    metar: {
      icao: string;
      temp_c: number | null;
      dewp_c: number | null;
      wspd_ms: number | null;
      wdir: number | null;
      altim_mb: number | null;
      rawOb: string;
    } | null;
  };
  cache_status: string;
}

export interface SimulatedSegment {
  idx: number;
  lat: number;
  lon: number;
  ele: number;
  bearing: number;
  surface: string;
  ta_c: number;
  td_c: number;
  rh_pct: number;
  vpd_kpa: number;
  wind_10m_ms: number;
  wind_from_deg: number;
  dni_wm2: number;
  albedo: number;
  wbgt_eff: number;
  tnw_c: number;
  tg_c: number;
  v_app_ms: number;
  p_aero_w: number;
  h_prod_w: number;
  r_plus_c_w: number;
  e_max_w: number;
  s_net_w: number;
  sweat_l_hr: number;
  core_drift_c_hr: number;
  deadzone: boolean;
  v_seg_ms: number;
  dist_m?: number;
  hr: number | null;
  cadence: number | null;
}

export interface MatrixRow {
  label: string;
  tag: string;
  speed_ms: number;
  wbgt_by_hour: number[];
  drift_by_hour: number[];
}

export interface SimulateResponse {
  solver_latency_ms: number;
  matrix_latency_ms: number;
  summary: {
    ta_min_c: number;
    ta_mean_c: number;
    ta_max_c: number;
    td_mean_c: number;
    rh_mean_pct: number;
    vpd_mean_kpa: number;
    pressure_mean_mb: number;
    wind_10m_mean_ms: number;
    wind_from_mean_deg: number;
    wind_from_start_deg?: number;
    wind_from_end_deg?: number;
    wind_shift_deg?: number;
    wind_speed_start_ms?: number;
    wind_speed_end_ms?: number;
    v_app_mean_ms: number;
    v_app_min_ms: number;
    dni_mean_wm2: number;
    dhi_mean_wm2: number;
    mean_albedo: number;
    ele_min_m: number;
    ele_max_m: number;
    ele_gain_m: number;
    mean_tnw_c: number;
    mean_tg_c: number;
    peak_wbgt_c: number;
    mean_wbgt_c: number;
    mean_h_prod_w: number;
    mean_r_plus_c_w: number;
    mean_p_aero_w: number;
    mean_e_max_w: number;
    mean_s_net_w: number;
    mean_sweat_l_hr: number;
    total_fluid_loss_l: number;
    est_duration_min: number;
    mean_core_drift_c_hr: number;
    deadzone_count: number;
    mean_solar_zenith_deg: number;
    mean_ghi_wm2: number;
    dynamic_pace_active: boolean;
    mean_speed_ms: number;
    pace_scale_factor: number;
    hr_mean_bpm: number | null;
    hr_max_bpm: number | null;
    cadence_mean: number | null;
    cadence_max: number | null;
  };
  segments: SimulatedSegment[];
  matrix: {
    matrix_latency_ms: number;
    rows: MatrixRow[];
  };
}

export interface CalibrationResult {
  calibrated: boolean;
  reason?: string;
  segments_analyzed?: number;
  baseline_ef?: number;
  final_ef?: number;
  ef_decay_total_pct?: number;
  wbgt_sensitivity_pct_per_c?: number;
  storage_sensitivity_pct_per_100w?: number;
  personal_wbgt_threshold_c?: number;
  r2?: number;
  points?: Array<{
    idx: number;
    wbgt_eff: number;
    ef_decay_pct: number;
    predicted_decay_pct: number;
  }>;
}

export interface BenchmarkReport {
  standard: string;
  tolerance_c: number;
  verified_max_error_c: number;
  target_latency_ms: number;
  measured_300_seg_latency_ms: number;
  all_passed: boolean;
  cases: Array<{
    label: string;
    ref_wbgt_c: number;
    vec_wbgt_c: number;
    abs_err_c: number;
    passed: boolean;
  }>;
  deadzone_check_passed: boolean;
  minetti_check_passed: boolean;
}

export type HeatStressBand = "cool" | "warm" | "hot" | "extreme";

export interface AcclimatizationActivityPoint {
  id: string;
  name: string;
  sport: DisciplineMode;
  dateIso: string; // YYYY-MM-DD local date
  distanceKm: number;
  durationMin: number;
  airTempC: number;
  wbgtC: number;
  thermalDose: number; // dimensionless daily stimulus contribution (0..1.5)
  band: HeatStressBand;
  avgHr: number | null;
}

export interface AcclimatizationDayPoint {
  dateIso: string; // YYYY-MM-DD
  acclimPct: number; // 0..100 composite (45% plasma volume + 55% sudomotor/core)
  plasmaPct: number; // 0..100 relative plasma volume adaptation
  plasmaExpansionPct: number; // 0..10.0 estimated % blood plasma volume increase
  thermoPct: number; // 0..100 sudomotor & core-temperature adaptation
  dailyDose: number; // total thermal stimulus on this day
  coolStreakDays: number; // consecutive days without meaningful heat stimulus
  maxWbgtC: number | null;
  activities: AcclimatizationActivityPoint[];
}

export type AcclimatizationStatus =
  | "Unacclimated"
  | "Building"
  | "Moderately Acclimated"
  | "Heat Adapted"
  | "Decaying";

export type FitnessStimulusBand = "easy" | "base" | "threshold" | "high";

export type FitnessStatus =
  | "Base Building"
  | "Building"
  | "Maintaining"
  | "Peak Form"
  | "Detraining";

export interface FitnessActivityPoint {
  id: string;
  name: string;
  sport: DisciplineMode;
  dateIso: string;
  distanceKm: number;
  durationMin: number;
  elapsedTimeS?: number;
  elevationGainM: number;
  avgHr: number | null;
  maxHr?: number | null;
  avgCadence?: number | null;
  workoutType?: number | null; // Strava: 1=race, 2=long run, 3=workout
  startLat?: number | null;
  startLon?: number | null;
  startHour?: number | null; // 0..23 local hour
  avgSpeedMs?: number | null;
  wbgtC: number;
  fitnessLoad: number; // TRIMP-equivalent physiological training impulse
  stimulusBand: FitnessStimulusBand;
  loadSource: "hr" | "pace";
  runVo2Est?: number | null;
  vo2HeatAdjusted?: boolean;
  vo2IsRace?: boolean;
}

export interface FitnessDayPoint {
  dateIso: string;
  ctl: number; // 42-day Banister chronic training load (slow-building fitness)
  atl: number; // 7-day acute training load (fast-response strain / plasma responsiveness)
  tsb: number; // ctl - atl (training stress balance / freshness)
  vo2Max?: number | null; // Smoothed physiological VO2 max estimate (mL/kg/min)
  dailyLoad: number;
  restStreakDays: number;
  activities: FitnessActivityPoint[];
}

export interface FitnessReport {
  model: {
    ctlTauDays: number;
    atlTauDays: number;
    ctlHalfLifeDays: number;
    atlHalfLifeDays: number;
    hrLoadSharePct: number;
    estHrMaxBpm: number;
    hrMaxSource?: "strava_max" | "estimated";
  };
  current: {
    ctl: number;
    atl: number;
    tsb: number;
    delta7dCtl: number;
    status: FitnessStatus;
    restStreakDays: number;
    lastActivityDateIso: string | null;
  };
  vo2?: {
    current: number | null;
    delta42d: number | null;
    peak: number | null;
    peakDateIso: string | null;
    sampleCount: number;
    heatAdjustedCount: number;
    raceCount: number;
    excludedCount: number;
    method: "hr_heat_adj" | "pace_est" | "none";
  };
  totals: {
    runsCount: number;
    totalDistanceKm: number;
    totalHours: number;
    avgLoadPerRun: number;
    peakCtl: number;
    peakCtlDateIso: string | null;
    bands: {
      easy: number;
      base: number;
      threshold: number;
      high: number;
    };
  };
  topFitnessSessions: FitnessActivityPoint[];
  timeline: FitnessDayPoint[];
}

export interface HeatAcclimatizationReport {
  source: "strava" | "sample";
  athleteName: string | null;
  windowDays: number;
  startDateIso: string;
  endDateIso: string;
  current: {
    acclimPct: number;
    plasmaPct: number;
    plasmaExpansionPct: number;
    thermoPct: number;
    estHrBenefitBpm: number;
    delta7dPct: number;
    status: AcclimatizationStatus;
    coolStreakDays: number;
    lastHeatDateIso: string | null;
  };
  totals: {
    totalOutdoorSessions: number;
    weatherMatchedSessions: number;
    heatSessionsCount: number;
    heatSessionSharePct: number;
    totalHeatHours: number;
    peakAcclimPct: number;
    peakAcclimDateIso: string | null;
    hottestWbgtC: number | null;
    hottestAirTempC: number | null;
    hottestDateIso: string | null;
    bands: {
      cool: number;
      warm: number;
      hot: number;
      extreme: number;
    };
  };
  notableHeatSessions: AcclimatizationActivityPoint[];
  timeline: AcclimatizationDayPoint[];
  fitness?: FitnessReport;
}

export interface AcclimatizationSyncProgress {
  phase: "fetching_strava" | "fetching_weather" | "computing_physics" | "complete";
  stravaPagesLoaded: number;
  activitiesFound: number;
  weatherBucketsDone: number;
  weatherBucketsTotal: number;
  weatherMatchedActivities: number;
}

export interface AcclimatizationApiResponse {
  status: "syncing" | "ready";
  progress?: AcclimatizationSyncProgress;
  report?: HeatAcclimatizationReport;
}
