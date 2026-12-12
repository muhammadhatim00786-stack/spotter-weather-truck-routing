export type RiskLevel = 'Low' | 'Moderate' | 'High' | 'Severe' | 'No Travel';

export type CheckpointIntervalMiles = 10 | 25 | 50;

export type HeatmapLayerMode = 'risk' | 'wind' | 'rain' | 'snow';

export interface WeatherSample {
  windMph: number;
  windGustsMph?: number;
  rainInHr: number;
  snowInHr: number;
  tempF: number;
  weatherCode: number;
  visibilityMiles?: number;
  conditionLabel?: string;
}

export interface RiskEvaluation {
  level: RiskLevel;
  numericScore: number;
  dominantFactor: 'Wind' | 'Rain' | 'Snow' | 'Clear';
  windLevel: RiskLevel;
  rainLevel: RiskLevel;
  snowLevel: RiskLevel;
  weightEscalated: boolean;
  reason: string;
}

export interface Checkpoint {
  id: string;
  index: number;
  mileMarker: number;
  segmentMiles: number;
  lat: number;
  lon: number;
  etaIso: string;
  weatherAvailable: boolean;
  weather: WeatherSample;
  risk: RiskEvaluation;
}

export interface RouteSummary {
  totalMiles: number;
  durationMinutes: number;
  noTravelMiles: number;
  severeMiles: number;
  highMiles: number;
  moderateMiles: number;
  lowMiles: number;
  averageRisk: number;
  maxRiskLevel: RiskLevel;
  checkpointCount: number;
  weightEscalatedCount: number;
  missingWeatherCount: number;
  blockedHazardCount?: number;
}

export interface DirectionStep {
  index: number;
  instruction: string;
  roadName: string;
  maneuverType: string;
  maneuverModifier?: string;
  distanceMiles: number;
  durationMinutes: number;
  startMile: number;
  endMile: number;
  lat: number;
  lon: number;
}

export interface RoadHazardItem {
  id: string;
  category:
    | 'closure'
    | 'construction'
    | 'rough_road'
    | 'low_clearance'
    | 'slow_traffic'
    | 'weather_warning'
    | 'landslide';
  severity: RiskLevel;
  title: string;
  detail: string;
  lat: number;
  lon: number;
  mileMarker?: number;
  startMile?: number;
  endMile?: number;
  speedMph?: number;
  routeId?: string;
  source: 'OSRM' | 'OpenStreetMap' | 'NWS';
}

export interface NwsAlertItem {
  id: string;
  event: string;
  severity: string;
  headline: string;
  areaDesc: string;
}

export interface AnalyzedRoute {
  id: string;
  name: string;
  corridorLabel: string;
  color: string;
  geometry: [number, number][]; // [lat, lon][] for Leaflet
  checkpoints: Checkpoint[];
  steps: DirectionStep[];
  slowZones?: RoadHazardItem[];
  roadAlerts?: RoadHazardItem[];
  summary: RouteSummary;
  isRecommended: boolean;
  recommendationReason: string;
  rank: number;
}

export interface HeatmapPoint {
  lat: number;
  lon: number;
  hourly: {
    time: string;
    windMph: number;
    rainInHr: number;
    snowInHr: number;
    riskScore: number;
    riskLevel: RiskLevel;
  }[];
}

export interface AnalysisResponse {
  origin: { label: string; lat: number; lon: number };
  stops: { label: string; lat: number; lon: number }[];
  destination: { label: string; lat: number; lon: number };
  departureTime: string;
  loadWeightLbs: number;
  checkpointIntervalMiles: CheckpointIntervalMiles;
  routes: AnalyzedRoute[];
  recommendedRouteId: string;
  roadHazards?: RoadHazardItem[];
  nwsAlerts?: NwsAlertItem[];
  heatmapTimes: string[]; // 48 hourly ISO timestamps
  heatmapGrid: HeatmapPoint[];
  bounds: [[number, number], [number, number]];
  generatedAt: string;
}

export const RISK_SCORE: Record<RiskLevel, number> = {
  Low: 1,
  Moderate: 2,
  High: 3,
  Severe: 4,
  'No Travel': 5,
};

export const RISK_COLORS: Record<
  RiskLevel,
  { hex: string; bg: string; text: string; border: string }
> = {
  Low: {
    hex: '#16A34A',
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    border: 'border-emerald-200',
  },
  Moderate: {
    hex: '#EAB308',
    bg: 'bg-amber-50',
    text: 'text-amber-800',
    border: 'border-amber-200',
  },
  High: {
    hex: '#F97316',
    bg: 'bg-orange-50',
    text: 'text-orange-800',
    border: 'border-orange-200',
  },
  Severe: {
    hex: '#EF4444',
    bg: 'bg-red-50',
    text: 'text-red-800',
    border: 'border-red-200',
  },
  'No Travel': {
    hex: '#7F1D1D',
    bg: 'bg-rose-950',
    text: 'text-rose-50',
    border: 'border-rose-900',
  },
};

export const ROUTE_PALETTE = ['#1D4ED8', '#7C3AED', '#0F766E'] as const;

export function decodeWmoWeatherCode(code: number | null | undefined): string {
  if (code === null || code === undefined || !Number.isFinite(code)) {
    return 'Clear';
  }
  if (code === 0) return 'Clear Sky';
  if (code >= 1 && code <= 3) return 'Partly Cloudy';
  if (code === 45 || code === 48) return 'Dense Fog';
  if (code >= 51 && code <= 55) return 'Drizzle';
  if (code === 56 || code === 57) return 'Freezing Drizzle';
  if (code >= 61 && code <= 65) return 'Rain';
  if (code === 66 || code === 67) return 'Freezing Rain';
  if (code >= 71 && code <= 77) return 'Snowfall';
  if (code >= 80 && code <= 82) return 'Rain Showers';
  if (code === 85 || code === 86) return 'Heavy Snow';
  if (code >= 95) return 'Thunderstorm';
  return 'Mixed Weather';
}

export function getRoadTravelStatusLabel(level: RiskLevel): string {
  switch (level) {
    case 'No Travel':
      return 'ROAD CLOSED / DO NOT TRAVEL';
    case 'Severe':
      return 'SEVERE HAZARD · AVOID';
    case 'High':
      return 'HIGH RISK · REDUCE SPEED';
    case 'Moderate':
      return 'WEATHER CAUTION';
    default:
      return 'ROAD OPEN · NOMINAL';
  }
}

export function classifyWind(windMph: number): RiskLevel {
  if (windMph >= 55) return 'No Travel';
  if (windMph >= 45) return 'Severe';
  if (windMph >= 35) return 'High';
  if (windMph >= 25) return 'Moderate';
  return 'Low';
}

export function classifyRain(rainInHr: number): RiskLevel {
  if (rainInHr >= 1.0) return 'No Travel';
  if (rainInHr >= 0.5) return 'Severe';
  if (rainInHr >= 0.25) return 'High';
  if (rainInHr >= 0.1) return 'Moderate';
  return 'Low';
}

export function classifySnow(snowInHr: number): RiskLevel {
  if (snowInHr >= 3.0) return 'No Travel';
  if (snowInHr >= 2.0) return 'Severe';
  if (snowInHr >= 1.0) return 'High';
  if (snowInHr >= 0.5) return 'Moderate';
  return 'Low';
}

function maxRisk(a: RiskLevel, b: RiskLevel): RiskLevel {
  return RISK_SCORE[a] >= RISK_SCORE[b] ? a : b;
}

export function evaluateWeatherRisk(
  windMph: number,
  rainInHr: number,
  snowInHr: number,
  loadWeightLbs: number
): RiskEvaluation {
  const safeWind = Math.max(0, Number.isFinite(windMph) ? windMph : 0);
  const safeRain = Math.max(0, Number.isFinite(rainInHr) ? rainInHr : 0);
  const safeSnow = Math.max(0, Number.isFinite(snowInHr) ? snowInHr : 0);
  const safeWeight = Math.max(0, Number.isFinite(loadWeightLbs) ? loadWeightLbs : 0);

  const baseWindLevel = classifyWind(safeWind);
  const rainLevel = classifyRain(safeRain);
  const snowLevel = classifySnow(safeSnow);

  let effectiveWindLevel: RiskLevel = baseWindLevel;
  let windWeightNote = '';

  // Load weight wind rules (Section 6)
  if (safeWind >= 55) {
    effectiveWindLevel = 'No Travel';
  } else if (safeWind >= 45 && safeWeight > 30000) {
    effectiveWindLevel = 'No Travel';
    windWeightNote = `Wind ${safeWind.toFixed(0)} mph with load > 30,000 lbs escalates risk to No Travel`;
  } else if (safeWind >= 35 && safeWeight > 40000) {
    effectiveWindLevel = 'Severe';
    windWeightNote = `Wind ${safeWind.toFixed(0)} mph with load > 40,000 lbs escalates risk to Severe`;
  }

  const baseOverall = maxRisk(baseWindLevel, maxRisk(rainLevel, snowLevel));
  const finalLevel = maxRisk(effectiveWindLevel, maxRisk(rainLevel, snowLevel));

  const weightEscalated =
    RISK_SCORE[finalLevel] > RISK_SCORE[baseOverall] && windWeightNote.length > 0;

  let dominantFactor: RiskEvaluation['dominantFactor'] = 'Clear';
  const finalScore = RISK_SCORE[finalLevel];

  if (finalScore > 1) {
    if (RISK_SCORE[effectiveWindLevel] === finalScore) {
      dominantFactor = 'Wind';
    } else if (RISK_SCORE[snowLevel] === finalScore) {
      dominantFactor = 'Snow';
    } else if (RISK_SCORE[rainLevel] === finalScore) {
      dominantFactor = 'Rain';
    }
  }

  let reason = 'Nominal conditions along segment';
  if (weightEscalated) {
    reason = windWeightNote;
  } else if (finalScore > 1) {
    if (dominantFactor === 'Wind') {
      reason = `Sustained wind ${safeWind.toFixed(1)} mph`;
    } else if (dominantFactor === 'Snow') {
      reason = `Snowfall rate ${safeSnow.toFixed(2)} in/hr`;
    } else if (dominantFactor === 'Rain') {
      reason = `Rainfall rate ${safeRain.toFixed(2)} in/hr`;
    }
  }

  return {
    level: finalLevel,
    numericScore: finalScore,
    dominantFactor,
    windLevel: effectiveWindLevel,
    rainLevel,
    snowLevel,
    weightEscalated,
    reason,
  };
}

export function summarizeRouteCheckpoints(
  checkpoints: Checkpoint[],
  totalMiles: number,
  durationMinutes: number
): RouteSummary {
  let noTravelMiles = 0;
  let severeMiles = 0;
  let highMiles = 0;
  let moderateMiles = 0;
  let lowMiles = 0;
  let weightedRiskSum = 0;
  let totalSegmentMiles = 0;
  let maxRiskScore = 1;
  let maxRiskLevel: RiskLevel = 'Low';
  let weightEscalatedCount = 0;
  let missingWeatherCount = 0;

  for (const cp of checkpoints) {
    const seg = cp.segmentMiles;
    totalSegmentMiles += seg;
    weightedRiskSum += cp.risk.numericScore * seg;

    if (cp.risk.weightEscalated) {
      weightEscalatedCount += 1;
    }
    if (cp.weatherAvailable === false) {
      missingWeatherCount += 1;
    }

    if (cp.risk.numericScore > maxRiskScore) {
      maxRiskScore = cp.risk.numericScore;
      maxRiskLevel = cp.risk.level;
    }

    switch (cp.risk.level) {
      case 'No Travel':
        noTravelMiles += seg;
        break;
      case 'Severe':
        severeMiles += seg;
        break;
      case 'High':
        highMiles += seg;
        break;
      case 'Moderate':
        moderateMiles += seg;
        break;
      default:
        lowMiles += seg;
        break;
    }
  }

  const averageRisk =
    totalSegmentMiles > 0
      ? Number((weightedRiskSum / totalSegmentMiles).toFixed(2))
      : 1;

  return {
    totalMiles: Number(totalMiles.toFixed(1)),
    durationMinutes: Math.round(durationMinutes),
    noTravelMiles: Number(noTravelMiles.toFixed(1)),
    severeMiles: Number(severeMiles.toFixed(1)),
    highMiles: Number(highMiles.toFixed(1)),
    moderateMiles: Number(moderateMiles.toFixed(1)),
    lowMiles: Number(lowMiles.toFixed(1)),
    averageRisk,
    maxRiskLevel,
    checkpointCount: checkpoints.length,
    weightEscalatedCount,
    missingWeatherCount,
  };
}

/**
 * Priority comparison order (PDF Section 7):
 * 1. Fewest No Travel miles (safety gate so No Travel never beats Severe-only)
 * 2. Fewest Severe risk miles
 * 3. Fewest High risk miles
 * 4. Lowest average risk score
 * 5. Shortest travel duration
 */
export function compareRoutesForSafety(
  a: Pick<AnalyzedRoute, 'summary'>,
  b: Pick<AnalyzedRoute, 'summary'>
): number {
  const blockedA = a.summary.blockedHazardCount ?? 0;
  const blockedB = b.summary.blockedHazardCount ?? 0;
  if (blockedA !== blockedB) {
    return blockedA - blockedB;
  }
  const eps = 0.005;
  if (Math.abs(a.summary.noTravelMiles - b.summary.noTravelMiles) > eps) {
    return a.summary.noTravelMiles - b.summary.noTravelMiles;
  }
  if (Math.abs(a.summary.severeMiles - b.summary.severeMiles) > eps) {
    return a.summary.severeMiles - b.summary.severeMiles;
  }
  if (Math.abs(a.summary.highMiles - b.summary.highMiles) > eps) {
    return a.summary.highMiles - b.summary.highMiles;
  }
  if (Math.abs(a.summary.averageRisk - b.summary.averageRisk) > eps) {
    return a.summary.averageRisk - b.summary.averageRisk;
  }
  return a.summary.durationMinutes - b.summary.durationMinutes;
}

export function rankAndRecommendRoutes(routes: AnalyzedRoute[]): AnalyzedRoute[] {
  if (routes.length === 0) return [];

  const sorted = [...routes].sort(compareRoutesForSafety);
  const best = sorted[0];
  const runnerUp = sorted[1];

  return sorted.map((route, idx) => {
    const isRecommended = idx === 0;
    let recommendationReason = '';

    if (isRecommended) {
      if (!runnerUp) {
        recommendationReason = 'Only available corridor for this trip.';
      } else if (best.summary.noTravelMiles < runnerUp.summary.noTravelMiles) {
        recommendationReason = `Avoids ${runnerUp.summary.noTravelMiles.toFixed(1)} mi of No Travel conditions present on ${runnerUp.name}.`;
      } else if (best.summary.severeMiles < runnerUp.summary.severeMiles) {
        recommendationReason = `Lowest Severe exposure (${best.summary.severeMiles.toFixed(1)} mi vs ${runnerUp.summary.severeMiles.toFixed(1)} mi on ${runnerUp.name}).`;
      } else if (best.summary.highMiles < runnerUp.summary.highMiles) {
        recommendationReason = `Lowest High-risk exposure (${best.summary.highMiles.toFixed(1)} mi vs ${runnerUp.summary.highMiles.toFixed(1)} mi on ${runnerUp.name}).`;
      } else if (best.summary.averageRisk < runnerUp.summary.averageRisk) {
        recommendationReason = `Lowest average route risk (${best.summary.averageRisk.toFixed(2)} vs ${runnerUp.summary.averageRisk.toFixed(2)} on ${runnerUp.name}).`;
      } else {
        recommendationReason = `Fastest transit time among equally safe routes (${formatDuration(best.summary.durationMinutes)}).`;
      }
    }

    return {
      ...route,
      rank: idx + 1,
      isRecommended,
      recommendationReason,
    };
  });
}

export function formatDuration(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${m.toString().padStart(2, '0')}m`;
}
