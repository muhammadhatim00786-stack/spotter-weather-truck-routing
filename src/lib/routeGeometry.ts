import {
  evaluateWeatherRisk,
  type Checkpoint,
  type CheckpointIntervalMiles,
  type DirectionStep,
  type RiskLevel,
  type RoadHazardItem,
} from './riskEngine.ts';

const EARTH_RADIUS_MILES = 3958.7613;

export function haversineMiles(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_MILES * c;
}

export interface SampledPoint {
  index: number;
  mileMarker: number;
  segmentMiles: number;
  lat: number;
  lon: number;
  etaIso: string;
}

/**
 * Samples checkpoints every N miles (10, 25, or 50) along an OSRM GeoJSON LineString
 * ([lon, lat][] coordinates). Preserves exact total mileage conservation across segmentMiles.
 */
export function sampleCheckpointsAlongLine(
  coordinatesLonLat: [number, number][],
  osrmDistanceMeters: number,
  osrmDurationSeconds: number,
  departureIso: string,
  intervalMiles: CheckpointIntervalMiles
): {
  points: SampledPoint[];
  polylineLatLon: [number, number][];
  totalMiles: number;
  durationMinutes: number;
} {
  if (coordinatesLonLat.length === 0) {
    return {
      points: [],
      polylineLatLon: [],
      totalMiles: 0,
      durationMinutes: 0,
    };
  }

  const polylineLatLon: [number, number][] = coordinatesLonLat.map(([lon, lat]) => [
    lat,
    lon,
  ]);

  // Compute cumulative geometry miles along vertices
  const cumGeomMiles: number[] = [0];
  for (let i = 1; i < polylineLatLon.length; i++) {
    const [lat1, lon1] = polylineLatLon[i - 1];
    const [lat2, lon2] = polylineLatLon[i];
    cumGeomMiles.push(cumGeomMiles[i - 1] + haversineMiles(lat1, lon1, lat2, lon2));
  }

  const geomTotalMiles = cumGeomMiles[cumGeomMiles.length - 1];
  const osrmTotalMiles = osrmDistanceMeters / 1609.344;
  const totalMiles = osrmTotalMiles > 0 ? osrmTotalMiles : geomTotalMiles;
  const durationMinutes = osrmDurationSeconds / 60;
  const departureMs = new Date(departureIso).getTime();

  // Build target mile markers: 0, interval, 2*interval, ..., totalMiles
  const targets: number[] = [0];
  let nextMile = intervalMiles;
  while (nextMile < totalMiles - 0.5) {
    targets.push(nextMile);
    nextMile += intervalMiles;
  }
  if (totalMiles > 0.5) {
    targets.push(totalMiles);
  }

  const scaleFactor = geomTotalMiles > 0 ? totalMiles / geomTotalMiles : 1;

  const interpolateAtMile = (targetRouteMile: number): [number, number] => {
    if (targetRouteMile <= 0 || polylineLatLon.length === 1) {
      return polylineLatLon[0];
    }
    if (targetRouteMile >= totalMiles) {
      return polylineLatLon[polylineLatLon.length - 1];
    }
    const targetGeomMile = targetRouteMile / scaleFactor;
    let segIdx = 0;
    while (
      segIdx < cumGeomMiles.length - 2 &&
      cumGeomMiles[segIdx + 1] < targetGeomMile
    ) {
      segIdx++;
    }
    const segStart = cumGeomMiles[segIdx];
    const segEnd = cumGeomMiles[segIdx + 1];
    const segLen = segEnd - segStart;
    const t = segLen > 0 ? (targetGeomMile - segStart) / segLen : 0;
    const [lat1, lon1] = polylineLatLon[segIdx];
    const [lat2, lon2] = polylineLatLon[segIdx + 1];
    return [lat1 + (lat2 - lat1) * t, lon1 + (lon2 - lon1) * t];
  };

  const points: SampledPoint[] = targets.map((mile, idx) => {
    const [lat, lon] = interpolateAtMile(mile);
    const prevMid = idx === 0 ? 0 : (targets[idx - 1] + mile) / 2;
    const nextMid =
      idx === targets.length - 1 ? totalMiles : (mile + targets[idx + 1]) / 2;
    const segmentMiles = Math.max(0, nextMid - prevMid);

    const progress = totalMiles > 0 ? mile / totalMiles : 0;
    const etaMs = departureMs + progress * osrmDurationSeconds * 1000;

    return {
      index: idx,
      mileMarker: Number(mile.toFixed(1)),
      segmentMiles: Number(segmentMiles.toFixed(2)),
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
      etaIso: new Date(etaMs).toISOString(),
    };
  });

  return {
    points,
    polylineLatLon,
    totalMiles,
    durationMinutes,
  };
}

export interface OsrmStepInput {
  distance: number;
  duration: number;
  name?: string;
  ref?: string;
  maneuver: {
    type: string;
    modifier?: string;
    location: [number, number];
    exit?: number;
  };
}

function formatModifier(modifier?: string): string {
  if (!modifier) return '';
  switch (modifier) {
    case 'slight left':
      return 'slightly left';
    case 'slight right':
      return 'slightly right';
    case 'sharp left':
      return 'sharply left';
    case 'sharp right':
      return 'sharply right';
    case 'uturn':
      return 'U-turn';
    default:
      return modifier;
  }
}

export function formatOsrmStepInstruction(step: OsrmStepInput): string {
  const { type, modifier, exit } = step.maneuver;
  const roadLabel = step.ref && step.name && !step.name.includes(step.ref)
    ? `${step.ref} (${step.name})`
    : step.name || step.ref || '';
  const ontoRoad = roadLabel ? ` onto ${roadLabel}` : '';
  const onRoad = roadLabel ? ` on ${roadLabel}` : '';
  const mod = formatModifier(modifier);

  switch (type) {
    case 'depart':
      return roadLabel ? `Depart${onRoad}` : 'Depart from origin';
    case 'arrive':
      return 'Arrive at destination';
    case 'merge':
      return `Merge ${mod || 'ahead'}${ontoRoad}`.trim();
    case 'on ramp':
    case 'ramp':
      return `Take ramp ${mod}${ontoRoad}`.replace(/\s+/g, ' ').trim();
    case 'off ramp':
      return `Take exit ${mod}${ontoRoad}`.replace(/\s+/g, ' ').trim();
    case 'fork':
      return `Keep ${mod || 'straight'} at fork${ontoRoad}`.trim();
    case 'roundabout':
    case 'rotary':
      return `Enter roundabout${exit ? `, take exit ${exit}` : ''}${ontoRoad}`;
    case 'end of road':
      return `Turn ${mod || 'ahead'}${ontoRoad}`.trim();
    case 'continue':
    case 'new name':
      return roadLabel ? `Continue${ontoRoad}` : 'Continue straight';
    case 'turn':
      if (mod === 'U-turn') return `Make a U-turn${ontoRoad}`;
      if (mod === 'straight') return `Continue straight${ontoRoad}`;
      return `Turn ${mod || 'ahead'}${ontoRoad}`.trim();
    default:
      return roadLabel ? `Head ${mod || 'forward'}${ontoRoad}`.trim() : 'Continue';
  }
}

export function parseOsrmSteps(
  rawSteps: OsrmStepInput[],
  totalMiles: number
): DirectionStep[] {
  if (!rawSteps || rawSteps.length === 0) return [];

  let cumMiles = 0;
  const mapped: DirectionStep[] = [];
  for (let index = 0; index < rawSteps.length; index++) {
    const step = rawSteps[index];
    const distMiles = step.distance / 1609.344;
    const startMile = Number(cumMiles.toFixed(2));
    cumMiles += distMiles;
    const endMile =
      index === rawSteps.length - 1
        ? Number(totalMiles.toFixed(2))
        : Number(Math.min(totalMiles, cumMiles).toFixed(2));

    // Skip synthetic intermediate leg "arrive" at a via-waypoint
    if (index < rawSteps.length - 1 && step.maneuver.type === 'arrive') {
      continue;
    }

    const normalizedStep: OsrmStepInput =
      index > 0 && step.maneuver.type === 'depart'
        ? {
            ...step,
            maneuver: {
              ...step.maneuver,
              type: 'continue',
              modifier: step.maneuver.modifier || 'straight',
            },
          }
        : step;

    const roadName =
      normalizedStep.ref &&
      normalizedStep.name &&
      !normalizedStep.name.includes(normalizedStep.ref)
        ? `${normalizedStep.ref} · ${normalizedStep.name}`
        : normalizedStep.name || normalizedStep.ref || 'Highway segment';

    mapped.push({
      index: mapped.length,
      instruction: formatOsrmStepInstruction(normalizedStep),
      roadName,
      maneuverType: normalizedStep.maneuver.type,
      maneuverModifier: normalizedStep.maneuver.modifier,
      distanceMiles: Number(distMiles.toFixed(2)),
      durationMinutes: Number((normalizedStep.duration / 60).toFixed(1)),
      startMile,
      endMile,
      lat: normalizedStep.maneuver.location[1],
      lon: normalizedStep.maneuver.location[0],
    });
  }
  return mapped;
}

/**
 * Interpolates [lat, lon] position and heading degrees along a polyline at a given mile progress.
 */
export function interpolateRoutePositionAtMile(
  polylineLatLon: [number, number][],
  totalMiles: number,
  currentMile: number
): { lat: number; lon: number; bearingDeg: number } {
  if (polylineLatLon.length === 0) {
    return { lat: 0, lon: 0, bearingDeg: 0 };
  }
  if (polylineLatLon.length === 1 || totalMiles <= 0) {
    return {
      lat: polylineLatLon[0][0],
      lon: polylineLatLon[0][1],
      bearingDeg: 0,
    };
  }

  const cumGeomMiles: number[] = [0];
  for (let i = 1; i < polylineLatLon.length; i++) {
    cumGeomMiles.push(
      cumGeomMiles[i - 1] +
        haversineMiles(
          polylineLatLon[i - 1][0],
          polylineLatLon[i - 1][1],
          polylineLatLon[i][0],
          polylineLatLon[i][1]
        )
    );
  }
  const geomTotal = cumGeomMiles[cumGeomMiles.length - 1];
  const progress = Math.max(0, Math.min(1, currentMile / totalMiles));
  const targetGeom = progress * geomTotal;

  let segIdx = 0;
  while (
    segIdx < cumGeomMiles.length - 2 &&
    cumGeomMiles[segIdx + 1] < targetGeom
  ) {
    segIdx++;
  }

  const segStart = cumGeomMiles[segIdx];
  const segEnd = cumGeomMiles[segIdx + 1];
  const segLen = segEnd - segStart;
  const t = segLen > 0 ? (targetGeom - segStart) / segLen : 0;

  const [lat1, lon1] = polylineLatLon[segIdx];
  const [lat2, lon2] = polylineLatLon[segIdx + 1];
  const lat = lat1 + (lat2 - lat1) * t;
  const lon = lon1 + (lon2 - lon1) * t;

  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const rLat1 = (lat1 * Math.PI) / 180;
  const rLat2 = (lat2 * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(rLat2);
  const x =
    Math.cos(rLat1) * Math.sin(rLat2) -
    Math.sin(rLat1) * Math.cos(rLat2) * Math.cos(dLon);
  const bearingDeg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;

  return { lat, lon, bearingDeg };
}

export interface GpsRouteProjection {
  snappedLat: number;
  snappedLon: number;
  mileAlongRoute: number;
  offRouteMiles: number;
  segmentBearingDeg: number;
  currentStepIndex: number;
  distanceToNextStepMiles: number;
  isOffRoute: boolean;
  hasArrived: boolean;
}

function computeBearingDegrees(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const rLat1 = (lat1 * Math.PI) / 180;
  const rLat2 = (lat2 * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(rLat2);
  const x =
    Math.cos(rLat1) * Math.sin(rLat2) -
    Math.sin(rLat1) * Math.cos(rLat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Projects live GPS coordinates onto the active route polyline to compute exact
 * route mileage, lateral off-route distance, segment bearing, and active turn-by-turn step.
 */
export function projectGpsOntoRoute(
  polylineLatLon: [number, number][],
  steps: DirectionStep[],
  totalMiles: number,
  gpsLat: number,
  gpsLon: number,
  offRouteThresholdMiles = 0.35
): GpsRouteProjection {
  if (polylineLatLon.length === 0) {
    return {
      snappedLat: gpsLat,
      snappedLon: gpsLon,
      mileAlongRoute: 0,
      offRouteMiles: 0,
      segmentBearingDeg: 0,
      currentStepIndex: 0,
      distanceToNextStepMiles: 0,
      isOffRoute: false,
      hasArrived: false,
    };
  }

  if (polylineLatLon.length === 1) {
    const offRouteMiles = haversineMiles(
      gpsLat,
      gpsLon,
      polylineLatLon[0][0],
      polylineLatLon[0][1]
    );
    return {
      snappedLat: polylineLatLon[0][0],
      snappedLon: polylineLatLon[0][1],
      mileAlongRoute: 0,
      offRouteMiles: Number(offRouteMiles.toFixed(2)),
      segmentBearingDeg: 0,
      currentStepIndex: 0,
      distanceToNextStepMiles: 0,
      isOffRoute: offRouteMiles > offRouteThresholdMiles,
      hasArrived: offRouteMiles <= 0.15,
    };
  }

  const cumGeomMiles: number[] = [0];
  for (let i = 1; i < polylineLatLon.length; i++) {
    cumGeomMiles.push(
      cumGeomMiles[i - 1] +
        haversineMiles(
          polylineLatLon[i - 1][0],
          polylineLatLon[i - 1][1],
          polylineLatLon[i][0],
          polylineLatLon[i][1]
        )
    );
  }
  const geomTotal = cumGeomMiles[cumGeomMiles.length - 1];
  const scaleFactor = geomTotal > 0 && totalMiles > 0 ? totalMiles / geomTotal : 1;

  // Local planar projection weighted by cos(latitude) for fast, accurate perpendicular clamping
  const cosLat = Math.max(0.1, Math.cos((gpsLat * Math.PI) / 180));
  let bestDistSq = Infinity;
  let bestSegIdx = 0;
  let bestT = 0;
  let bestLat = polylineLatLon[0][0];
  let bestLon = polylineLatLon[0][1];

  for (let i = 0; i < polylineLatLon.length - 1; i++) {
    const [lat1, lon1] = polylineLatLon[i];
    const [lat2, lon2] = polylineLatLon[i + 1];

    const ax = (lon1 - gpsLon) * cosLat;
    const ay = lat1 - gpsLat;
    const bx = (lon2 - gpsLon) * cosLat;
    const by = lat2 - gpsLat;

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    let t = 0;
    if (lenSq > 1e-16) {
      t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
    }

    const px = ax + dx * t;
    const py = ay + dy * t;
    const distSq = px * px + py * py;

    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestSegIdx = i;
      bestT = t;
      bestLat = lat1 + (lat2 - lat1) * t;
      bestLon = lon1 + (lon2 - lon1) * t;
    }
  }

  const offRouteMiles = haversineMiles(gpsLat, gpsLon, bestLat, bestLon);
  const segGeomStart = cumGeomMiles[bestSegIdx];
  const segGeomEnd = cumGeomMiles[bestSegIdx + 1];
  const snappedGeomMiles = segGeomStart + (segGeomEnd - segGeomStart) * bestT;
  const mileAlongRoute = Math.max(
    0,
    Math.min(totalMiles, snappedGeomMiles * scaleFactor)
  );

  const [segLat1, segLon1] = polylineLatLon[bestSegIdx];
  const [segLat2, segLon2] = polylineLatLon[bestSegIdx + 1];
  const segmentBearingDeg = computeBearingDegrees(
    segLat1,
    segLon1,
    segLat2,
    segLon2
  );

  let currentStepIndex = 0;
  if (steps.length > 0) {
    const foundIdx = steps.findIndex(
      (s, idx) =>
        mileAlongRoute >= s.startMile &&
        (mileAlongRoute < s.endMile || idx === steps.length - 1)
    );
    currentStepIndex = foundIdx >= 0 ? foundIdx : 0;
  }

  const activeStep = steps[currentStepIndex];
  const distanceToNextStepMiles = activeStep
    ? Math.max(0, activeStep.endMile - mileAlongRoute)
    : Math.max(0, totalMiles - mileAlongRoute);

  const isOffRoute = offRouteMiles > offRouteThresholdMiles;
  const hasArrived =
    !isOffRoute && totalMiles - mileAlongRoute <= 0.15;

  return {
    snappedLat: Number(bestLat.toFixed(6)),
    snappedLon: Number(bestLon.toFixed(6)),
    mileAlongRoute: Number(mileAlongRoute.toFixed(2)),
    offRouteMiles: Number(offRouteMiles.toFixed(2)),
    segmentBearingDeg: Math.round(segmentBearingDeg),
    currentStepIndex,
    distanceToNextStepMiles: Number(distanceToNextStepMiles.toFixed(2)),
    isOffRoute,
    hasArrived,
  };
}

export function convertMpsToMph(speedMps: number | null | undefined): number | null {
  if (speedMps === null || speedMps === undefined || !Number.isFinite(speedMps) || speedMps < 0) {
    return null;
  }
  return Math.round(speedMps * 2.23694);
}

export function milesToKm(miles: number): number {
  return Number((Math.max(0, miles) * 1.609344).toFixed(1));
}

export function mphToKmh(mph: number): number {
  return Math.round(Math.max(0, mph) * 1.609344);
}

/**
 * Automatic map day/night schedule based on local clock time (6 AM - 6 PM Day, 6 PM - 6 AM Night).
 * Completely independent of UI light/dark theme toggle.
 */
export function isNightTime(date: Date = new Date()): boolean {
  const hour = date.getHours();
  return hour >= 18 || hour < 6;
}

/**
 * Splits a route polyline at a given mile progress so navigation can render
 * traveled segments differently from the active remaining Google-Maps-style route line.
 */
export function splitPolylineAtMile(
  polylineLatLon: [number, number][],
  totalMiles: number,
  currentMile: number
): {
  traveled: [number, number][];
  remaining: [number, number][];
} {
  if (polylineLatLon.length === 0) {
    return { traveled: [], remaining: [] };
  }
  if (polylineLatLon.length === 1 || totalMiles <= 0) {
    return {
      traveled: [polylineLatLon[0]],
      remaining: [...polylineLatLon],
    };
  }

  const clampedMile = Math.max(0, Math.min(totalMiles, currentMile));
  if (clampedMile <= 0.01) {
    return {
      traveled: [polylineLatLon[0]],
      remaining: [...polylineLatLon],
    };
  }
  if (clampedMile >= totalMiles - 0.01) {
    return {
      traveled: [...polylineLatLon],
      remaining: [polylineLatLon[polylineLatLon.length - 1]],
    };
  }

  const cumGeomMiles: number[] = [0];
  for (let i = 1; i < polylineLatLon.length; i++) {
    cumGeomMiles.push(
      cumGeomMiles[i - 1] +
        haversineMiles(
          polylineLatLon[i - 1][0],
          polylineLatLon[i - 1][1],
          polylineLatLon[i][0],
          polylineLatLon[i][1]
        )
    );
  }
  const geomTotal = cumGeomMiles[cumGeomMiles.length - 1];
  const targetGeom = (clampedMile / totalMiles) * geomTotal;

  let segIdx = 0;
  while (
    segIdx < cumGeomMiles.length - 2 &&
    cumGeomMiles[segIdx + 1] < targetGeom
  ) {
    segIdx++;
  }

  const segStart = cumGeomMiles[segIdx];
  const segEnd = cumGeomMiles[segIdx + 1];
  const segLen = segEnd - segStart;
  const t = segLen > 0 ? (targetGeom - segStart) / segLen : 0;

  const [lat1, lon1] = polylineLatLon[segIdx];
  const [lat2, lon2] = polylineLatLon[segIdx + 1];
  const splitPoint: [number, number] = [
    Number((lat1 + (lat2 - lat1) * t).toFixed(6)),
    Number((lon1 + (lon2 - lon1) * t).toFixed(6)),
  ];

  const traveled = [...polylineLatLon.slice(0, segIdx + 1), splitPoint];
  const remaining = [splitPoint, ...polylineLatLon.slice(segIdx + 1)];

  return { traveled, remaining };
}

export interface RemainingNavMetrics {
  remainingMiles: number;
  remainingKm: number;
  remainingMinutes: number;
  etaIso: string;
}

/**
 * Computes real remaining distance (mi & km), estimated minutes left, and arrival ETA
 * from route metrics and live GPS speed when moving.
 */
export function calculateRemainingNavigationMetrics(
  totalMiles: number,
  totalDurationMinutes: number,
  mileAlongRoute: number,
  liveSpeedMph: number | null,
  nowMs: number = Date.now()
): RemainingNavMetrics {
  const remainingMiles = Math.max(0, totalMiles - mileAlongRoute);
  const remainingKm = milesToKm(remainingMiles);

  const avgRouteMph =
    totalDurationMinutes > 0 && totalMiles > 0
      ? totalMiles / (totalDurationMinutes / 60)
      : 55;
  const effectiveSpeedMph =
    liveSpeedMph !== null && liveSpeedMph >= 10 ? liveSpeedMph : avgRouteMph;

  const remainingMinutes =
    remainingMiles <= 0.05
      ? 0
      : Math.max(1, Math.round((remainingMiles / Math.max(5, effectiveSpeedMph)) * 60));

  const etaIso = new Date(nowMs + remainingMinutes * 60 * 1000).toISOString();

  return {
    remainingMiles: Number(remainingMiles.toFixed(1)),
    remainingKm,
    remainingMinutes,
    etaIso,
  };
}

export function findClosestForecastHourIndex(
  hourlyTimes: string[],
  targetIso: string
): number {
  if (hourlyTimes.length === 0) return 0;
  const targetMs = new Date(targetIso).getTime();
  let bestIdx = 0;
  let bestDiff = Infinity;

  for (let i = 0; i < hourlyTimes.length; i++) {
    // Open-Meteo returns GMT ISO without trailing Z (e.g. "2026-12-10T03:00")
    const raw = hourlyTimes[i];
    const normalized = raw.endsWith('Z') || raw.includes('+') ? raw : `${raw}Z`;
    const tMs = new Date(normalized).getTime();
    const diff = Math.abs(tMs - targetMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export interface LocationInputValue {
  id?: string;
  label: string;
  lat?: number;
  lon?: number;
}

export type PinTarget = 'from' | 'to' | { stopIndex: number };

export function isSamePinTarget(
  a: PinTarget | null,
  b: PinTarget | null
): boolean {
  if (a === null || b === null) return false;
  if (a === 'from' || b === 'from' || a === 'to' || b === 'to') {
    return a === b;
  }
  return a.stopIndex === b.stopIndex;
}

export function reorderStopsList<T>(
  stops: T[],
  index: number,
  direction: -1 | 1
): T[] {
  const nextIndex = index + direction;
  if (
    index < 0 ||
    index >= stops.length ||
    nextIndex < 0 ||
    nextIndex >= stops.length
  ) {
    return stops;
  }
  const copy = [...stops];
  const [moved] = copy.splice(index, 1);
  copy.splice(nextIndex, 0, moved);
  return copy;
}

export function swapWaypoints(
  from: LocationInputValue,
  stops: LocationInputValue[],
  to: LocationInputValue
): {
  from: LocationInputValue;
  stops: LocationInputValue[];
  to: LocationInputValue;
} {
  return {
    from: to,
    stops: [...stops].reverse(),
    to: from,
  };
}

export interface UpcomingHazardResult<T extends { mileMarker: number; risk: { level: string; numericScore: number; reason: string } }> {
  checkpoint: T;
  milesAhead: number;
}

/**
 * Shared real-time hazard detector used by both Live GPS Navigation and Demo Test Auto-Drive.
 * Looks slightly behind (-5 mi) and ahead (+35 mi) to find the highest-risk hazard (>= Moderate).
 */
export function findUpcomingHazardAtMile<
  T extends { mileMarker: number; risk: { level: string; numericScore: number; reason: string } }
>(
  checkpoints: T[],
  currentMile: number,
  lookbehindMiles = 5,
  lookaheadMiles = 35
): UpcomingHazardResult<T> | null {
  const nearby = checkpoints.filter(
    (cp) =>
      cp.mileMarker >= currentMile - lookbehindMiles &&
      cp.mileMarker <= currentMile + lookaheadMiles &&
      cp.risk.numericScore >= 2
  );
  if (nearby.length === 0) return null;

  const worst = nearby.reduce<T>(
    (acc, cp) => (cp.risk.numericScore > acc.risk.numericScore ? cp : acc),
    nearby[0]
  );

  return {
    checkpoint: worst,
    milesAhead: Number(Math.max(0, worst.mileMarker - currentMile).toFixed(1)),
  };
}

/**
 * Formats turn distance in Google Maps style: meters when < 1000 m, km & mi otherwise.
 */
export function formatManeuverDistance(miles: number): {
  short: string;
  spoken: string;
  meters: number;
} {
  const safeMiles = Math.max(0, Number.isFinite(miles) ? miles : 0);
  const meters = Math.round(safeMiles * 1609.344);
  if (meters < 25) {
    return { short: 'Now', spoken: 'now', meters };
  }
  if (meters < 1000) {
    const rounded = meters < 100 ? Math.round(meters / 10) * 10 : Math.round(meters / 50) * 50;
    const displayMeters = Math.max(20, rounded);
    return {
      short: `In ${displayMeters} m`,
      spoken: `in ${displayMeters} meters`,
      meters: displayMeters,
    };
  }
  const km = safeMiles * 1.609344;
  return {
    short: `In ${km.toFixed(1)} km`,
    spoken: `in ${km.toFixed(1)} kilometers`,
    meters,
  };
}

/**
 * Projects a lat/lon coordinate forward along a compass bearing so the navigation
 * camera centers slightly ahead of the truck (placing the truck in the lower third).
 */
export function projectPointAhead(
  lat: number,
  lon: number,
  bearingDeg: number,
  aheadMiles: number
): [number, number] {
  if (aheadMiles <= 0 || !Number.isFinite(bearingDeg)) {
    return [lat, lon];
  }
  const rLat = (lat * Math.PI) / 180;
  const rLon = (lon * Math.PI) / 180;
  const brng = (bearingDeg * Math.PI) / 180;
  const dByR = aheadMiles / EARTH_RADIUS_MILES;

  const nextLat = Math.asin(
    Math.sin(rLat) * Math.cos(dByR) +
      Math.cos(rLat) * Math.sin(dByR) * Math.cos(brng)
  );
  const nextLon =
    rLon +
    Math.atan2(
      Math.sin(brng) * Math.sin(dByR) * Math.cos(rLat),
      Math.cos(dByR) - Math.sin(rLat) * Math.sin(nextLat)
    );

  return [
    Number(((nextLat * 180) / Math.PI).toFixed(6)),
    Number(((nextLon * 180) / Math.PI).toFixed(6)),
  ];
}

/**
 * Extracts real slow-speed bottleneck zones from OSRM leg speed annotations (m/s).
 */
export function detectOsrmSlowZones(
  coordinatesLonLat: [number, number][],
  speedAnnotationsMps: number[],
  totalMiles: number,
  routeIndex: number
): RoadHazardItem[] {
  if (
    coordinatesLonLat.length < 2 ||
    speedAnnotationsMps.length === 0 ||
    totalMiles <= 0
  ) {
    return [];
  }

  const segMilesList: number[] = [];
  let geomTotal = 0;
  for (let i = 0; i < coordinatesLonLat.length - 1; i++) {
    const [lon1, lat1] = coordinatesLonLat[i];
    const [lon2, lat2] = coordinatesLonLat[i + 1];
    const d = haversineMiles(lat1, lon1, lat2, lon2);
    segMilesList.push(d);
    geomTotal += d;
  }
  const scale = geomTotal > 0 ? totalMiles / geomTotal : 1;

  const zones: RoadHazardItem[] = [];
  let runMiles = 0;
  let runSpeedSum = 0;
  let runCount = 0;
  let runStartMile = 0;
  let runMidLat = 0;
  let runMidLon = 0;
  let cumMiles = 0;

  const flushRun = () => {
    if (runMiles >= 0.35 && runCount > 0) {
      const avgMps = runSpeedSum / runCount;
      const avgMph = Math.max(1, Math.round(avgMps * 2.23694));
      const endMile = Number((runStartMile + runMiles).toFixed(1));
      zones.push({
        id: `r${routeIndex}-slow-${zones.length}`,
        category: 'slow_traffic',
        severity: avgMph <= 15 ? 'High' : 'Moderate',
        title:
          avgMph <= 15
            ? `Heavy Traffic Jam (~${avgMph} mph)`
            : `Slow Traffic Zone (~${avgMph} mph)`,
        detail: `OSRM live speed drops to ${avgMph} mph over ${runMiles.toFixed(
          1
        )} mi (Mile ${runStartMile.toFixed(1)}–${endMile.toFixed(1)}).`,
        lat: Number(runMidLat.toFixed(5)),
        lon: Number(runMidLon.toFixed(5)),
        mileMarker: Number(runStartMile.toFixed(1)),
        startMile: Number(runStartMile.toFixed(2)),
        endMile,
        speedMph: avgMph,
        source: 'OSRM',
      });
    }
    runMiles = 0;
    runSpeedSum = 0;
    runCount = 0;
  };

  const count = Math.min(segMilesList.length, speedAnnotationsMps.length);
  for (let i = 0; i < count; i++) {
    const segMi = segMilesList[i] * scale;
    const speedMps = speedAnnotationsMps[i];
    // < 13.8 m/s (~31 mph) sustained outside first/last 0.35 miles of urban terminal
    const isInterior = cumMiles > 0.35 && cumMiles < totalMiles - 0.35;
    if (isInterior && Number.isFinite(speedMps) && speedMps > 0 && speedMps < 13.8) {
      if (runCount === 0) {
        runStartMile = cumMiles;
        runMidLon = coordinatesLonLat[i][0];
        runMidLat = coordinatesLonLat[i][1];
      }
      runMiles += segMi;
      runSpeedSum += speedMps;
      runCount += 1;
    } else {
      flushRun();
    }
    cumMiles += segMi;
  }
  flushRun();

  // Keep up to 6 most significant congestion segments cleanly spaced
  return zones.slice(0, 6);
}

/**
 * Accumulates continuous bearing degrees across 0/360 wrap-around so CSS 3D map
 * rotation always takes the shortest angular path without spinning backwards.
 */
export function accumulateContinuousBearing(
  prevContinuousDeg: number | null,
  nextBearingDeg: number
): number {
  const normalizedNext = ((nextBearingDeg % 360) + 360) % 360;
  if (prevContinuousDeg === null || !Number.isFinite(prevContinuousDeg)) {
    return normalizedNext;
  }
  const currentMod = ((prevContinuousDeg % 360) + 360) % 360;
  let delta = normalizedNext - currentMod;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return prevContinuousDeg + delta;
}

/**
 * Keeps the navigation screen clean during long straight highway cruising by
 * expanding the full turn banner only when approaching a maneuver (<= 1.25 mi),
 * departing, or arriving.
 */
export function shouldExpandTurnBanner(
  distanceToNextStepMiles: number,
  stepIndex: number,
  hasArrived: boolean,
  isManualPreview = false
): boolean {
  if (hasArrived || isManualPreview || stepIndex === 0) return true;
  return distanceToNextStepMiles <= 1.0;
}

export interface SaferRouteSuggestion<T> {
  route: T;
  currentMaxLevel: string;
  saferMaxLevel: string;
  reason: string;
}

/**
 * Finds a strictly safer alternative route from the analyzed corridor options
 * using the PDF safety hierarchy (severeMiles -> highMiles -> averageRisk -> duration).
 */
export function findSaferAlternativeRoute<
  T extends {
    id: string;
    name: string;
    summary: {
      maxRiskLevel: string;
      severeMiles: number;
      highMiles: number;
      averageRisk: number;
      durationMinutes: number;
    };
  }
>(routes: T[], currentRouteId: string): SaferRouteSuggestion<T> | null {
  const current = routes.find((r) => r.id === currentRouteId);
  if (!current || routes.length < 2) return null;

  const RISK_ORDER: Record<string, number> = {
    Low: 1,
    Moderate: 2,
    High: 3,
    Severe: 4,
    'No Travel': 5,
  };

  const scoreTuple = (r: T) => [
    RISK_ORDER[r.summary.maxRiskLevel] ?? 3,
    r.summary.severeMiles,
    r.summary.highMiles,
    r.summary.averageRisk,
    r.summary.durationMinutes,
  ];

  const isStrictlySafer = (cand: T, base: T): boolean => {
    const a = scoreTuple(cand);
    const b = scoreTuple(base);
    for (let i = 0; i < 4; i++) {
      if (a[i] < b[i]) return true;
      if (a[i] > b[i]) return false;
    }
    return false;
  };

  const candidates = routes
    .filter((r) => r.id !== currentRouteId && isStrictlySafer(r, current))
    .sort((a, b) => {
      const ta = scoreTuple(a);
      const tb = scoreTuple(b);
      for (let i = 0; i < ta.length; i++) {
        if (ta[i] !== tb[i]) return ta[i] - tb[i];
      }
      return 0;
    });

  if (candidates.length === 0) return null;
  const best = candidates[0];
  return {
    route: best,
    currentMaxLevel: current.summary.maxRiskLevel,
    saferMaxLevel: best.summary.maxRiskLevel,
    reason: `${best.name} is safer (${best.summary.maxRiskLevel} max vs ${current.summary.maxRiskLevel})`,
  };
}

/**
 * Selects an appropriate Leaflet street zoom level for Demo Auto-Drive speed so map
 * tiles stay sharp while never outrunning network tile loading.
 */
export function getDemoCameraZoomForSpeed(speedMultiplier: number): number {
  if (speedMultiplier <= 2) return 17;
  if (speedMultiplier <= 5) return 16;
  return 15;
}

/**
 * Advances Demo Auto-Drive mileage with sub-hundredth precision (4 decimal places) so slow
 * 1x real-time speeds (~0.0045 mi per 250ms tick) move smoothly without rounding back to zero.
 */
export function advanceDemoMile(
  currentMile: number,
  cruiseMph: number,
  elapsedSeconds: number,
  speedMultiplier: number,
  totalMiles: number
): { nextMile: number; arrived: boolean } {
  if (totalMiles <= 0) {
    return { nextMile: 0, arrived: false };
  }
  const deltaMiles = (cruiseMph / 3600) * elapsedSeconds * speedMultiplier;
  const rawNext = currentMile + deltaMiles;
  if (rawNext >= totalMiles) {
    return {
      nextMile: Math.round(totalMiles * 10000) / 10000,
      arrived: true,
    };
  }
  return {
    nextMile: Math.round(rawNext * 10000) / 10000,
    arrived: false,
  };
}

export interface FastRoutePath {
  coords: [number, number][];
  cumGeomMiles: number[];
  geomTotalMiles: number;
  totalMiles: number;
}

/**
 * Precomputes cumulative geodesic distances once per route so per-frame animation
 * runs in O(log N) time with zero vertex-scan overhead.
 */
export function buildFastRoutePath(
  polylineLatLon: [number, number][],
  totalMiles: number
): FastRoutePath {
  const cumGeomMiles: number[] = new Array(polylineLatLon.length);
  if (polylineLatLon.length > 0) {
    cumGeomMiles[0] = 0;
    for (let i = 1; i < polylineLatLon.length; i++) {
      cumGeomMiles[i] =
        cumGeomMiles[i - 1] +
        haversineMiles(
          polylineLatLon[i - 1][0],
          polylineLatLon[i - 1][1],
          polylineLatLon[i][0],
          polylineLatLon[i][1]
        );
    }
  }
  const geomTotalMiles =
    cumGeomMiles.length > 0 ? cumGeomMiles[cumGeomMiles.length - 1] : 0;
  return {
    coords: polylineLatLon,
    cumGeomMiles,
    geomTotalMiles,
    totalMiles: totalMiles > 0 ? totalMiles : geomTotalMiles,
  };
}

/**
 * Binary-search O(log N) lookup for position and road bearing at a given mile.
 */
export function interpolateFastRoutePath(
  path: FastRoutePath,
  currentMile: number
): { lat: number; lon: number; bearingDeg: number } {
  const { coords, cumGeomMiles, geomTotalMiles, totalMiles } = path;
  if (coords.length === 0) return { lat: 0, lon: 0, bearingDeg: 0 };
  if (coords.length === 1 || totalMiles <= 0 || geomTotalMiles <= 0) {
    return { lat: coords[0][0], lon: coords[0][1], bearingDeg: 0 };
  }

  const progress = Math.max(0, Math.min(1, currentMile / totalMiles));
  const targetGeom = progress * geomTotalMiles;

  let lo = 0;
  let hi = cumGeomMiles.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cumGeomMiles[mid] <= targetGeom) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const segIdx = lo;
  const segStart = cumGeomMiles[segIdx];
  const segEnd = cumGeomMiles[segIdx + 1];
  const segLen = segEnd - segStart;
  const t = segLen > 0 ? Math.max(0, Math.min(1, (targetGeom - segStart) / segLen)) : 0;

  const [lat1, lon1] = coords[segIdx];
  const [lat2, lon2] = coords[segIdx + 1];
  const lat = lat1 + (lat2 - lat1) * t;
  const lon = lon1 + (lon2 - lon1) * t;
  const bearingDeg = computeBearingDegrees(lat1, lon1, lat2, lon2);
  return { lat, lon, bearingDeg };
}

/**
 * Smoothly blends continuous camera heading towards the target compass bearing along
 * the shortest angular arc across 0/360°.
 */
export function lerpContinuousBearing(
  currentContinuousDeg: number | null,
  targetBearingDeg: number,
  alpha: number
): number {
  const targetUnwrapped = accumulateContinuousBearing(
    currentContinuousDeg,
    targetBearingDeg
  );
  if (currentContinuousDeg === null || !Number.isFinite(currentContinuousDeg)) {
    return targetUnwrapped;
  }
  const t = Math.max(0, Math.min(1, alpha));
  return currentContinuousDeg + (targetUnwrapped - currentContinuousDeg) * t;
}

export interface RoadDirectionArrow {
  lat: number;
  lon: number;
  bearingDeg: number;
  mile: number;
}

/**
 * Samples forward-pointing road arrow markers along the active blue route ahead of the
 * truck: dense near-field spacing for street-level turns and wider highway spacing further ahead.
 */
export function sampleRouteDirectionArrows(
  path: FastRoutePath,
  startMile: number,
  steps?: DirectionStep[]
): RoadDirectionArrow[] {
  if (path.coords.length < 2 || path.totalMiles <= 0) return [];

  const candidateMiles: number[] = [];
  const nearEnd = Math.min(path.totalMiles - 0.02, startMile + 1.15);
  for (let m = Math.max(0.03, startMile + 0.04); m <= nearEnd; m += 0.055) {
    candidateMiles.push(m);
  }

  const midStart = Math.max(nearEnd + 0.45, startMile + 1.8);
  const midEnd = Math.min(path.totalMiles - 0.08, startMile + 8.5);
  for (let m = midStart; m <= midEnd; m += 1.0) {
    candidateMiles.push(m);
  }

  const farStart = Math.max(midEnd + 2.0, startMile + 12.0);
  const farEnd = Math.min(path.totalMiles - 0.25, startMile + 40.0);
  for (let m = farStart; m <= farEnd; m += 5.5) {
    candidateMiles.push(m);
  }

  // Add dense branch-identification arrows right onto the outgoing lane at every upcoming fork/turn
  if (steps && steps.length > 0) {
    for (const step of steps) {
      if (
        step.startMile >= startMile - 0.02 &&
        step.startMile <= startMile + 4.5 &&
        isMeaningfulTurnManeuver(step)
      ) {
        for (const offset of [0.02, 0.055, 0.1]) {
          const m = step.startMile + offset;
          if (m > startMile + 0.015 && m < path.totalMiles - 0.01) {
            candidateMiles.push(m);
          }
        }
      }
    }
  }

  candidateMiles.sort((a, b) => a - b);
  const arrows: RoadDirectionArrow[] = [];
  let lastAddedMile = -999;

  for (const m of candidateMiles) {
    if (m - lastAddedMile < 0.028) continue;
    lastAddedMile = m;
    const pos = interpolateFastRoutePath(path, m);
    arrows.push({
      lat: Number(pos.lat.toFixed(6)),
      lon: Number(pos.lon.toFixed(6)),
      bearingDeg: Math.round(pos.bearingDeg),
      mile: Number(m.toFixed(3)),
    });
  }

  return arrows;
}

/**
 * Returns true only when an OSRM step represents an actual road turn, ramp, fork,
 * merge, roundabout, U-turn, or arrival — filtering out straight highway name changes
 * so drivers never get phantom turn arrows where there is no turn.
 */
export function isMeaningfulTurnManeuver(step: {
  maneuverType: string;
  maneuverModifier?: string;
}): boolean {
  const t = (step.maneuverType || '').toLowerCase();
  const mod = (step.maneuverModifier || '').toLowerCase();
  if (t === 'depart' || t === 'new name' || t === 'continue' || t === 'notification') {
    return false;
  }
  if (t === 'turn' && mod === 'straight') {
    return false;
  }
  return true;
}

export interface UpcomingNavigationStepInfo {
  step: DirectionStep;
  thenStep: DirectionStep | null;
  index: number;
  total: number;
  distToNext: number;
  distShort: string;
}

/**
 * Selects the next REAL maneuver strictly ahead of currentMile (never the turn already
 * passed at step.startMile and never straight road-name changes).
 */
export function getUpcomingNavigationStep(
  steps: DirectionStep[],
  currentMile: number
): UpcomingNavigationStepInfo | null {
  if (!steps || steps.length === 0) return null;

  let upcomingIdx = steps.findIndex(
    (s) => s.startMile > currentMile + 0.015 && isMeaningfulTurnManeuver(s)
  );
  if (upcomingIdx < 0) {
    upcomingIdx = steps.findIndex((s) => s.startMile > currentMile + 0.015);
  }
  if (upcomingIdx < 0) {
    upcomingIdx = steps.length - 1;
  }

  const step = steps[upcomingIdx];
  let thenIdx = steps.findIndex(
    (s, idx) => idx > upcomingIdx && isMeaningfulTurnManeuver(s)
  );
  if (thenIdx < 0 && upcomingIdx + 1 < steps.length) {
    thenIdx = upcomingIdx + 1;
  }
  const thenStep = thenIdx >= 0 ? steps[thenIdx] : null;
  const distToNext = Math.max(0, step.startMile - currentMile);
  const distFmt = formatManeuverDistance(distToNext);

  return {
    step,
    thenStep,
    index: upcomingIdx,
    total: steps.length,
    distToNext: Number(distToNext.toFixed(2)),
    distShort: distFmt.short,
  };
}

/**
 * Returns up to maxCount real turn callouts strictly ahead of currentMile for map pins.
 */
export function filterUpcomingMapTurnCallouts(
  steps: DirectionStep[],
  currentMile: number,
  maxCount = 3
): DirectionStep[] {
  if (!steps || steps.length === 0) return [];
  return steps
    .filter(
      (s) => s.startMile > currentMile + 0.02 && isMeaningfulTurnManeuver(s)
    )
    .slice(0, maxCount);
}

export interface RejoinCandidatePoint {
  mile: number;
  lat: number;
  lon: number;
}

/**
 * Picks up to 3 forward rejoin targets along the planned route ahead of where the truck
 * drifted off-route so OSRM can find the shortest side-road connector back onto track.
 */
export function selectRejoinTargetPoints(
  geometryLatLon: [number, number][],
  totalMiles: number,
  snappedMile: number
): RejoinCandidatePoint[] {
  if (geometryLatLon.length === 0 || totalMiles <= 0) return [];
  const offsets = [0.65, 2.2, 5.5];
  const seen = new Set<number>();
  const targets: RejoinCandidatePoint[] = [];

  for (const off of offsets) {
    const targetMile = Number(
      Math.min(totalMiles, Math.max(0.1, snappedMile + off)).toFixed(2)
    );
    if (seen.has(targetMile)) continue;
    seen.add(targetMile);
    const pos = interpolateRoutePositionAtMile(
      geometryLatLon,
      totalMiles,
      targetMile
    );
    targets.push({
      mile: targetMile,
      lat: Number(pos.lat.toFixed(6)),
      lon: Number(pos.lon.toFixed(6)),
    });
  }

  return targets;
}

export type OffRouteRecoveryMode = 'short_connector' | 'uturn';

/**
 * Classifies an OSRM off-route recovery path as either a short connecting road back
 * onto the planned track or a required U-turn when no short forward connector exists.
 */
export function classifyRecoveryManeuver(
  recoverySteps: DirectionStep[],
  rejoinMile: number
): {
  mode: OffRouteRecoveryMode;
  headline: string;
  detail: string;
  rejoinMile: number;
} {
  const earlySteps = recoverySteps.slice(0, 3);
  const needsUturn = earlySteps.some(
    (s) =>
      (s.maneuverModifier || '').toLowerCase() === 'uturn' ||
      s.instruction.toLowerCase().includes('u-turn')
  );

  if (needsUturn) {
    return {
      mode: 'uturn',
      headline: 'Wrong Route — U-Turn Required',
      detail:
        'Aap ghalat raste par chal rahe hain! Aage koi short rasta nahi — safe jagah se U-turn le kar apne sahi track par wapas aayen.',
      rejoinMile,
    };
  }

  const firstReal =
    recoverySteps.find((s) => isMeaningfulTurnManeuver(s)) || recoverySteps[0];
  const stepHint = firstReal ? ` (${firstReal.instruction})` : '';

  return {
    mode: 'short_connector',
    headline: 'Wrong Route — Take Short Road Back to Track',
    detail: `Aap ghalat raste par chal rahe hain! Samne short raste se wapas apne sahi track par mur jayen${stepHint}.`,
    rejoinMile,
  };
}

export interface OffRouteRecoveryPlan {
  mode: OffRouteRecoveryMode;
  headline: string;
  detail: string;
  recoveryGeometry: [number, number][];
  recoveryMiles: number;
  recoveryMinutes: number;
  recoverySteps: DirectionStep[];
  rejoinMile: number;
  rejoinLat: number;
  rejoinLon: number;
}

function perpendicularPointDistDeg(
  pt: [number, number],
  a: [number, number],
  b: [number, number]
): number {
  const dx = b[1] - a[1];
  const dy = b[0] - a[0];
  if (dx === 0 && dy === 0) {
    return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  }
  const t = ((pt[1] - a[1]) * dx + (pt[0] - a[0]) * dy) / (dx * dx + dy * dy);
  const clamped = Math.max(0, Math.min(1, t));
  const projLat = a[0] + clamped * dy;
  const projLon = a[1] + clamped * dx;
  return Math.hypot(pt[0] - projLat, pt[1] - projLon);
}

/**
 * Curvature-preserving Douglas-Peucker route simplification so curves, exit ramps,
 * and interchanges never cut corners off real roads while capping extreme lengths.
 */
export function simplifyRoutePolyline(
  coords: [number, number][],
  toleranceDeg = 0.00004,
  maxPoints = 4500
): [number, number][] {
  if (coords.length <= 2) return coords;
  if (coords.length <= maxPoints && toleranceDeg <= 0) return coords;

  const dpSimplify = (eps: number): [number, number][] => {
    const keep = new Uint8Array(coords.length);
    keep[0] = 1;
    keep[coords.length - 1] = 1;
    const stack: [number, number][] = [[0, coords.length - 1]];

    while (stack.length > 0) {
      const [start, end] = stack.pop()!;
      if (end - start <= 1) continue;
      let maxDist = -1;
      let maxIdx = -1;
      const a = coords[start];
      const b = coords[end];
      for (let i = start + 1; i < end; i++) {
        const d = perpendicularPointDistDeg(coords[i], a, b);
        if (d > maxDist) {
          maxDist = d;
          maxIdx = i;
        }
      }
      if (maxDist > eps && maxIdx > start && maxIdx < end) {
        keep[maxIdx] = 1;
        stack.push([start, maxIdx], [maxIdx, end]);
      }
    }

    const out: [number, number][] = [];
    for (let i = 0; i < coords.length; i++) {
      if (keep[i]) out.push(coords[i]);
    }
    return out;
  };

  let eps = toleranceDeg;
  let simplified = dpSimplify(eps);
  while (simplified.length > maxPoints && eps < 0.002) {
    eps *= 1.45;
    simplified = dpSimplify(eps);
  }
  return simplified;
}

/**
 * Slices exact [lat, lon][] geometry between startMile and endMile so traffic-jam
 * red/yellow overlays match the road curvature strictly within the congested span.
 */
export function slicePolylineBetweenMiles(
  polylineLatLon: [number, number][],
  totalMiles: number,
  startMile: number,
  endMile: number
): [number, number][] {
  if (polylineLatLon.length < 2 || totalMiles <= 0) return [];
  const s = Math.max(0, Math.min(totalMiles, startMile));
  const e = Math.max(0, Math.min(totalMiles, endMile));
  if (e - s <= 0.01) return [];

  const { remaining } = splitPolylineAtMile(polylineLatLon, totalMiles, s);
  if (remaining.length < 2) return [];
  const remainingTotal = Math.max(0.01, totalMiles - s);
  const { traveled } = splitPolylineAtMile(
    remaining,
    remainingTotal,
    Math.min(remainingTotal, e - s)
  );
  return traveled.length >= 2 ? traveled : [];
}

/**
 * O(log N) + bounded-window slice along a pre-indexed FastRoutePath so frame-by-frame
 * active track trimming in 60fps rAF allocates only the visible corridor ahead.
 */
export function sliceFastRoutePathBetweenMiles(
  path: FastRoutePath,
  startMile: number,
  endMile: number
): [number, number][] {
  const { coords, cumGeomMiles, geomTotalMiles, totalMiles } = path;
  const n = coords.length;
  if (n < 2 || totalMiles <= 0 || geomTotalMiles <= 0) return [];

  const s = Math.max(0, Math.min(totalMiles, startMile));
  const e = Math.max(0, Math.min(totalMiles, endMile));
  if (e - s <= 0.002) return [];

  const targetStartGeom = (s / totalMiles) * geomTotalMiles;
  const targetEndGeom = (e / totalMiles) * geomTotalMiles;

  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cumGeomMiles[mid] <= targetStartGeom) lo = mid;
    else hi = mid - 1;
  }

  let endLo = lo;
  let endHi = n - 2;
  while (endLo < endHi) {
    const mid = (endLo + endHi + 1) >> 1;
    if (cumGeomMiles[mid] <= targetEndGeom) endLo = mid;
    else endHi = mid - 1;
  }

  const startLen = cumGeomMiles[lo + 1] - cumGeomMiles[lo];
  const stT =
    startLen > 0
      ? Math.max(0, Math.min(1, (targetStartGeom - cumGeomMiles[lo]) / startLen))
      : 0;
  const startPt: [number, number] = [
    coords[lo][0] + (coords[lo + 1][0] - coords[lo][0]) * stT,
    coords[lo][1] + (coords[lo + 1][1] - coords[lo][1]) * stT,
  ];

  const endLen = cumGeomMiles[endLo + 1] - cumGeomMiles[endLo];
  const enT =
    endLen > 0
      ? Math.max(0, Math.min(1, (targetEndGeom - cumGeomMiles[endLo]) / endLen))
      : 0;
  const endPt: [number, number] = [
    coords[endLo][0] + (coords[endLo + 1][0] - coords[endLo][0]) * enT,
    coords[endLo][1] + (coords[endLo + 1][1] - coords[endLo][1]) * enT,
  ];

  const count = Math.max(0, endLo - lo);
  const out: [number, number][] = new Array(count + 2);
  out[0] = startPt;
  for (let i = 0; i < count; i++) {
    out[i + 1] = coords[lo + 1 + i];
  }
  out[count + 1] = endPt;
  return out;
}

export interface DynamicSpeedResult {
  targetMph: number;
  speedLimitMph: number;
  isTrafficSlowdown: boolean;
  isWeatherSlowdown: boolean;
}

/**
 * Computes realistic live truck speed matching road class, upcoming sharp turns,
 * active traffic jams, weather hazards, and start/arrival ramps.
 */
export function computeDynamicTruckSpeedMph(params: {
  currentMile: number;
  totalMiles: number;
  steps: DirectionStep[];
  slowZones?: RoadHazardItem[];
  weatherRiskLevel?: RiskLevel;
  upcomingTurnDistMiles?: number | null;
  upcomingTurnModifier?: string;
  isRecovery?: boolean;
}): DynamicSpeedResult {
  const {
    currentMile,
    totalMiles,
    steps,
    slowZones = [],
    weatherRiskLevel = 'Low',
    upcomingTurnDistMiles = null,
    upcomingTurnModifier = '',
    isRecovery = false,
  } = params;

  const activeStep = steps.find(
    (s, idx) =>
      currentMile >= s.startMile &&
      (currentMile < s.endMile || idx === steps.length - 1)
  );

  let speedLimitMph = isRecovery ? 30 : 65;
  if (activeStep && activeStep.durationMinutes > 0 && activeStep.distanceMiles > 0.04) {
    const osrmMph = activeStep.distanceMiles / (activeStep.durationMinutes / 60);
    const roundedLimit = Math.round(osrmMph / 5) * 5;
    speedLimitMph = Math.max(20, Math.min(75, roundedLimit));
  }

  let targetMph = speedLimitMph;
  let isTrafficSlowdown = false;
  let isWeatherSlowdown = false;

  // Traffic jam slowdown on exact span
  const activeJam = slowZones.find((z) => {
    const s = z.startMile ?? z.mileMarker ?? -1;
    const e = z.endMile ?? (s >= 0 ? s + 0.8 : -1);
    return s >= 0 && currentMile >= s - 0.05 && currentMile <= e;
  });
  if (activeJam) {
    isTrafficSlowdown = true;
    const jamMph =
      activeJam.speedMph ?? (activeJam.severity === 'High' ? 12 : 26);
    targetMph = Math.min(targetMph, Math.max(8, jamMph));
  }

  // Slow down for upcoming sharp turn / U-turn / ramp within 0.25 mi
  if (upcomingTurnDistMiles !== null && upcomingTurnDistMiles <= 0.25) {
    const mod = upcomingTurnModifier.toLowerCase();
    const cornerCap =
      mod === 'uturn'
        ? 14
        : mod.includes('sharp') || mod === 'left' || mod === 'right'
        ? 22
        : 36;
    const blend = Math.max(0, Math.min(1, upcomingTurnDistMiles / 0.25));
    const curveLimit = Math.round(cornerCap + (targetMph - cornerCap) * blend);
    targetMph = Math.min(targetMph, curveLimit);
  }

  // Weather safety speed reduction
  if (weatherRiskLevel === 'No Travel' || weatherRiskLevel === 'Severe') {
    isWeatherSlowdown = true;
    targetMph = Math.min(targetMph, 30);
  } else if (weatherRiskLevel === 'High') {
    isWeatherSlowdown = true;
    targetMph = Math.min(targetMph, 45);
  } else if (weatherRiskLevel === 'Moderate') {
    isWeatherSlowdown = true;
    targetMph = Math.min(targetMph, 56);
  }

  // Smooth acceleration at departure and deceleration at destination
  if (currentMile < 0.08) {
    const accelMph = Math.round(18 + (currentMile / 0.08) * 35);
    targetMph = Math.min(targetMph, accelMph);
  }
  const remMiles = Math.max(0, totalMiles - currentMile);
  if (remMiles < 0.15) {
    const decelMph = Math.max(8, Math.round(12 + (remMiles / 0.15) * 40));
    targetMph = Math.min(targetMph, decelMph);
  }

  return {
    targetMph: Math.max(5, Math.round(targetMph)),
    speedLimitMph,
    isTrafficSlowdown,
    isWeatherSlowdown,
  };
}

export interface LiveInterpolatedWeather {
  windMph: number;
  windGustsMph: number;
  rainInHr: number;
  snowInHr: number;
  tempF: number;
  visibilityMiles: number;
  conditionLabel: string;
  risk: ReturnType<typeof evaluateWeatherRisk>;
}

/**
 * Smoothly interpolates Wind, Rain, Snow, Temp, Visibility & load-adjusted Risk
 * at the truck's exact current mile along route checkpoints.
 */
export function interpolateWeatherAtMile(
  checkpoints: Checkpoint[],
  currentMile: number,
  loadWeightLbs: number
): LiveInterpolatedWeather | null {
  if (!checkpoints || checkpoints.length === 0) return null;
  if (checkpoints.length === 1 || currentMile <= checkpoints[0].mileMarker) {
    const cp = checkpoints[0];
    return {
      windMph: cp.weather.windMph,
      windGustsMph: cp.weather.windGustsMph ?? cp.weather.windMph,
      rainInHr: cp.weather.rainInHr,
      snowInHr: cp.weather.snowInHr,
      tempF: cp.weather.tempF,
      visibilityMiles: cp.weather.visibilityMiles ?? 10,
      conditionLabel: cp.weather.conditionLabel || 'Live',
      risk: evaluateWeatherRisk(
        cp.weather.windMph,
        cp.weather.rainInHr,
        cp.weather.snowInHr,
        loadWeightLbs
      ),
    };
  }

  let idx = 0;
  while (
    idx < checkpoints.length - 2 &&
    checkpoints[idx + 1].mileMarker < currentMile
  ) {
    idx++;
  }
  const a = checkpoints[idx];
  const b = checkpoints[Math.min(checkpoints.length - 1, idx + 1)];
  const span = b.mileMarker - a.mileMarker;
  const t = span > 0 ? Math.max(0, Math.min(1, (currentMile - a.mileMarker) / span)) : 0;

  const lerp = (x: number, y: number) => x + (y - x) * t;
  const windMph = Number(lerp(a.weather.windMph, b.weather.windMph).toFixed(1));
  const windGustsMph = Number(
    lerp(
      a.weather.windGustsMph ?? a.weather.windMph,
      b.weather.windGustsMph ?? b.weather.windMph
    ).toFixed(1)
  );
  const rainInHr = Number(lerp(a.weather.rainInHr, b.weather.rainInHr).toFixed(2));
  const snowInHr = Number(lerp(a.weather.snowInHr, b.weather.snowInHr).toFixed(2));
  const tempF = Math.round(lerp(a.weather.tempF, b.weather.tempF));
  const visibilityMiles = Number(
    lerp(a.weather.visibilityMiles ?? 10, b.weather.visibilityMiles ?? 10).toFixed(1)
  );
  const nearest = t < 0.5 ? a : b;

  return {
    windMph,
    windGustsMph,
    rainInHr,
    snowInHr,
    tempF,
    visibilityMiles,
    conditionLabel: nearest.weather.conditionLabel || 'Live',
    risk: evaluateWeatherRisk(windMph, rainInHr, snowInHr, loadWeightLbs),
  };
}

/**
 * Projects region road hazards (closures, construction, landslides, NWS alerts) onto
 * a specific route polyline and assigns exact route mile markers when within threshold.
 */
export function attachHazardsToRoute(
  polylineLatLon: [number, number][],
  totalMiles: number,
  hazards: RoadHazardItem[],
  routeId: string,
  maxDistMiles = 0.65
): RoadHazardItem[] {
  if (polylineLatLon.length < 2 || hazards.length === 0) return [];
  const matched: RoadHazardItem[] = [];
  for (const hz of hazards) {
    const proj = projectGpsOntoRoute(
      polylineLatLon,
      [],
      totalMiles,
      hz.lat,
      hz.lon,
      maxDistMiles
    );
    if (proj.offRouteMiles <= maxDistMiles) {
      matched.push({
        ...hz,
        routeId,
        mileMarker: proj.mileAlongRoute,
        startMile: Number(Math.max(0, proj.mileAlongRoute - 0.25).toFixed(2)),
        endMile: Number(Math.min(totalMiles, proj.mileAlongRoute + 0.55).toFixed(2)),
      });
    }
  }
  return matched;
}

/**
 * Detects an upcoming blocking road closure, construction zone, or landslide ahead
 * on the active corridor so driver gets advance warning + detour option.
 */
export function findUpcomingRoadHazardAtMile(
  roadHazards: RoadHazardItem[],
  currentMile: number,
  lookbehindMiles = 0.3,
  lookaheadMiles = 15
): { hazard: RoadHazardItem; milesAhead: number } | null {
  const blocking = roadHazards.filter((h) => {
    if (
      h.category !== 'closure' &&
      h.category !== 'landslide' &&
      h.category !== 'construction'
    ) {
      return false;
    }
    const m = h.mileMarker ?? -1;
    return m >= currentMile - lookbehindMiles && m <= currentMile + lookaheadMiles;
  });
  if (blocking.length === 0) return null;

  const weight = (h: RoadHazardItem) =>
    h.category === 'closure' || h.category === 'landslide' ? 3 : 2;
  const best = blocking.sort((a, b) => {
    const wb = weight(b) - weight(a);
    if (wb !== 0) return wb;
    return (a.mileMarker ?? 0) - (b.mileMarker ?? 0);
  })[0];

  return {
    hazard: best,
    milesAhead: Number(Math.max(0, (best.mileMarker ?? currentMile) - currentMile).toFixed(1)),
  };
}

/**
 * Formats clear Google-Maps-style forward & turn advance guidance so the driver always
 * knows how many km/meters straight ahead and when a Left, Right, or U-Turn arrives.
 */
export function formatUpcomingGuidanceCopy(
  stepInfo: UpcomingNavigationStepInfo | null,
  fallbackRouteName: string
): {
  primaryDistanceLabel: string;
  primaryInstruction: string;
  isLongForward: boolean;
} {
  if (!stepInfo) {
    return {
      primaryDistanceLabel: 'Follow route',
      primaryInstruction: `Continue forward on ${fallbackRouteName}`,
      isLongForward: true,
    };
  }
  if (stepInfo.distToNext > 2.5) {
    const km = milesToKm(stepInfo.distToNext);
    return {
      primaryDistanceLabel: `Forward ${km.toFixed(1)} km (${stepInfo.distToNext.toFixed(1)} mi)`,
      primaryInstruction: `Go straight · Next: ${stepInfo.step.instruction}`,
      isLongForward: true,
    };
  }
  return {
    primaryDistanceLabel: stepInfo.distShort,
    primaryInstruction: stepInfo.step.instruction,
    isLongForward: false,
  };
}




