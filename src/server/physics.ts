import type {
  BenchmarkReport,
  CalibrationResult,
  DisciplineMode,
  HourlyWeatherPoint,
  RouteSegment,
} from "../types/telemetry.ts";

// ==============================================================================
// LILJEGREN ET AL. (2008) PHYSICAL CONSTANTS
// ==============================================================================
const STEFANB = 5.6696e-8;
const CP_AIR = 1003.5;
const M_AIR = 28.97;
const M_H2O = 18.015;
const RATIO = (CP_AIR * M_AIR) / M_H2O;
const R_GAS = 8314.34;
const R_AIR = R_GAS / M_AIR;
const PR = CP_AIR / (CP_AIR + 1.25 * R_AIR);

const EMIS_WICK = 0.95;
const ALB_WICK = 0.4;
const D_WICK = 0.007;
const L_WICK = 0.0254;

const EMIS_GLOBE = 0.95;
const ALB_GLOBE = 0.05;
const D_GLOBE = 0.0508;
const EMIS_SFC = 0.999;
const MIN_SPEED = 0.13;
const BUOYANCY_FLOOR_MS = 0.4;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function esatMbScalar(tk: number): number {
  const y = (tk - 273.15) / (tk - 32.18);
  return 1.004 * 6.1121 * Math.exp(17.502 * y);
}

function desatDtkScalar(tk: number): number {
  const denom = tk - 32.18;
  const dy = (273.15 - 32.18) / (denom * denom);
  return esatMbScalar(tk) * 17.502 * dy;
}

function dewPointKScalar(eMb: number): number {
  const z = Math.log(Math.max(eMb, 1e-6) / (6.1121 * 1.004));
  return 273.15 + (240.97 * z) / (17.502 - z);
}

function rhFromTTdScalar(taC: number, tdC: number): number {
  const ea = esatMbScalar(tdC + 273.15);
  const es = esatMbScalar(taC + 273.15);
  return Math.min(100.0, Math.max(1.0, (100.0 * ea) / Math.max(es, 1e-6)));
}

function viscosityAirScalar(tk: number): number {
  const sigma = 3.617;
  const epsKappa = 97.0;
  const tr = tk / epsKappa;
  const omega = ((tr - 2.9) / 0.4) * -0.034 + 1.048;
  return (2.6693e-6 * Math.sqrt(M_AIR * tk)) / (sigma * sigma * omega);
}

function thermalCondAirScalar(tk: number): number {
  return (CP_AIR + 1.25 * R_AIR) * viscosityAirScalar(tk);
}

function diffusivityH2oScalar(tk: number, pMb: number): number {
  const pCrit13 = (36.4 * 218.0) ** (1.0 / 3.0);
  const tCrit512 = (132.0 * 647.3) ** (5.0 / 12.0);
  const tCrit12 = Math.sqrt(132.0 * 647.3);
  const mMix = Math.sqrt(1.0 / M_AIR + 1.0 / M_H2O);
  const pAtm = pMb / 1013.25;
  return (3.64e-4 * ((tk / tCrit12) ** 2.334) * pCrit13 * tCrit512 * mMix) / pAtm * 1e-4;
}

function evapLatentScalar(tk: number): number {
  return ((313.15 - tk) / 30.0) * -71100.0 + 2.4073e6;
}

function emisAtmScalar(tk: number, rh: number): number {
  const e = Math.max(rh * esatMbScalar(tk), 1e-4);
  return 0.575 * (e ** 0.143);
}

function hCylinderScalar(d: number, tk: number, pMb: number, speed: number): number {
  const a = 0.56;
  const b = 0.281;
  const c = 0.4;
  const rho = (pMb * 100.0) / (R_AIR * tk);
  const re = (Math.max(speed, MIN_SPEED) * rho * d) / viscosityAirScalar(tk);
  const nu = b * (re ** (1.0 - c)) * (PR ** (1.0 - a));
  return (nu * thermalCondAirScalar(tk)) / d;
}

function hSphereScalar(d: number, tk: number, pMb: number, speed: number): number {
  const rho = (pMb * 100.0) / (R_AIR * tk);
  const re = (Math.max(speed, MIN_SPEED) * rho * d) / viscosityAirScalar(tk);
  const nu = 2.0 + 0.6 * Math.sqrt(re) * (PR ** (1.0 / 3.0));
  return (nu * thermalCondAirScalar(tk)) / d;
}

export function computeSolarZenithCos(
  latDeg: Float64Array,
  lonDeg: Float64Array,
  unixTs: Float64Array
): Float64Array {
  const n = latDeg.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const daysJ2000 = (unixTs[i] - 946728000.0) / 86400.0;
    const g = (((357.529 + 0.98560028 * daysJ2000) % 360.0) + 360.0) % 360.0 * DEG2RAD;
    const q = (((280.459 + 0.98564736 * daysJ2000) % 360.0) + 360.0) % 360.0;
    const lam = (((q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2.0 * g)) % 360.0) + 360.0) % 360.0 * DEG2RAD;
    const eps = (23.439 - 3.6e-7 * daysJ2000) * DEG2RAD;

    const sinDec = Math.sin(eps) * Math.sin(lam);
    const dec = Math.asin(sinDec);
    const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));

    const gmst = (((18.697374558 + 24.06570982441908 * daysJ2000) % 24.0) + 24.0) % 24.0;
    const lmstRad = (gmst * 15.0 + lonDeg[i]) * DEG2RAD;
    const ha = lmstRad - ra;

    const latRad = latDeg[i] * DEG2RAD;
    const cza = Math.sin(latRad) * sinDec + Math.cos(latRad) * Math.cos(dec) * Math.cos(ha);
    out[i] = Math.min(1.0, Math.max(-1.0, cza));
  }
  return out;
}

export function solveLiljegrenVectorized(
  taC: Float64Array,
  rhPct: Float64Array,
  pMb: Float64Array,
  speedMs: Float64Array,
  solarWm2: Float64Array,
  fdir: Float64Array,
  cza: Float64Array,
  albSfc: Float64Array,
  postureCylinder = true,
  maxIter = 12,
  tol = 1e-3
): { tnwC: Float64Array; tgC: Float64Array; wbgtC: Float64Array; tmrC: Float64Array } {
  const n = taC.length;
  const tnwC = new Float64Array(n);
  const tgC = new Float64Array(n);
  const wbgtC = new Float64Array(n);
  const tmrC = new Float64Array(n);
  const aExp = 0.56;
  const emisBody = 0.97;
  const absBodySolar = 0.62;

  for (let i = 0; i < n; i++) {
    const tk = taC[i] + 273.15;
    const rh = Math.min(1.0, Math.max(0.01, rhPct[i] * 0.01));
    const p = pMb[i];
    const spd = speedMs[i];
    const alb = albSfc[i];
    const fd = fdir[i];
    const czaRaw = cza[i];
    const czaSafe = Math.max(czaRaw, 0.00873);
    const sza = Math.acos(Math.min(1.0, Math.max(-1.0, czaSafe)));
    const tanSza = czaRaw > 0.00873 ? Math.tan(sza) : 0.0;
    const solarEff = czaRaw > 0.00873 ? Math.max(solarWm2[i], 0.0) : 0.0;

    const eAir = rh * esatMbScalar(tk);
    const tk2 = tk * tk;
    const tk4 = tk2 * tk2;
    const lwEnv = 0.5 * (emisAtmScalar(tk, rh) * tk4 + EMIS_SFC * tk4);

    // 1. Natural Wet-Bulb Temperature (T_nw) via Newton-Raphson
    let tw = dewPointKScalar(eAir);
    const swWick =
      (1.0 - ALB_WICK) *
      solarEff *
      ((1.0 - fd) * (1.0 + (0.25 * D_WICK) / L_WICK) +
        fd * (tanSza / Math.PI + (0.25 * D_WICK) / L_WICK) +
        alb);

    for (let it = 0; it < maxIter; it++) {
      const tref = 0.5 * (tw + tk);
      const hW = hCylinderScalar(D_WICK, tref, p, spd);
      const rho = (p * 100.0) / (R_AIR * tref);
      const sc = viscosityAirScalar(tref) / (rho * diffusivityH2oScalar(tref, p));
      const leFactor = (evapLatentScalar(tref) / RATIO) * ((PR / sc) ** aExp);

      const ew = esatMbScalar(tw);
      const dew = desatDtkScalar(tw);
      const tw2 = tw * tw;
      const tw3 = tw2 * tw;
      const tw4 = tw2 * tw2;
      const fAtm = STEFANB * EMIS_WICK * (lwEnv - tw4) + swWick;
      const dfAtm = -4.0 * STEFANB * EMIS_WICK * tw3;

      const denomP = Math.max(p - ew, 1.0);
      const evapTerm = (leFactor * (ew - eAir)) / denomP;
      const devapTerm = (leFactor * dew * (p - eAir)) / (denomP * denomP);

      const gVal = tw - tk + evapTerm - fAtm / hW;
      const dgVal = 1.0 + devapTerm - dfAtm / hW;
      const step = Math.min(10.0, Math.max(-10.0, gVal / dgVal));
      tw -= step;
      if (Math.abs(step) < tol) break;
    }

    // 2. Black Globe Temperature (T_g) via Newton-Raphson
    let tg = tk;
    const swGlobe = postureCylinder
      ? (solarEff *
          (1.0 - ALB_GLOBE) *
          (fd * (tanSza / Math.PI) + 0.5 * (1.0 - fd) + 0.5 * alb)) /
        (STEFANB * EMIS_GLOBE)
      : (solarEff / (2.0 * STEFANB * EMIS_GLOBE)) *
        (1.0 - ALB_GLOBE) *
        (fd * (1.0 / (2.0 * czaSafe) - 1.0) + 1.0 + alb);

    for (let it = 0; it < maxIter; it++) {
      const trefG = 0.5 * (tg + tk);
      const hG = postureCylinder
        ? hCylinderScalar(0.15, trefG, p, spd)
        : hSphereScalar(D_GLOBE, trefG, p, spd);
      const cConv = hG / (STEFANB * EMIS_GLOBE);
      const tg2 = tg * tg;
      const tg3 = tg2 * tg;
      const tg4 = tg2 * tg2;
      const fG = tg4 + cConv * (tg - tk) - (lwEnv + swGlobe);
      const dfG = 4.0 * tg3 + cConv;
      const stepG = Math.min(15.0, Math.max(-15.0, fG / dfG));
      tg -= stepG;
      if (Math.abs(stepG) < tol) break;
    }

    const tnw = tw - 273.15;
    const tgc = tg - 273.15;
    // Wind-independent Mean Radiant Temperature (T_mr) for human cylindrical posture
    const swHuman =
      solarEff *
      absBodySolar *
      (fd * (tanSza / Math.PI) + 0.5 * (1.0 - fd) + 0.5 * alb);
    const tmrK = (lwEnv + swHuman / (STEFANB * emisBody)) ** 0.25;

    tnwC[i] = tnw;
    tgC[i] = tgc;
    wbgtC[i] = 0.7 * tnw + 0.2 * tgc + 0.1 * taC[i];
    tmrC[i] = tmrK - 273.15;
  }

  return { tnwC, tgC, wbgtC, tmrC };
}

export function minettiCostJKgM(grade: number): number {
  const g = Math.min(0.45, Math.max(-0.45, grade));
  const g2 = g * g;
  const g3 = g2 * g;
  const g4 = g3 * g;
  const g5 = g4 * g;
  return 155.4 * g5 - 30.4 * g4 - 43.3 * g3 + 46.3 * g2 + 19.5 * g + 3.6;
}

export function computeApparentWind(
  windSpeed10m: Float64Array,
  windFromDeg: Float64Array,
  bearingDeg: Float64Array,
  vMove: Float64Array,
  urbanExponent = 0.2
): { vappEff: Float64Array; vHeadSigned: Float64Array; deadzone: Uint8Array } {
  const n = windSpeed10m.length;
  const vappEff = new Float64Array(n);
  const vHeadSigned = new Float64Array(n);
  const deadzone = new Uint8Array(n);
  const scale2m = (2.0 / 10.0) ** urbanExponent;

  for (let i = 0; i < n; i++) {
    const windToRad = (((windFromDeg[i] + 180.0) % 360.0) * DEG2RAD);
    const u2m = Math.max(windSpeed10m[i], 0.0) * scale2m;
    const vwX = u2m * Math.sin(windToRad);
    const vwY = u2m * Math.cos(windToRad);

    const brRad = bearingDeg[i] * DEG2RAD;
    const ux = Math.sin(brRad);
    const uy = Math.cos(brRad);
    const vmX = vMove[i] * ux;
    const vmY = vMove[i] * uy;

    const vappX = vwX - vmX;
    const vappY = vwY - vmY;
    const vappMag = Math.hypot(vappX, vappY);
    vappEff[i] = Math.max(vappMag, BUOYANCY_FLOOR_MS);
    vHeadSigned[i] = -(vappX * ux + vappY * uy);

    const tailwindAligned = vwX * ux + vwY * uy > 0.3;
    deadzone[i] = vappMag <= 0.65 && tailwindAligned ? 1 : 0;
  }

  return { vappEff, vHeadSigned, deadzone };
}

export interface PhysicsInputArrays {
  lat: Float64Array;
  lon: Float64Array;
  bearingDeg: Float64Array;
  grade: Float64Array;
  unixTs: Float64Array;
  taC: Float64Array;
  tdC: Float64Array;
  pMb: Float64Array;
  windSpeed10m: Float64Array;
  windFromDeg: Float64Array;
  dniWm2: Float64Array;
  diffuseWm2: Float64Array;
  albedo: Float64Array;
  vMove: Float64Array;
}

export function runSegmentPhysics(
  input: PhysicsInputArrays,
  mode: DisciplineMode = "running",
  massKg = 70.0
) {
  const t0 = performance.now();
  const n = input.lat.length;

  const rhPct = new Float64Array(n);
  const ghiWm2 = new Float64Array(n);
  const fdir = new Float64Array(n);
  const cza = computeSolarZenithCos(input.lat, input.lon, input.unixTs);

  for (let i = 0; i < n; i++) {
    rhPct[i] = rhFromTTdScalar(input.taC[i], input.tdC[i]);
    const czaPos = Math.max(cza[i], 0.0);
    const dniHoriz = Math.max(input.dniWm2[i], 0.0) * czaPos;
    const dhi = Math.max(input.diffuseWm2[i], 0.0);
    const ghi = dniHoriz + dhi;
    ghiWm2[i] = ghi;
    const fd = ghi > 5.0 ? dniHoriz / Math.max(ghi, 1.0) : 0.0;
    fdir[i] = Math.min(0.92, Math.max(0.0, fd));
  }

  const { vappEff, vHeadSigned, deadzone } = computeApparentWind(
    input.windSpeed10m,
    input.windFromDeg,
    input.bearingDeg,
    input.vMove,
    0.155
  );

  const { tnwC, tgC, wbgtC, tmrC } = solveLiljegrenVectorized(
    input.taC,
    rhPct,
    input.pMb,
    vappEff,
    ghiWm2,
    fdir,
    cza,
    input.albedo,
    true
  );

  const pAeroW = new Float64Array(n);
  const hProdW = new Float64Array(n);
  const rPlusCW = new Float64Array(n);
  const eMaxW = new Float64Array(n);
  const vpdKpa = new Float64Array(n);
  const sNetW = new Float64Array(n);
  const sweatLHr = new Float64Array(n);
  const coreDriftCHr = new Float64Array(n);
  const solarZenithDeg = new Float64Array(n);

  const cda = mode === "running" ? 0.24 : 0.32;
  const adBsa = 0.202 * (massKg ** 0.425) * (1.75 ** 0.725);
  // Two-zone athletic clothing coverage (bare limbs/head + breathable jersey/shorts)
  const fCovered = mode === "running" ? 0.52 : 0.62;
  const iClBase = mode === "running" ? 0.055 : 0.062; // SI m²·K/W (~0.35-0.40 clo)
  const imBase = 0.45; // Woodcock permeability index for technical sportswear
  const swMaxW = 550.0 * adBsa; // ISO 7933 sustained athletic sweat ceiling (~1.5 L/hr at 70kg)
  const hR = 4.7;

  for (let i = 0; i < n; i++) {
    const tk = input.taC[i] + 273.15;
    const rhoAir = (input.pMb[i] * 100.0) / (R_AIR * tk);
    const vm = input.vMove[i];
    const vh = vHeadSigned[i];
    const pAero = 0.5 * rhoAir * cda * vh * Math.abs(vh) * vm;
    pAeroW[i] = pAero;

    let mTotal: number;
    let hProd: number;
    if (mode === "running") {
      const cr = minettiCostJKgM(input.grade[i]);
      // Pugh (1971) running horizontal drag delta-efficiency ~0.38 due to elastic tendon recoil
      mTotal = Math.max(cr * massKg * vm + Math.max(pAero, -35.0) / 0.38, 150.0);
      const wExt = massKg * 9.807 * vm * Math.max(input.grade[i], 0.0) + pAero;
      hProd = Math.max(mTotal - Math.max(wExt, 0.0), 120.0);
    } else {
      const totalMass = massKg + 8.0;
      const pRoll = 0.0045 * totalMass * 9.807 * vm;
      const pGrav = totalMass * 9.807 * vm * input.grade[i];
      const wMech = Math.max(pRoll + pGrav + pAero, 45.0);
      mTotal = wMech / 0.22;
      hProd = mTotal - wMech;
    }
    hProdW[i] = hProd;

    const va = vappEff[i];
    const hC = Math.max(3.5, 8.3 * (va ** 0.6));
    const hE = 16.5 * hC;

    // ISO 9920 / Havenith dynamic garment air-pumping ventilation under relative wind
    const vPump = Math.min(3.5, va);
    const corrCl = Math.exp(-0.22 * vPump + 0.020 * vPump * vPump);
    const iClDyn = iClBase * corrCl;
    const imDyn = Math.min(0.65, imBase * (1.0 + 0.12 * vPump));
    const fCl = 1.0 + 0.30 * (iClDyn / 0.155);

    const esKpa = esatMbScalar(tk) * 0.1;
    const pAKpa = rhPct[i] * 0.01 * esKpa;

    // ISO 7933 steady-state exercising skin temperature (climbs in humid low-wind air, cools in headwind)
    const tSk = Math.min(
      36.5,
      Math.max(
        Math.max(27.0, input.taC[i] - 1.5),
        12.17 +
          0.02 * input.taC[i] +
          0.044 * tmrC[i] +
          0.194 * pAKpa -
          0.253 * Math.min(va, 5.5) +
          0.00297 * (hProd / adBsa) +
          0.513 * 38.2
      )
    );
    const pSkKpa = esatMbScalar(tSk + 273.15) * 0.1;

    // Dry heat exchange (R + C) using wind-independent T_mr across bare + clothed skin
    const rCl = 1.0 / (1.0 + (hC + hR) * iClDyn);
    const rPlusC =
      adBsa *
      (1.0 - fCovered + fCovered * fCl * rCl) *
      (hR * (tmrC[i] - tSk) + hC * (input.taC[i] - tSk));

    // Exact SI evaporative resistance (R_e,T) across bare limbs + dynamic ventilated clothing
    const condBare = (1.0 - fCovered) * hE;
    const condCov = fCovered / (iClDyn / (16.5 * imDyn) + 1.0 / (fCl * hE));
    const eMax = adBsa * 0.85 * Math.max(pSkKpa - pAKpa, 0.0) * (condBare + condCov);

    // Fanger / ISO 7933 respiratory convective + evaporative heat loss
    const cRes = 0.0014 * mTotal * (34.0 - input.taC[i]);
    const eRes = 0.0173 * mTotal * Math.max(0.0, 5.87 - pAKpa);

    const eReq = hProd + rPlusC - cRes - eRes;

    // Solve ISO 7933 quadratic sweat evaporation vs dripping efficiency r_evap = 1 - 0.5 * w^2
    let eAct = 0.0;
    let sweatW = 0.0;
    if (eReq > 0.0 && eMax > 1.0) {
      const eTarget = Math.min(eReq, eMax);
      const wTarget = Math.min(1.0, eTarget / eMax);
      const rTarget = 1.0 - 0.5 * wTarget * wTarget;
      const swNeeded = eTarget / rTarget;
      if (swNeeded <= swMaxW) {
        eAct = eTarget;
        sweatW = swNeeded;
      } else {
        const aQuad = (0.5 * swMaxW) / (eMax * eMax);
        const eLim = (-1.0 + Math.sqrt(1.0 + 4.0 * aQuad * swMaxW)) / (2.0 * aQuad);
        eAct = Math.min(eMax, eReq, eLim);
        sweatW = swMaxW;
      }
    }

    const sNet = eReq - eAct;
    const sweat = Math.min((sweatW * 3600.0) / 2.426e6, 2.6);

    rPlusCW[i] = rPlusC;
    eMaxW[i] = eMax;
    vpdKpa[i] = Math.max(0.0, esKpa - pAKpa);
    sNetW[i] = sNet;
    sweatLHr[i] = sweat;
    coreDriftCHr[i] = (Math.max(sNet, 0.0) * 3600.0) / (massKg * 3470.0);
    solarZenithDeg[i] = Math.acos(cza[i]) * RAD2DEG;
  }

  const latencyMs = Number((performance.now() - t0).toFixed(3));
  return {
    latencyMs,
    rhPct,
    vpdKpa,
    tnwC,
    tgC,
    wbgtEff: wbgtC,
    vAppMs: vappEff,
    pAeroW,
    hProdW,
    rPlusCW,
    eMaxW,
    sNetW,
    sweatLHr,
    coreDriftCHr,
    deadzone,
    solarZenithDeg,
    ghiWm2,
  };
}

export function computeFeasibilityMatrix(
  segments: RouteSegment[],
  hourlyWeather: HourlyWeatherPoint[],
  dateBaseTs: number,
  mode: DisciplineMode = "running",
  massKg = 70.0,
  useDynamicPace = false
) {
  const t0 = performance.now();
  const nSeg = segments.length;
  const sampleCount = Math.min(32, nSeg);
  const sub: RouteSegment[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const idx = sampleCount === 1 ? 0 : Math.round((i * (nSeg - 1)) / (sampleCount - 1));
    sub.push(segments[idx]);
  }
  const m = sub.length;

  let validSpeedSum = 0;
  let validSpeedCount = 0;
  for (let s = 0; s < m; s++) {
    const v = sub[s].velocity_ms;
    if (v != null && Number.isFinite(v) && v >= 0.8 && v <= 18.0) {
      validSpeedSum += v;
      validSpeedCount++;
    }
  }
  const dynamicActive = useDynamicPace && validSpeedCount >= Math.max(1, Math.floor(m * 0.5));
  const meanRecSpeed = dynamicActive ? validSpeedSum / validSpeedCount : 0;

  const paceConfigs =
    mode === "running"
      ? [
          { label: "3:45/km", tag: "HIGH M", speedMs: 1000 / 225 },
          { label: "4:15/km", tag: "TEMPO", speedMs: 1000 / 255 },
          { label: "4:45/km", tag: "STEADY", speedMs: 1000 / 285 },
          { label: "5:15/km", tag: "ENDUR.", speedMs: 1000 / 315 },
          { label: "5:45/km", tag: "RECOV.", speedMs: 1000 / 345 },
        ]
      : [
          { label: "38 km/h", tag: "RACE", speedMs: 38 / 3.6 },
          { label: "34 km/h", tag: "TEMPO", speedMs: 34 / 3.6 },
          { label: "30 km/h", tag: "ENDUR.", speedMs: 30 / 3.6 },
          { label: "26 km/h", tag: "Z2", speedMs: 26 / 3.6 },
          { label: "22 km/h", tag: "RECOV.", speedMs: 22 / 3.6 },
        ];

  const nHrs = 24;
  const nPaces = paceConfigs.length;
  const total = nHrs * nPaces * m;

  const lat = new Float64Array(total);
  const lon = new Float64Array(total);
  const bearingDeg = new Float64Array(total);
  const grade = new Float64Array(total);
  const unixTs = new Float64Array(total);
  const taC = new Float64Array(total);
  const tdC = new Float64Array(total);
  const pMb = new Float64Array(total);
  const windSpeed10m = new Float64Array(total);
  const windFromDeg = new Float64Array(total);
  const dniWm2 = new Float64Array(total);
  const diffuseWm2 = new Float64Array(total);
  const albedo = new Float64Array(total);
  const vMove = new Float64Array(total);

  // Compute total route distance so each subsampled segment advances the exact elapsed time
  let totalRouteDistM = 0;
  for (let i = 0; i < nSeg; i++) {
    totalRouteDistM += segments[i].dist_m > 0 ? segments[i].dist_m : 50;
  }
  const segStepDistM = m > 0 ? totalRouteDistM / m : 50;
  const maxHrIdx = Math.max(0, hourlyWeather.length - 1);

  const interpLin = (hrFloat: number, pick: (pt: HourlyWeatherPoint) => number): number => {
    const clamped = Math.max(0, Math.min(maxHrIdx, hrFloat));
    const i0 = Math.floor(clamped);
    const i1 = Math.min(maxHrIdx, i0 + 1);
    const frac = clamped - i0;
    const y0 = pick(hourlyWeather[i0] ?? hourlyWeather[0]);
    const y1 = pick(hourlyWeather[i1] ?? hourlyWeather[i0] ?? hourlyWeather[0]);
    return y0 + (y1 - y0) * frac;
  };

  const interpDeg = (hrFloat: number): number => {
    const clamped = Math.max(0, Math.min(maxHrIdx, hrFloat));
    const i0 = Math.floor(clamped);
    const i1 = Math.min(maxHrIdx, i0 + 1);
    const frac = clamped - i0;
    const d0 = (hourlyWeather[i0] ?? hourlyWeather[0]).wind_dir_10m;
    const d1 = (hourlyWeather[i1] ?? hourlyWeather[i0] ?? hourlyWeather[0]).wind_dir_10m;
    const diff = ((((d1 - d0) % 360) + 540) % 360) - 180;
    return (((d0 + diff * frac) % 360) + 360) % 360;
  };

  let k = 0;
  for (let h = 0; h < nHrs; h++) {
    for (let p = 0; p < nPaces; p++) {
      const spd = paceConfigs[p].speedMs;
      const scale = dynamicActive && meanRecSpeed > 0 ? spd / meanRecSpeed : 1.0;
      let elapsedSec = 0;
      for (let s = 0; s < m; s++) {
        const seg = sub[s];
        const segBaseVel =
          dynamicActive && seg.velocity_ms != null && seg.velocity_ms >= 0.8 && seg.velocity_ms <= 18.0
            ? seg.velocity_ms
            : meanRecSpeed;
        const vSeg = dynamicActive
          ? Math.max(0.8, Math.min(18.0, segBaseVel * scale))
          : spd;
        elapsedSec += segStepDistM / vSeg;
        const hrFloat = h + elapsedSec / 3600;
        const ts = dateBaseTs + hrFloat * 3600;

        lat[k] = seg.lat;
        lon[k] = seg.lon;
        bearingDeg[k] = seg.bearing;
        grade[k] = seg.grade;
        unixTs[k] = ts;
        taC[k] = interpLin(hrFloat, (pt) => pt.ta_c);
        tdC[k] = interpLin(hrFloat, (pt) => pt.td_c);
        pMb[k] = interpLin(hrFloat, (pt) => pt.p_mb);
        windSpeed10m[k] = interpLin(hrFloat, (pt) => pt.wind_speed_10m);
        windFromDeg[k] = interpDeg(hrFloat);
        dniWm2[k] = interpLin(hrFloat, (pt) => pt.dni);
        diffuseWm2[k] = interpLin(hrFloat, (pt) => pt.dhi);
        albedo[k] = seg.albedo ?? 0.16;
        vMove[k] = vSeg;
        k++;
      }
    }
  }

  const res = runSegmentPhysics(
    {
      lat,
      lon,
      bearingDeg,
      grade,
      unixTs,
      taC,
      tdC,
      pMb,
      windSpeed10m,
      windFromDeg,
      dniWm2,
      diffuseWm2,
      albedo,
      vMove,
    },
    mode,
    massKg
  );

  const rows = paceConfigs.map((cfg, p) => {
    const wbgtByHour: number[] = [];
    const driftByHour: number[] = [];
    for (let h = 0; h < nHrs; h++) {
      let sumW = 0;
      let sumD = 0;
      const offset = (h * nPaces + p) * m;
      for (let s = 0; s < m; s++) {
        sumW += res.wbgtEff[offset + s];
        sumD += res.coreDriftCHr[offset + s];
      }
      wbgtByHour.push(Number((sumW / m).toFixed(1)));
      driftByHour.push(Number((sumD / m).toFixed(2)));
    }
    return {
      label: cfg.label,
      tag: cfg.tag,
      speed_ms: Number(cfg.speedMs.toFixed(3)),
      wbgt_by_hour: wbgtByHour,
      drift_by_hour: driftByHour,
    };
  });

  return {
    matrix_latency_ms: Number((performance.now() - t0).toFixed(3)),
    rows,
  };
}

export function calibrateCardiacDrift(
  segments: RouteSegment[],
  wbgtEff: number[],
  sNetW: number[]
): CalibrationResult {
  const validIndices: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    const v = segments[i].velocity_ms ?? 0;
    const hr = segments[i].hr ?? 0;
    if (v > 0.8 && hr > 75 && Number.isFinite(segments[i].grade)) {
      validIndices.push(i);
    }
  }

  if (validIndices.length < 10) {
    return {
      calibrated: false,
      reason: "Need at least 10 valid segments with heart rate > 75 bpm and speed > 0.8 m/s.",
    };
  }

  const n = validIndices.length;
  const ef = new Float64Array(n);
  const wbgt = new Float64Array(n);
  const sScaled = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const idx = validIndices[i];
    const g = Math.min(0.35, Math.max(-0.35, segments[idx].grade));
    const v = segments[idx].velocity_ms ?? 3.5;
    const hr = segments[idx].hr ?? 150;
    const costRatio = minettiCostJKgM(g) / 3.6;
    const gas = v * costRatio;
    ef[i] = (gas * 60.0) / hr;
    wbgt[i] = wbgtEff[idx] ?? 26.0;
    sScaled[i] = (sNetW[idx] ?? 100.0) / 100.0;
  }

  const i0 = Math.max(1, Math.floor(0.08 * n));
  const i1 = Math.max(4, Math.floor(0.25 * n));
  const baselineSlice = Array.from(ef.slice(i0, i1)).sort((a, b) => a - b);
  const baselineEf = baselineSlice[Math.floor(baselineSlice.length / 2)] || ef[0];

  const tailCount = Math.max(4, Math.floor(0.12 * n));
  const finalSlice = Array.from(ef.slice(n - tailCount)).sort((a, b) => a - b);
  const finalEf = finalSlice[Math.floor(finalSlice.length / 2)] || ef[n - 1];

  const efDecayPct = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    efDecayPct[i] = ((baselineEf - ef[i]) / Math.max(baselineEf, 1e-6)) * 100.0;
  }

  // 3x3 Ridge-stabilized Normal Equations: X^T X + diag(0, 0.25, 0.25)
  const A = [
    [0, 0, 0],
    [0, 0.25, 0],
    [0, 0, 0.25],
  ];
  const b = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const row = [1.0, wbgt[i], sScaled[i]];
    const y = efDecayPct[i];
    for (let r = 0; r < 3; r++) {
      b[r] += row[r] * y;
      for (let c = 0; c < 3; c++) {
        A[r][c] += row[r] * row[c];
      }
    }
  }

  // Gaussian elimination for 3x3
  const M = A.map((r, idx) => [...r, b[idx]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const div = M[col][col] || 1e-9;
    for (let j = col; j < 4; j++) M[col][j] /= div;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j < 4; j++) M[row][j] -= factor * M[col][j];
    }
  }
  const beta = [M[0][3], M[1][3], M[2][3]];

  let ssRes = 0;
  let meanY = 0;
  for (let i = 0; i < n; i++) meanY += efDecayPct[i];
  meanY /= n;

  let ssTot = 0;
  const points: CalibrationResult["points"] = [];
  const step = Math.max(1, Math.floor(n / 40));
  for (let i = 0; i < n; i++) {
    const pred = beta[0] + beta[1] * wbgt[i] + beta[2] * sScaled[i];
    ssRes += (efDecayPct[i] - pred) ** 2;
    ssTot += (efDecayPct[i] - meanY) ** 2;
    if (i % step === 0) {
      points.push({
        idx: validIndices[i],
        wbgt_eff: Number(wbgt[i].toFixed(2)),
        ef_decay_pct: Number(efDecayPct[i].toFixed(2)),
        predicted_decay_pct: Number(pred.toFixed(2)),
      });
    }
  }

  const r2 = Math.max(0, 1 - ssRes / (ssTot + 1e-9));
  const slopeWbgt = Math.abs(beta[1]) > 0.1 ? beta[1] : 0.9;
  const thresh = Math.min(34.0, Math.max(20.0, (5.0 - beta[0] - beta[2] * 1.0) / slopeWbgt));

  return {
    calibrated: true,
    segments_analyzed: n,
    baseline_ef: Number(baselineEf.toFixed(3)),
    final_ef: Number(finalEf.toFixed(3)),
    ef_decay_total_pct: Number((((baselineEf - finalEf) / Math.max(baselineEf, 1e-6)) * 100.0).toFixed(2)),
    wbgt_sensitivity_pct_per_c: Number(beta[1].toFixed(3)),
    storage_sensitivity_pct_per_100w: Number(beta[2].toFixed(3)),
    personal_wbgt_threshold_c: Number(thresh.toFixed(2)),
    r2: Number(r2.toFixed(3)),
    points,
  };
}

function liljegrenFixedPointRef(
  taC: number,
  rhPct: number,
  pMb: number,
  speedMs: number,
  solarWm2: number,
  fdir: number,
  cza: number,
  albSfc = 0.45
): number {
  const tk = taC + 273.15;
  const rh = rhPct * 0.01;
  const czaSafe = cza >= 0.00873 ? Math.max(cza, 0.00873) : 0.00873;
  const solarEff = cza >= 0.00873 ? solarWm2 : 0.0;
  const sza = Math.acos(Math.min(1.0, Math.max(-1.0, czaSafe)));
  const eair = rh * esatMbScalar(tk);
  let tw = dewPointKScalar(eair);
  const tanSza = cza > 0.00873 ? Math.tan(sza) : 0.0;
  const lwEnv = 0.5 * (emisAtmScalar(tk, rh) * tk ** 4 + EMIS_SFC * tk ** 4);

  for (let it = 0; it < 50; it++) {
    const tref = 0.5 * (tw + tk);
    const h = hCylinderScalar(D_WICK, tref, pMb, speedMs);
    const fatm =
      STEFANB * EMIS_WICK * (lwEnv - tw ** 4) +
      (1.0 - ALB_WICK) *
        solarEff *
        ((1.0 - fdir) * (1.0 + (0.25 * D_WICK) / L_WICK) +
          fdir * (tanSza / Math.PI + (0.25 * D_WICK) / L_WICK) +
          albSfc);
    const ew = esatMbScalar(tw);
    const dens = (pMb * 100.0) / (R_AIR * tref);
    const sc = viscosityAirScalar(tref) / (dens * diffusivityH2oScalar(tref, pMb));
    const twNew =
      tk -
      (evapLatentScalar(tref) / RATIO) * ((ew - eair) / (pMb - ew)) * ((PR / sc) ** 0.56) +
      fatm / h;
    if (Math.abs(twNew - tw) < 0.001) {
      tw = twNew;
      break;
    }
    tw = 0.9 * tw + 0.1 * twNew;
  }

  let tg = tk;
  for (let it = 0; it < 50; it++) {
    const tref = 0.5 * (tg + tk);
    const h = hSphereScalar(D_GLOBE, tref, pMb, speedMs);
    const tgNew =
      (lwEnv -
        (h / (STEFANB * EMIS_GLOBE)) * (tg - tk) +
        (solarEff / (2.0 * STEFANB * EMIS_GLOBE)) *
          (1.0 - ALB_GLOBE) *
          (fdir * (1.0 / (2.0 * czaSafe) - 1.0) + 1.0 + albSfc)) **
      0.25;
    if (Math.abs(tgNew - tg) < 0.001) {
      tg = tgNew;
      break;
    }
    tg = 0.9 * tg + 0.1 * tgNew;
  }

  const tnwC = tw - 273.15;
  const tgC = tg - 273.15;
  return 0.7 * tnwC + 0.2 * tgC + 0.1 * taC;
}

export function runReferenceBenchmarks(): BenchmarkReport {
  const refCases = [
    { label: "Desert Peak (42°C, 15% RH, 950 W/m²)", ta: 42.0, rh: 15.0, p: 1008.0, spd: 2.0, sol: 950.0, fd: 0.85, cza: 0.9 },
    { label: "Tropical Humid (33°C, 78% RH, 780 W/m²)", ta: 33.0, rh: 78.0, p: 1012.0, spd: 1.5, sol: 780.0, fd: 0.72, cza: 0.8 },
    { label: "Tailwind Dead-Zone (35°C, 0.4 m/s floor)", ta: 35.0, rh: 50.0, p: 1013.0, spd: 0.4, sol: 850.0, fd: 0.8, cza: 0.82 },
    { label: "Overcast Gusty (26°C, 70% RH, 180 W/m²)", ta: 26.0, rh: 70.0, p: 1005.0, spd: 6.0, sol: 180.0, fd: 0.1, cza: 0.5 },
    { label: "Nocturnal Warm (28°C, 82% RH, 0 W/m²)", ta: 28.0, rh: 82.0, p: 1011.0, spd: 1.2, sol: 0.0, fd: 0.0, cza: -0.2 },
  ];

  let maxErr = 0;
  const cases = refCases.map((c) => {
    const refWbgt = liljegrenFixedPointRef(c.ta, c.rh, c.p, c.spd, c.sol, c.fd, c.cza, 0.45);
    const { wbgtC } = solveLiljegrenVectorized(
      new Float64Array([c.ta]),
      new Float64Array([c.rh]),
      new Float64Array([c.p]),
      new Float64Array([c.spd]),
      new Float64Array([c.sol]),
      new Float64Array([c.fd]),
      new Float64Array([c.cza]),
      new Float64Array([0.45]),
      false
    );
    const absErr = Math.abs(refWbgt - wbgtC[0]);
    if (absErr > maxErr) maxErr = absErr;
    return {
      label: c.label,
      ref_wbgt_c: Number(refWbgt.toFixed(3)),
      vec_wbgt_c: Number(wbgtC[0].toFixed(3)),
      abs_err_c: Number(absErr.toFixed(4)),
      passed: absErr <= 0.2,
    };
  });

  // Warm up V8 JIT and measure 300-segment latency SLA
  const n = 300;
  const wTa = new Float64Array(n).fill(32.0);
  const wRh = new Float64Array(n).fill(60.0);
  const wP = new Float64Array(n).fill(1012.0);
  const wSpd = new Float64Array(n).fill(1.8);
  const wSol = new Float64Array(n).fill(840.0);
  const wFd = new Float64Array(n).fill(0.78);
  const wCza = new Float64Array(n).fill(0.8);
  const wAlb = new Float64Array(n).fill(0.18);
  solveLiljegrenVectorized(wTa, wRh, wP, wSpd, wSol, wFd, wCza, wAlb, true);

  const t0 = performance.now();
  solveLiljegrenVectorized(wTa, wRh, wP, wSpd, wSol, wFd, wCza, wAlb, true);
  const measuredLatency = Number((performance.now() - t0).toFixed(3));

  const { vappEff, deadzone } = computeApparentWind(
    new Float64Array([4.5]),
    new Float64Array([180.0]),
    new Float64Array([0.0]),
    new Float64Array([3.26])
  );
  const deadzoneCheckPassed = vappEff[0] >= 0.4 && deadzone[0] === 1;
  const minettiCheckPassed = Math.abs(minettiCostJKgM(0.0) - 3.6) < 1e-6;

  return {
    standard: "NOAA / Liljegren (2008) & ISO 7243",
    tolerance_c: 0.2,
    verified_max_error_c: Number(maxErr.toFixed(4)),
    target_latency_ms: 15.0,
    measured_300_seg_latency_ms: measuredLatency,
    all_passed: cases.every((c) => c.passed) && measuredLatency < 15.0 && deadzoneCheckPassed && minettiCheckPassed,
    cases,
    deadzone_check_passed: deadzoneCheckPassed,
    minetti_check_passed: minettiCheckPassed,
  };
}
