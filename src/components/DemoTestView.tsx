import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { apiUrl } from '../lib/api.ts';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Box,
  CheckCircle2,
  Compass,
  Crosshair,
  Eye,
  Flag,
  Gauge,
  Loader2,
  MapPin,
  Maximize2,
  Moon,
  Navigation,
  Pause,
  Play,
  Radar,
  RefreshCw,
  RotateCcw,
  Route,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Truck,
  Volume2,
  Wind,
  X,
} from 'lucide-react';
import {
  RISK_COLORS,
  evaluateWeatherRisk,
  getRoadTravelStatusLabel,
  rankAndRecommendRoutes,
  summarizeRouteCheckpoints,
  type AnalysisResponse,
  type AnalyzedRoute,
  type Checkpoint,
  type CheckpointIntervalMiles,
  type RiskLevel,
  type RoadHazardItem,
} from '../lib/riskEngine';
import {
  accumulateContinuousBearing,
  advanceDemoMile,
  buildFastRoutePath,
  calculateRemainingNavigationMetrics,
  computeDynamicTruckSpeedMph,
  filterUpcomingMapTurnCallouts,
  findSaferAlternativeRoute,
  findUpcomingHazardAtMile,
  findUpcomingRoadHazardAtMile,
  formatManeuverDistance,
  formatUpcomingGuidanceCopy,
  getDemoCameraZoomForSpeed,
  getUpcomingNavigationStep,
  interpolateFastRoutePath,
  interpolateRoutePositionAtMile,
  interpolateWeatherAtMile,
  isNightTime,
  lerpContinuousBearing,
  milesToKm,
  mphToKmh,
  projectGpsOntoRoute,
  projectPointAhead,
  shouldExpandTurnBanner,
  sliceFastRoutePathBetweenMiles,
  slicePolylineBetweenMiles,
  type FastRoutePath,
  type LocationInputValue,
  type OffRouteRecoveryPlan,
} from '../lib/routeGeometry';
import {
  ManeuverGlyph,
  buildOnMapTurnMarkerHtml,
  buildRoadArrowHtml,
} from './ManeuverGlyph';
import {
  playAllClearChime,
  playHazardBeep,
  primeHazardAudio,
  requestBrowserNotificationPermission,
  sendHazardBrowserNotification,
  startContinuousHazardAlarm,
  stopContinuousHazardAlarm,
  type HazardBeepSeverity,
} from '../lib/hazardAudio';

interface HazardousCorridorCandidate {
  id: string;
  label: string;
  origin: { label: string; lat: number; lon: number };
  destination: { label: string; lat: number; lon: number };
  peakRiskLevel: RiskLevel;
  peakScore: number;
  peakWindMph: number;
  peakRainInHr: number;
  peakSnowInHr: number;
  reason: string;
  recommendedDepartureIso: string;
  peakInHours: number;
}

interface FindHazardousResponse {
  scannedCount: number;
  loadWeightLbs: number;
  bestHazardous: HazardousCorridorCandidate;
  corridors: HazardousCorridorCandidate[];
}

export interface DemoAlertEvent {
  id: string;
  checkpointId: string;
  mileMarker: number;
  level: RiskLevel;
  reason: string;
  beeped: boolean;
  recordedAt: string;
}

interface DemoTestViewProps {
  plannerOrigin: LocationInputValue;
  plannerStops: LocationInputValue[];
  plannerDestination: LocationInputValue;
  plannerLoadWeightLbs: number;
  plannerCheckpointInterval: CheckpointIntervalMiles;
  plannerAnalysis: AnalysisResponse | null;
  plannerSelectedRouteId: string;
}

const DEMO_SPEED_MULTIPLIERS = [1, 2, 5, 10] as const;
const DEMO_CRUISE_MPH = 65;

const WEIGHT_PRESETS = [
  { label: 'Empty 15k', lbs: 15000 },
  { label: 'Medium 35k', lbs: 35000 },
  { label: 'Heavy 45k', lbs: 45000 },
  { label: 'Max 80k', lbs: 80000 },
];

function formatMinutesShort(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return h > 0 ? `${h}h ${m.toString().padStart(2, '0')}m` : `${m}m`;
}

function buildCheckpointPopupHtml(cp: Checkpoint, routeName: string): string {
  const eta = new Date(cp.etaIso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const riskHex = RISK_COLORS[cp.risk.level].hex;

  return `
    <div style="padding:12px 14px;min-width:225px;font-family:'Public Sans',sans-serif;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
        <span style="font-weight:700;font-size:13px;">${routeName} · Mile ${cp.mileMarker.toFixed(1)}</span>
        <span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;font-size:12px;">
          <span style="width:9px;height:9px;border-radius:999px;background:${riskHex};display:inline-block;"></span>
          ${cp.risk.level}
        </span>
      </div>
      <div style="font-size:11px;opacity:0.78;margin-bottom:8px;">ETA: ${eta}</div>
      ${
        cp.weatherAvailable === false
          ? `<div style="font-size:11px;color:#d97706;font-weight:600;padding:6px 0;border-top:1px solid rgba(148,163,184,0.3);">Forecast unavailable for this ETA</div>`
          : `<div style="display:grid;grid-template-columns:1fr 1fr;gap:5px 12px;font-family:'JetBrains Mono',monospace;font-size:11px;border-top:1px solid rgba(148,163,184,0.3);padding-top:8px;">
              <div>Wind: <strong>${cp.weather.windMph.toFixed(1)} mph</strong></div>
              <div>Gusts: <strong>${(cp.weather.windGustsMph ?? cp.weather.windMph).toFixed(1)} mph</strong></div>
              <div>Rain: <strong>${cp.weather.rainInHr.toFixed(2)} in/h</strong></div>
              <div>Snow: <strong>${cp.weather.snowInHr.toFixed(2)} in/h</strong></div>
              <div>Vis: <strong>${(cp.weather.visibilityMiles ?? 10).toFixed(1)} mi</strong></div>
              <div>Temp: <strong>${cp.weather.tempF}°F</strong></div>
            </div>
            <div style="margin-top:5px;font-size:11px;font-weight:600;color:#0284c7;">
              ${cp.weather.conditionLabel || 'Clear'} · ${getRoadTravelStatusLabel(cp.risk.level)}
            </div>`
      }
      <div style="margin-top:6px;font-size:11px;opacity:0.85;border-top:1px solid rgba(148,163,184,0.2);padding-top:6px;">
        ${cp.risk.reason}
      </div>
    </div>
  `;
}

export const DemoTestView: React.FC<DemoTestViewProps> = ({
  plannerOrigin,
  plannerStops,
  plannerDestination,
  plannerLoadWeightLbs,
  plannerCheckpointInterval,
  plannerAnalysis,
  plannerSelectedRouteId,
}) => {
  const [fromLoc, setFromLoc] = useState<LocationInputValue>(() =>
    plannerOrigin.label
      ? plannerOrigin
      : { label: 'Cheyenne, WY', lat: 41.14, lon: -104.8202 }
  );
  const [stopsLoc, setStopsLoc] = useState<LocationInputValue[]>(plannerStops);
  const [toLoc, setToLoc] = useState<LocationInputValue>(() =>
    plannerDestination.label
      ? plannerDestination
      : { label: 'Rawlins, WY', lat: 41.7911, lon: -107.2387 }
  );
  const [loadWeightLbs, setLoadWeightLbs] = useState<number>(plannerLoadWeightLbs);

  const [demoAnalysis, setDemoAnalysis] = useState<AnalysisResponse | null>(
    plannerAnalysis
  );
  const [selectedRouteId, setSelectedRouteId] = useState<string>(
    plannerSelectedRouteId || plannerAnalysis?.recommendedRouteId || ''
  );

  const [scannedCorridors, setScannedCorridors] = useState<
    HazardousCorridorCandidate[]
  >([]);
  const [activeScanNote, setActiveScanNote] = useState<string | null>(null);
  const [isScanningHazards, setIsScanningHazards] = useState<boolean>(false);
  const [isLoadingRoute, setIsLoadingRoute] = useState<boolean>(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  // Auto-drive simulation state (real Open-Meteo weather along real OSRM geometry)
  const [isDriving, setIsDriving] = useState<boolean>(false);
  const [demoMile, setDemoMile] = useState<number>(0);
  const [speedMultiplier, setSpeedMultiplier] = useState<number>(1);
  const [is3DView, setIs3DView] = useState<boolean>(true);
  const [followTruck, setFollowTruck] = useState<boolean>(true);
  const [hazardBeepEnabled, setHazardBeepEnabled] = useState<boolean>(true);
  const [isAlarmRinging, setIsAlarmRinging] = useState<boolean>(false);
  const [allClearNotice, setAllClearNotice] = useState<string | null>(null);
  const [showWeatherPeek, setShowWeatherPeek] = useState<boolean>(false);
  const [expandStraightCard, setExpandStraightCard] = useState<boolean>(false);
  const [driveHeadingDeg, setDriveHeadingDeg] = useState<number>(0);
  const [alertDismissedKey, setAlertDismissedKey] = useState<string | null>(null);
  const [alertEvents, setAlertEvents] = useState<DemoAlertEvent[]>([]);
  const [demoRecovery, setDemoRecovery] = useState<
    (OffRouteRecoveryPlan & {
      recoveryFastPath: FastRoutePath;
      recoveryMile: number;
    }) | null
  >(null);
  const [isLoadingRecovery, setIsLoadingRecovery] = useState<boolean>(false);
  const [liveSpeedMph, setLiveSpeedMph] = useState<number>(0);
  const [simSlowZones, setSimSlowZones] = useState<RoadHazardItem[]>([]);
  const [simRoadClosures, setSimRoadClosures] = useState<RoadHazardItem[]>([]);
  const [dismissedRoadHazardIds, setDismissedRoadHazardIds] = useState<string[]>([]);
  const [isDetourLoading, setIsDetourLoading] = useState<boolean>(false);
  const [fromSuggestions, setFromSuggestions] = useState<
    Array<{ label: string; lat: number; lon: number }>
  >([]);
  const [toSuggestions, setToSuggestions] = useState<
    Array<{ label: string; lat: number; lon: number }>
  >([]);
  const [activeSuggestField, setActiveSuggestField] = useState<'from' | 'to' | null>(null);
  const liveRecoveryMileRef = useRef<number>(0);
  const liveSpeedRef = useRef<number>(DEMO_CRUISE_MPH);
  const demoRecoveryRef = useRef(demoRecovery);
  demoRecoveryRef.current = demoRecovery;
  const hasDemoRecovery = Boolean(demoRecovery);

  // Map refs
  const mapWrapRef = useRef<HTMLDivElement>(null);
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileGroupRef = useRef<L.LayerGroup | null>(null);
  const routeGroupRef = useRef<L.LayerGroup | null>(null);
  const navLineGroupRef = useRef<L.LayerGroup | null>(null);
  const trafficJamLineGroupRef = useRef<L.LayerGroup | null>(null);
  const remainingLineRef = useRef<L.Polyline | null>(null);
  const turnCalloutGroupRef = useRef<L.LayerGroup | null>(null);
  const roadHazardGroupRef = useRef<L.LayerGroup | null>(null);
  const exactHazardLayerRef = useRef<L.LayerGroup | null>(null);
  const checkpointGroupRef = useRef<L.LayerGroup | null>(null);
  const endpointGroupRef = useRef<L.LayerGroup | null>(null);
  const truckGroupRef = useRef<L.LayerGroup | null>(null);
  const truckMarkerRef = useRef<L.Marker | null>(null);
  const [mapIsNight, setMapIsNight] = useState<boolean>(() => isNightTime());

  const followTruckRef = useRef(followTruck);
  followTruckRef.current = followTruck;
  const liveDemoMileRef = useRef<number>(demoMile);
  if (!isDriving) {
    liveDemoMileRef.current = demoMile;
  }
  const continuousHeadingRef = useRef<number | null>(null);
  const triggeredEventKeysRef = useRef<Set<string>>(new Set());
  const acknowledgedAlarmKeyRef = useRef<string>('');
  const hadActiveHazardRef = useRef<boolean>(false);

  useEffect(() => {
    const id = setInterval(() => setMapIsNight(isNightTime()), 60000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    return () => {
      stopContinuousHazardAlarm();
    };
  }, []);

  useEffect(() => {
    const q = fromLoc.label.trim();
    if (q.length < 2 || (fromLoc.lat !== undefined && fromLoc.lon !== undefined)) {
      setFromSuggestions([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(apiUrl(`/api/geocode?q=${encodeURIComponent(q)}`));
        if (res.ok) {
          const data = (await res.json()) as {
            results?: Array<{ label: string; lat: number; lon: number }>;
          };
          setFromSuggestions(data.results || []);
        }
      } catch {
        // Ignore transient autocomplete error
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [fromLoc.label, fromLoc.lat, fromLoc.lon]);

  useEffect(() => {
    const q = toLoc.label.trim();
    if (q.length < 2 || (toLoc.lat !== undefined && toLoc.lon !== undefined)) {
      setToSuggestions([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(apiUrl(`/api/geocode?q=${encodeURIComponent(q)}`));
        if (res.ok) {
          const data = (await res.json()) as {
            results?: Array<{ label: string; lat: number; lon: number }>;
          };
          setToSuggestions(data.results || []);
        }
      } catch {
        // Ignore transient autocomplete error
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [toLoc.label, toLoc.lat, toLoc.lon]);

  const activeRoute = useMemo(() => {
    if (!demoAnalysis) return null;
    return (
      demoAnalysis.routes.find((r) => r.id === selectedRouteId) ||
      demoAnalysis.routes[0] ||
      null
    );
  }, [demoAnalysis, selectedRouteId]);

  const totalMiles = activeRoute?.summary.totalMiles ?? 0;

  const fastRoutePath = useMemo(() => {
    if (!activeRoute || activeRoute.geometry.length === 0) return null;
    return buildFastRoutePath(
      activeRoute.geometry,
      activeRoute.summary.totalMiles
    );
  }, [activeRoute]);

  const analyzeCorridor = useCallback(
    async (
      targetFrom: LocationInputValue,
      targetTo: LocationInputValue,
      targetStops: LocationInputValue[],
      departureIso: string,
      weightLbs: number,
      preferHazardousRouteForDemo = false,
      preserveRouteId?: string | null
    ) => {
      stopContinuousHazardAlarm();
      setIsAlarmRinging(false);
      setAllClearNotice(null);
      setDemoError(null);
      setIsLoadingRoute(true);
      setIsDriving(false);
      setDemoMile(0);
      setLiveSpeedMph(0);
      liveSpeedRef.current = DEMO_CRUISE_MPH;
      setSimSlowZones([]);
      setSimRoadClosures([]);
      setDemoRecovery(null);
      liveRecoveryMileRef.current = 0;
      setAlertEvents([]);
      setAlertDismissedKey(null);
      triggeredEventKeysRef.current.clear();
      acknowledgedAlarmKeyRef.current = '';
      hadActiveHazardRef.current = false;
      continuousHeadingRef.current = null;
      setDriveHeadingDeg(0);

      const serialize = (loc: LocationInputValue) =>
        loc.lat !== undefined && loc.lon !== undefined
          ? {
              label:
                loc.label.trim() || `${loc.lat.toFixed(4)}, ${loc.lon.toFixed(4)}`,
              lat: loc.lat,
              lon: loc.lon,
            }
          : loc.label.trim();

      try {
        const res = await fetch(apiUrl('/api/analyze-routes'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            origin: serialize(targetFrom),
            stops: targetStops
              .filter(
                (s) =>
                  s.label.trim().length > 0 ||
                  (s.lat !== undefined && s.lon !== undefined)
              )
              .map(serialize),
            destination: serialize(targetTo),
            departureTime: departureIso,
            loadWeightLbs: weightLbs,
            checkpointIntervalMiles: plannerCheckpointInterval,
          }),
        });

        const data = (await res.json()) as AnalysisResponse & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || 'Failed to analyze corridor.');
        }

        setDemoAnalysis(data);
        setFromLoc(data.origin);
        setStopsLoc(data.stops || []);
        setToLoc(data.destination);

        // Pick route: if scanning specifically for hazards to test alerts, show the route
        // carrying real forecast risk first so user sees real hazard alerts trigger immediately,
        // while keeping all 3 routes selectable!
        let nextRouteId = data.recommendedRouteId || data.routes[0]?.id || '';
        if (preferHazardousRouteForDemo && data.routes.length > 0) {
          const hazardSorted = [...data.routes].sort((a, b) => {
            const aMax = Math.max(...a.checkpoints.map((c) => c.risk.numericScore), 1);
            const bMax = Math.max(...b.checkpoints.map((c) => c.risk.numericScore), 1);
            if (bMax !== aMax) return bMax - aMax;
            return b.summary.averageRisk - a.summary.averageRisk;
          });
          if (hazardSorted[0]) {
            nextRouteId = hazardSorted[0].id;
          }
        }
        
        if (!preferHazardousRouteForDemo && preserveRouteId && data.routes.some((r) =>r.id === preserveRouteId)) nextRouteId = preserveRouteId;  setSelectedRouteId(nextRouteId);
      } catch (err) {
        setDemoError(
          err instanceof Error ? err.message : 'Unable to load demo test route.'
        );
      } finally {
        setIsLoadingRoute(false);
      }
    },
    [plannerCheckpointInterval]
  );

  const handleFindRealDangerousRoute = useCallback(async () => {
    primeHazardAudio();
    void requestBrowserNotificationPermission();
    setDemoError(null);
    setActiveScanNote(null);
    setIsScanningHazards(true);
    setIsDriving(false);

    try {
      const scanRes = await fetch(apiUrl('/api/find-hazardous-corridor'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loadWeightLbs }),
      });
      const scanData = (await scanRes.json()) as FindHazardousResponse & {
        error?: string;
      };
      if (!scanRes.ok) {
        throw new Error(scanData.error || 'Failed to scan real weather corridors.');
      }

      setScannedCorridors(scanData.corridors || []);
      const best = scanData.bestHazardous;
      if (!best) {
        throw new Error('No candidate corridors returned from weather scan.');
      }

      setActiveScanNote(
        `Scanned ${scanData.scannedCount} live US corridors · Peak real weather: ${best.peakRiskLevel} (${best.reason}) on ${best.label}`
      );
      setFromLoc(best.origin);
      setStopsLoc([]);
      setToLoc(best.destination);

      await analyzeCorridor(
        best.origin,
        best.destination,
        [],
        best.recommendedDepartureIso,
        loadWeightLbs,
        true
      );
    } catch (err) {
      setDemoError(
        err instanceof Error ? err.message : 'Real hazardous corridor scan failed.'
      );
    } finally {
      setIsScanningHazards(false);
    }
  }, [analyzeCorridor, loadWeightLbs]);

  const handleLoadCandidateCorridor = useCallback(
    async (c: HazardousCorridorCandidate) => {
      primeHazardAudio();
      setActiveScanNote(
        `Loaded ${c.label} · Real forecast peak: ${c.peakRiskLevel} (${c.reason})`
      );
      setFromLoc(c.origin);
      setStopsLoc([]);
      setToLoc(c.destination);
      await analyzeCorridor(
        c.origin,
        c.destination,
        [],
        c.recommendedDepartureIso,
        loadWeightLbs,
        true
      );
    },
    [analyzeCorridor, loadWeightLbs]
  );

  const handleLoadPlannerRoute = useCallback(() => {
    if (plannerAnalysis) {
      setDemoAnalysis(plannerAnalysis);
      setFromLoc(plannerAnalysis.origin);
      setStopsLoc(plannerAnalysis.stops || []);
      setToLoc(plannerAnalysis.destination);
      setLoadWeightLbs(plannerAnalysis.loadWeightLbs);
      setSelectedRouteId(
        plannerSelectedRouteId || plannerAnalysis.recommendedRouteId || ''
      );
      setIsDriving(false);
      setDemoMile(0);
      setAlertEvents([]);
      setAlertDismissedKey(null);
      triggeredEventKeysRef.current.clear();
      setActiveScanNote('Synced active route from main Map planner.');
      return;
    }

    if (plannerOrigin.label.trim() && plannerDestination.label.trim()) {
      setFromLoc(plannerOrigin);
      setStopsLoc(plannerStops);
      setToLoc(plannerDestination);
      void analyzeCorridor(
        plannerOrigin,
        plannerDestination,
        plannerStops,
        new Date().toISOString(),
        loadWeightLbs,
        false
      );
    }
  }, [
    plannerAnalysis,
    plannerOrigin,
    plannerStops,
    plannerDestination,
    plannerSelectedRouteId,
    loadWeightLbs,
    analyzeCorridor,
  ]);

  const handleChangeDemoWeight = useCallback((nextWeightLbs: number) => {
    setLoadWeightLbs(nextWeightLbs);
    setDemoAnalysis((prev) => {
      if (!prev) return prev;
      const reevaluated = prev.routes.map((r) => {
        const updatedCps = r.checkpoints.map((cp) => ({
          ...cp,
          risk: evaluateWeatherRisk(
            cp.weather.windMph,
            cp.weather.rainInHr,
            cp.weather.snowInHr,
            nextWeightLbs
          ),
        }));
        const nextSummary = summarizeRouteCheckpoints(
          updatedCps,
          r.summary.totalMiles,
          r.summary.durationMinutes
        );
        nextSummary.blockedHazardCount = r.summary.blockedHazardCount ?? 0;
        return {
          ...r,
          checkpoints: updatedCps,
          summary: nextSummary,
        };
      });
      const ranked = rankAndRecommendRoutes(reevaluated);
      return {
        ...prev,
        loadWeightLbs: nextWeightLbs,
        routes: ranked,
        recommendedRouteId: ranked[0]?.id || prev.recommendedRouteId,
      };
    });
  }, []);

  const handleLoadCustomLocations = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (!fromLoc.label.trim() || !toLoc.label.trim()) {
        setDemoError('Enter both From and To locations to load the Demo Truck route.');
        return;
      }
      setActiveScanNote(null);
      void analyzeCorridor(
        fromLoc,
        toLoc,
        stopsLoc,
        new Date().toISOString(),
        loadWeightLbs,
        false,
        selectedRouteId
      );
    },
    [analyzeCorridor, fromLoc, toLoc, stopsLoc, loadWeightLbs, selectedRouteId]
  );

  const activeSlowZones = useMemo(
    () => [...(activeRoute?.slowZones || []), ...simSlowZones],
    [activeRoute?.slowZones, simSlowZones]
  );
  const activeSlowZonesRef = useRef<RoadHazardItem[]>(activeSlowZones);
  activeSlowZonesRef.current = activeSlowZones;

  const activeRoadAlerts = useMemo(
    () =>
      [...(activeRoute?.roadAlerts || []), ...simRoadClosures].filter(
        (hz) => !dismissedRoadHazardIds.includes(hz.id)
      ),
    [activeRoute?.roadAlerts, simRoadClosures, dismissedRoadHazardIds]
  );

  // Auto-clear simulated closure once truck safely passes it so toggle state stays accurate
  useEffect(() => {
    if (simRoadClosures.length === 0) return;
    const allPassed = simRoadClosures.every((hz) => {
      const end = hz.endMile ?? (hz.mileMarker ?? 0) + 0.5;
      return demoMile > end + 0.35;
    });
    if (allPassed) {
      setSimRoadClosures([]);
    }
  }, [simRoadClosures, demoMile]);

  // Real-time weather + road-closure hazard detection up to 30 mi ahead
  const upcomingRoadHazard = useMemo(() => {
    if (!activeRoute) return null;
    return findUpcomingRoadHazardAtMile(activeRoadAlerts, demoMile, 0.3, 30);
  }, [activeRoute, activeRoadAlerts, demoMile]);

  const upcomingHazard = useMemo(() => {
    if (!activeRoute) return null;
    return findUpcomingHazardAtMile(activeRoute.checkpoints, demoMile, 5, 35);
  }, [activeRoute, demoMile]);

  const liveWeatherTelemetry = useMemo(() => {
    if (!activeRoute || activeRoute.checkpoints.length === 0) return null;
    return interpolateWeatherAtMile(
      activeRoute.checkpoints,
      demoMile,
      loadWeightLbs
    );
  }, [activeRoute, demoMile, loadWeightLbs]);

  const liveWeatherRiskRef = useRef<RiskLevel>('Low');
  liveWeatherRiskRef.current = liveWeatherTelemetry?.risk.level ?? 'Low';

  const prevNavRebuildKeyRef = useRef<string>('');

  // True 60fps lockstep rAF navigation glide: camera panTo + truck marker + trimmed blue line + smooth bearing update together every frame
  useEffect(() => {
    if (!isDriving || !activeRoute || !fastRoutePath || totalMiles <= 0) {
      if (mapWrapRef.current) {
        mapWrapRef.current.style.transform = '';
      }
      return;
    }

    liveDemoMileRef.current = demoMile;
    if (demoRecoveryRef.current) {
      liveRecoveryMileRef.current = demoRecoveryRef.current.recoveryMile;
    }
    let rafId = 0;
    let lastFrameMs = performance.now();
    let lastHudSyncMs = lastFrameMs;
    let lastAppliedRot = Number.NaN;
    let lastCounterRot = Number.NaN;
    let lastTrimmedMile = -1;
    if (is3DView && mapWrapRef.current && continuousHeadingRef.current !== null) {
      lastAppliedRot = continuousHeadingRef.current;
      lastCounterRot = continuousHeadingRef.current;
      mapWrapRef.current.style.transform = `perspective(2000px) rotateX(47deg) scale(1.32) rotateZ(${-lastAppliedRot.toFixed(
        2
      )}deg)`;
      const badges = mapWrapRef.current.querySelectorAll('.safehaul-counter-rot');
      badges.forEach((b) => {
        (b as HTMLElement).style.transform = `rotate(${lastCounterRot.toFixed(1)}deg)`;
      });
    }

    const tick = (now: number) => {
      const elapsedMs = now - lastFrameMs;
      if (elapsedMs > 0) {
        const dtSec = Math.min(0.05, elapsedMs / 1000);
        lastFrameMs = now;

        const activeRecovery = demoRecoveryRef.current;
        const activePath = activeRecovery
          ? activeRecovery.recoveryFastPath
          : fastRoutePath;
        const activeTotal = activePath.totalMiles;
        const currentCursor = activeRecovery
          ? liveRecoveryMileRef.current
          : liveDemoMileRef.current;
        const activeSteps = activeRecovery
          ? activeRecovery.recoverySteps
          : activeRoute.steps;
        const nextStepInfo = getUpcomingNavigationStep(activeSteps, currentCursor);

        const dynSpeed = computeDynamicTruckSpeedMph({
          currentMile: currentCursor,
          totalMiles: activeTotal,
          steps: activeSteps,
          slowZones: activeRecovery ? [] : activeSlowZonesRef.current,
          weatherRiskLevel: liveWeatherRiskRef.current,
          upcomingTurnDistMiles: nextStepInfo?.distToNext ?? null,
          upcomingTurnModifier: nextStepInfo?.step.maneuverModifier,
          isRecovery: Boolean(activeRecovery),
        });
        const speedAlpha = 1 - Math.exp(-dtSec * 6.5);
        liveSpeedRef.current =
          liveSpeedRef.current + (dynSpeed.targetMph - liveSpeedRef.current) * speedAlpha;
        const stepSpeedMph = Math.max(8, Math.round(liveSpeedRef.current));

        const res = advanceDemoMile(
          currentCursor,
          stepSpeedMph,
          dtSec,
          speedMultiplier,
          activeTotal
        );

        if (activeRecovery) {
          liveRecoveryMileRef.current = res.nextMile;
        } else {
          liveDemoMileRef.current = res.nextMile;
        }

        const pos = interpolateFastRoutePath(activePath, res.nextMile);

        // O(log N) bounded-window forward track trim whenever truck advances >=0.002 mi (well inside 42px truck marker radius so zero line shows behind truck, while cutting SVG churn)
        if (
          !activeRecovery &&
          remainingLineRef.current &&
          (lastTrimmedMile < 0 || Math.abs(res.nextMile - lastTrimmedMile) >= 0.002)
        ) {
          lastTrimmedMile = res.nextMile;
          const lookaheadEnd = Math.min(activeTotal, res.nextMile + 28);
          const trimmed = sliceFastRoutePathBetweenMiles(
            activePath,
            res.nextMile,
            lookaheadEnd
          );
          if (trimmed.length >= 2) {
            remainingLineRef.current.setLatLngs(trimmed);
          } else {
            remainingLineRef.current.setLatLngs([]);
          }
        }

        if (is3DView) {
          const rotAlpha = 1 - Math.exp(-dtSec * 6.0);
          const nextSmoothHeading = lerpContinuousBearing(
            continuousHeadingRef.current,
            pos.bearingDeg,
            rotAlpha
          );
          continuousHeadingRef.current = nextSmoothHeading;
          if (
            mapWrapRef.current &&
            (!Number.isFinite(lastAppliedRot) ||
              Math.abs(nextSmoothHeading - lastAppliedRot) >= 0.05)
          ) {
            lastAppliedRot = nextSmoothHeading;
            mapWrapRef.current.style.transform = `perspective(2000px) rotateX(47deg) scale(1.32) rotateZ(${-nextSmoothHeading.toFixed(
              2
            )}deg)`;
            if (
              !Number.isFinite(lastCounterRot) ||
              Math.abs(nextSmoothHeading - lastCounterRot) >= 1.5
            ) {
              lastCounterRot = nextSmoothHeading;
              const rotStr = `rotate(${nextSmoothHeading.toFixed(1)}deg)`;
              const badges = mapWrapRef.current.querySelectorAll('.safehaul-counter-rot');
              badges.forEach((b) => {
                (b as HTMLElement).style.transform = rotStr;
              });
            }
          }
        } else if (mapWrapRef.current && mapWrapRef.current.style.transform) {
          mapWrapRef.current.style.transform = '';
        }

        if (truckMarkerRef.current) {
          truckMarkerRef.current.setLatLng([pos.lat, pos.lon]);
          const rotEl = truckMarkerRef.current
            .getElement()
            ?.querySelector('.safehaul-demo-truck-rot') as HTMLElement | null;
          if (rotEl) {
            rotEl.style.transform = `rotate(${pos.bearingDeg.toFixed(2)}deg)`;
          }
        }

        // Lockstep per-frame panTo keeps the map pane moving every 16.6ms with the truck (zero 160ms teleport stutter)
        if (followTruckRef.current && mapRef.current) {
          const camBearing =
            is3DView && continuousHeadingRef.current !== null
              ? ((continuousHeadingRef.current % 360) + 360) % 360
              : pos.bearingDeg;
          const aheadCam = projectPointAhead(
            pos.lat,
            pos.lon,
            camBearing,
            0.045
          );
          const targetZoom = getDemoCameraZoomForSpeed(speedMultiplier);
          if (mapRef.current.getZoom() !== targetZoom) {
            mapRef.current.setView(aheadCam, targetZoom, { animate: false });
          } else {
            mapRef.current.panTo(aheadCam, { animate: false, noMoveStart: true });
          }
        }

        if (activeRecovery && res.arrived) {
          const rejoinedMile = activeRecovery.rejoinMile;
          liveDemoMileRef.current = rejoinedMile;
          liveRecoveryMileRef.current = 0;
          setDemoMile(rejoinedMile);
          setDemoRecovery(null);
          if (continuousHeadingRef.current !== null) {
            setDriveHeadingDeg(continuousHeadingRef.current);
          }
          stopContinuousHazardAlarm();
          setIsAlarmRinging(false);
          setAllClearNotice(
            'Back on safe track — Sahi raste par wapas aa gaye!'
          );
          if (hazardBeepEnabled) {
            playAllClearChime();
          }
          setAlertEvents((prev) => [
            {
              id: `rejoined-${activeRoute.id}-${Date.now()}`,
              checkpointId: 'rejoined-track',
              mileMarker: Number(rejoinedMile.toFixed(1)),
              level: 'Low',
              reason: `Rejoined ${activeRoute.name} at Mile ${rejoinedMile.toFixed(1)}.`,
              beeped: hazardBeepEnabled,
              recordedAt: new Date().toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              }),
            },
            ...prev,
          ]);
          return;
        }

        if (res.arrived || now - lastHudSyncMs >= 220) {
          lastHudSyncMs = now;
          setLiveSpeedMph(stepSpeedMph);
          if (activeRecovery) {
            setDemoRecovery((cur) =>
              cur ? { ...cur, recoveryMile: res.nextMile } : null
            );
          } else {
            setDemoMile(res.nextMile);
          }
          if (!activeRecovery && res.arrived) {
            if (continuousHeadingRef.current !== null) {
              setDriveHeadingDeg(continuousHeadingRef.current);
            }
            setIsDriving(false);
            setLiveSpeedMph(0);
            return;
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      if (mapWrapRef.current) {
        mapWrapRef.current.style.transform = '';
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDriving, activeRoute, fastRoutePath, totalMiles, speedMultiplier, is3DView, hasDemoRecovery]);

  // Truck interpolated position & upcoming real maneuver along active route
  const truckPosition = useMemo(() => {
    if (demoRecovery) {
      return interpolateFastRoutePath(
        demoRecovery.recoveryFastPath,
        demoRecovery.recoveryMile
      );
    }
    if (!fastRoutePath || fastRoutePath.coords.length === 0) return null;
    return interpolateFastRoutePath(fastRoutePath, demoMile);
  }, [fastRoutePath, demoMile, demoRecovery]);

  const currentStepInfo = useMemo(() => {
    if (demoRecovery && demoRecovery.recoverySteps.length > 0) {
      return getUpcomingNavigationStep(
        demoRecovery.recoverySteps,
        demoRecovery.recoveryMile
      );
    }
    if (!activeRoute || activeRoute.steps.length === 0) return null;
    return getUpcomingNavigationStep(activeRoute.steps, demoMile);
  }, [activeRoute, demoMile, demoRecovery]);

  const guidanceCopy = useMemo(
    () => formatUpcomingGuidanceCopy(currentStepInfo, activeRoute?.name || 'Route'),
    [currentStepInfo, activeRoute?.name]
  );

  const currentDynamicSpeed = useMemo(() => {
    if (!activeRoute) {
      return {
        targetMph: 65,
        speedLimitMph: 65,
        isTrafficSlowdown: false,
        isWeatherSlowdown: false,
      };
    }
    return computeDynamicTruckSpeedMph({
      currentMile: demoMile,
      totalMiles,
      steps: activeRoute.steps,
      slowZones: activeSlowZones,
      weatherRiskLevel: liveWeatherTelemetry?.risk.level ?? 'Low',
      upcomingTurnDistMiles: currentStepInfo?.distToNext ?? null,
      upcomingTurnModifier: currentStepInfo?.step.maneuverModifier,
      isRecovery: Boolean(demoRecovery),
    });
  }, [
    activeRoute,
    demoMile,
    totalMiles,
    activeSlowZones,
    liveWeatherTelemetry?.risk.level,
    currentStepInfo,
    demoRecovery,
  ]);

  const remainingMetrics = useMemo(() => {
    if (!activeRoute) return null;
    return calculateRemainingNavigationMetrics(
      activeRoute.summary.totalMiles,
      activeRoute.summary.durationMinutes,
      demoMile,
      isDriving ? liveSpeedMph || currentDynamicSpeed.targetMph : null
    );
  }, [activeRoute, demoMile, isDriving, liveSpeedMph, currentDynamicSpeed.targetMph]);

  const activeWeatherCp = useMemo(() => {
    if (!activeRoute || activeRoute.checkpoints.length === 0) return null;
    if (upcomingHazard) return upcomingHazard.checkpoint;
    return (
      activeRoute.checkpoints.find((cp) => cp.mileMarker >= demoMile) ||
      activeRoute.checkpoints[activeRoute.checkpoints.length - 1]
    );
  }, [activeRoute, upcomingHazard, demoMile]);

  const routeHazardsSummary = useMemo(() => {
    const all = [
      ...(demoAnalysis?.roadHazards || []),
      ...activeRoadAlerts,
      ...activeSlowZones,
    ];
    return {
      total: all.length,
      items: all,
      nwsCount: demoAnalysis?.nwsAlerts?.length ?? 0,
      slowCount: activeSlowZones.length,
    };
  }, [demoAnalysis, activeRoadAlerts, activeSlowZones]);

  const hasArrived = Boolean(
    activeRoute && totalMiles > 0 && demoMile >= Math.max(0, totalMiles - 0.25)
  );

  const saferAlternative = useMemo(() => {
    if (!demoAnalysis || !activeRoute) return null;
    return findSaferAlternativeRoute(demoAnalysis.routes, activeRoute.id);
  }, [demoAnalysis, activeRoute]);

  const showExpandedTurnCard = useMemo(() => {
    if (!currentStepInfo) return true;
    return (
      expandStraightCard ||
      shouldExpandTurnBanner(
        currentStepInfo.distToNext,
        currentStepInfo.index,
        hasArrived,
        !isDriving
      )
    );
  }, [currentStepInfo, expandStraightCard, hasArrived, isDriving]);

  // Continuous LOUD alarm until driver clicks Stop Alarm or hazard clears + All-Clear chime
  useEffect(() => {
    if (!activeRoute || hasArrived || (!upcomingHazard && !upcomingRoadHazard)) {
      if (hasDemoRecovery && !hasArrived) {
        return;
      }
      stopContinuousHazardAlarm();
      setIsAlarmRinging(false);

      if (
        activeRoute &&
        !hasArrived &&
        hadActiveHazardRef.current &&
        !upcomingHazard &&
        !upcomingRoadHazard
      ) {
        hadActiveHazardRef.current = false;
        acknowledgedAlarmKeyRef.current = '';
        setAllClearNotice('All Clear — Ab koi khatra nahi. Road ahead is safe.');
        if (hazardBeepEnabled) {
          playAllClearChime();
        }
        setAlertEvents((prev) => [
          {
            id: `clear-${activeRoute.id}-${Date.now()}`,
            checkpointId: 'all-clear',
            mileMarker: Number(demoMile.toFixed(1)),
            level: 'Low',
            reason: 'All Clear — Hazard cleared along active corridor.',
            beeped: hazardBeepEnabled,
            recordedAt: new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }),
          },
          ...prev,
        ]);
      }
      return;
    }

    if (upcomingRoadHazard) {
      const hz = upcomingRoadHazard.hazard;
      const roadKey = `road-${activeRoute.id}-${hz.id}`;
      hadActiveHazardRef.current = true;
      setAllClearNotice(null);
      if (hazardBeepEnabled && acknowledgedAlarmKeyRef.current !== roadKey) {
        const sev = (hz.severity === 'Low' ? 'High' : hz.severity) as HazardBeepSeverity;
        const started = startContinuousHazardAlarm(sev);
        setIsAlarmRinging(started);
      } else if (!hazardBeepEnabled) {
        stopContinuousHazardAlarm();
        setIsAlarmRinging(false);
      }
      if (!triggeredEventKeysRef.current.has(roadKey)) {
        triggeredEventKeysRef.current.add(roadKey);
        setAlertEvents((prev) => [
          {
            id: `${roadKey}-${Date.now()}`,
            checkpointId: hz.id,
            mileMarker: hz.mileMarker ?? demoMile,
            level: hz.severity,
            reason: `${hz.title} (${upcomingRoadHazard.milesAhead.toFixed(1)} mi ahead): ${hz.detail}`,
            beeped: hazardBeepEnabled,
            recordedAt: new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }),
          },
          ...prev,
        ]);
      }
      return;
    }

    if (!upcomingHazard) return;
    const cp = upcomingHazard.checkpoint;
    const eventKey = `${activeRoute.id}-${cp.id}-${cp.risk.level}`;
    const shouldActivate =
      isDriving || demoMile > 0 || upcomingHazard.milesAhead <= 5;
    if (!shouldActivate) return;

    hadActiveHazardRef.current = true;
    setAllClearNotice(null);

    if (
      hazardBeepEnabled &&
      acknowledgedAlarmKeyRef.current !== eventKey
    ) {
      const started = startContinuousHazardAlarm(
        cp.risk.level as HazardBeepSeverity
      );
      setIsAlarmRinging(started);
    } else if (!hazardBeepEnabled) {
      stopContinuousHazardAlarm();
      setIsAlarmRinging(false);
    }

    if (!triggeredEventKeysRef.current.has(eventKey)) {
      triggeredEventKeysRef.current.add(eventKey);
      if (hazardBeepEnabled) {
        sendHazardBrowserNotification(
          `Demo Truck ${cp.risk.level} Weather Alert`,
          `Mile ${cp.mileMarker.toFixed(0)}: ${cp.risk.reason}`
        );
      }

      setAlertEvents((prev) => [
        {
          id: `${eventKey}-${Date.now()}`,
          checkpointId: cp.id,
          mileMarker: cp.mileMarker,
          level: cp.risk.level,
          reason: cp.risk.reason,
          beeped: hazardBeepEnabled,
          recordedAt: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        },
        ...prev,
      ]);
    }
  }, [activeRoute, upcomingHazard, upcomingRoadHazard, hasArrived, isDriving, demoMile, hazardBeepEnabled, hasDemoRecovery]);

  useEffect(() => {
    if (!allClearNotice) return;
    const t = setTimeout(() => setAllClearNotice(null), 8000);
    return () => clearTimeout(t);
  }, [allClearNotice]);

  const activeHazardBanner = useMemo(() => {
    if (!upcomingHazard || !activeRoute || hasArrived) return null;
    const cp = upcomingHazard.checkpoint;
    const key = `${activeRoute.id}-${cp.id}-${cp.risk.level}`;
    if (alertDismissedKey === key) return null;
    return {
      key,
      level: cp.risk.level,
      mileMarker: cp.mileMarker,
      exactLat: cp.lat,
      exactLon: cp.lon,
      title: `${cp.risk.level} Hazard · Mile ${cp.mileMarker.toFixed(0)} (${upcomingHazard.milesAhead.toFixed(
        1
      )} mi ahead)`,
      detail: cp.risk.reason,
    };
  }, [upcomingHazard, activeRoute, hasArrived, alertDismissedKey]);

  const handleStopDemoAlarm = useCallback(() => {
    stopContinuousHazardAlarm();
    setIsAlarmRinging(false);
    if (activeHazardBanner) {
      acknowledgedAlarmKeyRef.current = activeHazardBanner.key;
    }
  }, [activeHazardBanner]);

  const handleSwitchDemoRoute = useCallback(
    (targetRouteId: string, keepDrivingMidRoute = false) => {
      if (!demoAnalysis) return;
      const targetRoute = demoAnalysis.routes.find((r) => r.id === targetRouteId);
      if (!targetRoute) return;

      stopContinuousHazardAlarm();
      setIsAlarmRinging(false);
      acknowledgedAlarmKeyRef.current = '';
      setAlertDismissedKey(null);
      setAllClearNotice(null);
      setFollowTruck(true);
      setSelectedRouteId(targetRoute.id);

      if (keepDrivingMidRoute && truckPosition) {
        const proj = projectGpsOntoRoute(
          targetRoute.geometry,
          targetRoute.steps,
          targetRoute.summary.totalMiles,
          truckPosition.lat,
          truckPosition.lon
        );
        setDemoMile(Number(proj.mileAlongRoute.toFixed(2)));
        // Check immediately if the new safer route is clear where the truck currently sits
        const newHazard = findUpcomingHazardAtMile(
          targetRoute.checkpoints,
          proj.mileAlongRoute,
          5,
          35
        );
        if (!newHazard && hadActiveHazardRef.current) {
          hadActiveHazardRef.current = false;
          setAllClearNotice(
            `Switched to ${targetRoute.name} — Ab koi khatra nahi (All Clear).`
          );
          if (hazardBeepEnabled) {
            playAllClearChime();
          }
        }
        const newPos = interpolateRoutePositionAtMile(
          targetRoute.geometry,
          targetRoute.summary.totalMiles,
          proj.mileAlongRoute
        );
        const nextCont = accumulateContinuousBearing(
          continuousHeadingRef.current,
          newPos.bearingDeg
        );
        continuousHeadingRef.current = nextCont;
        setDriveHeadingDeg(nextCont);
        if (mapRef.current) {
          const aheadCam = projectPointAhead(
            newPos.lat,
            newPos.lon,
            newPos.bearingDeg,
            0.065
          );
          const targetZoom = getDemoCameraZoomForSpeed(speedMultiplier);
          mapRef.current.stop();
          mapRef.current.setView(aheadCam, targetZoom, { animate: false });
        }
        setAlertEvents((prev) => [
          {
            id: `reroute-${targetRoute.id}-${Date.now()}`,
            checkpointId: 'route-switch',
            mileMarker: Number(proj.mileAlongRoute.toFixed(1)),
            level: targetRoute.summary.maxRiskLevel,
            reason: `Switched live onto ${targetRoute.name} (${targetRoute.summary.maxRiskLevel} max risk) at Mile ${proj.mileAlongRoute.toFixed(1)}.`,
            beeped: false,
            recordedAt: new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }),
          },
          ...prev,
        ]);
      } else {
        setIsDriving(false);
        setDemoMile(0);
        setDemoRecovery(null);
        liveRecoveryMileRef.current = 0;
        setAlertEvents([]);
        triggeredEventKeysRef.current.clear();
        hadActiveHazardRef.current = false;
        continuousHeadingRef.current = null;
        setDriveHeadingDeg(0);
      }
    },
    [demoAnalysis, truckPosition, hazardBeepEnabled, speedMultiplier]
  );

  const safetyBoxStatus = useMemo<{
    level: RiskLevel;
    roadStatus: string;
    context: string;
    reason: string;
    badgeBg: string;
    borderClass: string;
  }>(() => {
    if (upcomingHazard) {
      const cp = upcomingHazard.checkpoint;
      const lvl = cp.risk.level;
      return {
        level: lvl,
        roadStatus: getRoadTravelStatusLabel(lvl),
        context:
          upcomingHazard.milesAhead <= 5
            ? `Active Segment · Mile ${cp.mileMarker.toFixed(0)}`
            : `Ahead Mile ${cp.mileMarker.toFixed(0)} (+${upcomingHazard.milesAhead.toFixed(
                0
              )} mi)`,
        reason: cp.risk.reason,
        badgeBg: RISK_COLORS[lvl].hex,
        borderClass:
          lvl === 'No Travel' || lvl === 'Severe'
            ? 'border-red-600 ring-2 ring-red-500/40'
            : lvl === 'High'
            ? 'border-orange-500 ring-2 ring-orange-500/30'
            : 'border-amber-500 ring-2 ring-amber-400/30',
      };
    }

    const nearbyNominal = activeRoute?.checkpoints.find(
      (cp) => cp.mileMarker >= demoMile
    );
    return {
      level: 'Low',
      roadStatus: getRoadTravelStatusLabel('Low'),
      context: activeRoute
        ? `Mile ${demoMile.toFixed(1)} · ${activeRoute.name}`
        : 'Demo Truck Standby',
      reason:
        nearbyNominal?.risk.reason || 'Nominal weather along current truck segment',
      badgeBg: RISK_COLORS.Low.hex,
      borderClass: 'border-emerald-600',
    };
  }, [upcomingHazard, activeRoute, demoMile]);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [41.4, -106.0],
      zoom: 6,
      zoomControl: true,
      preferCanvas: false,
    });

    const tileGroup = L.layerGroup().addTo(map);
    const routeGroup = L.layerGroup().addTo(map);
    const navLineGroup = L.layerGroup().addTo(map);
    const trafficJamLineGroup = L.layerGroup().addTo(map);
    const turnCalloutGroup = L.layerGroup().addTo(map);
    const roadHazardGroup = L.layerGroup().addTo(map);
    const exactHazardLayer = L.layerGroup().addTo(map);
    const checkpointGroup = L.layerGroup().addTo(map);
    const endpointGroup = L.layerGroup().addTo(map);
    const truckGroup = L.layerGroup().addTo(map);

    map.on('dragstart', () => {
      setFollowTruck(false);
    });

    mapRef.current = map;
    tileGroupRef.current = tileGroup;
    routeGroupRef.current = routeGroup;
    navLineGroupRef.current = navLineGroup;
    trafficJamLineGroupRef.current = trafficJamLineGroup;
    turnCalloutGroupRef.current = turnCalloutGroup;
    roadHazardGroupRef.current = roadHazardGroup;
    exactHazardLayerRef.current = exactHazardLayer;
    checkpointGroupRef.current = checkpointGroup;
    endpointGroupRef.current = endpointGroup;
    truckGroupRef.current = truckGroup;

    const t = setTimeout(() => map.invalidateSize({ animate: false }), 120);

    return () => {
      clearTimeout(t);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const syncSizeAndCamera = () => {
      map.invalidateSize({ animate: false });
      if ((isDriving || demoMile > 0) && followTruckRef.current && truckPosition) {
        const aheadCam = projectPointAhead(
          truckPosition.lat,
          truckPosition.lon,
          truckPosition.bearingDeg,
          0.045
        );
        map.setView(aheadCam, getDemoCameraZoomForSpeed(speedMultiplier), {
          animate: false,
        });
      }
    };
    const raf = requestAnimationFrame(syncSizeAndCamera);
    const t = setTimeout(syncSizeAndCamera, 360);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [is3DView, isDriving, demoMile > 0]);

  // Day/Night full OSM street map tiles matching OSRM road centerlines 1:1
  useEffect(() => {
    const tileGroup = tileGroupRef.current;
    if (!tileGroup) return;
    tileGroup.clearLayers();
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: mapIsNight
        ? '&copy; OpenStreetMap contributors · Night'
        : '&copy; OpenStreetMap contributors',
      maxZoom: 19,
      maxNativeZoom: 19,
      keepBuffer: 2,
      updateWhenZooming: false,
      updateWhenIdle: false,
      className: mapIsNight ? 'safehaul-night-tiles' : '',
    }).addTo(tileGroup);
  }, [mapIsNight]);

  // Fit bounds on new route load
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !demoAnalysis) return;
    const bounds = L.latLngBounds(demoAnalysis.bounds[0], demoAnalysis.bounds[1]);
    map.fitBounds(bounds, {
      paddingTopLeft: [30, 70],
      paddingBottomRight: [30, 80],
      animate: false,
    });
  }, [demoAnalysis]);

  // Render corridors, checkpoints, and A/B pins
  useEffect(() => {
    const routeGroup = routeGroupRef.current;
    const checkpointGroup = checkpointGroupRef.current;
    const endpointGroup = endpointGroupRef.current;
    if (!routeGroup || !checkpointGroup || !endpointGroup) return;

    routeGroup.clearLayers();
    checkpointGroup.clearLayers();
    endpointGroup.clearLayers();

    if (!demoAnalysis) return;

    const isDriveStarted = isDriving || demoMile > 0;
    if (!isDriveStarted) {
      const orderedOverview = [...demoAnalysis.routes].sort((a, b) => {
        if (a.id === activeRoute?.id) return 1;
        if (b.id === activeRoute?.id) return -1;
        return b.rank - a.rank;
      });
      for (const route of orderedOverview) {
        const isSelected = route.id === activeRoute?.id;
        // Thick crisp casing + thick inner line so all 3 corridor alternatives are super distinct
        L.polyline(route.geometry, {
          color: mapIsNight ? '#0f172a' : '#ffffff',
          weight: isSelected ? 12 : 9.5,
          opacity: isSelected ? 0.94 : 0.72,
          lineCap: 'round',
          lineJoin: 'round',
        }).addTo(routeGroup);

        L.polyline(route.geometry, {
          color: route.color,
          weight: isSelected ? 8.5 : 6,
          opacity: isSelected ? 0.92 : 0.78,
          dashArray: isSelected ? undefined : '10 6',
          lineCap: 'round',
          lineJoin: 'round',
        })
          .on('click', () => {
            handleSwitchDemoRoute(route.id, false);
          })
          .addTo(routeGroup);
      }
    }

    if (activeRoute) {
      for (const cp of activeRoute.checkpoints) {
        const hex = RISK_COLORS[cp.risk.level].hex;
        const marker = L.circleMarker([cp.lat, cp.lon], {
          radius: cp.risk.numericScore >= 4 ? 8.5 : 6.5,
          color: '#ffffff',
          weight: 2,
          fillColor: hex,
          fillOpacity: 0.96,
        }).addTo(checkpointGroup);
        marker.bindPopup(buildCheckpointPopupHtml(cp, activeRoute.name), {
          maxWidth: 280,
        });
      }
    }

    const createPinIcon = (letter: string, bg: string) =>
      L.divIcon({
        className: 'safehaul-endpoint-pin',
        html: `<div style="width:26px;height:26px;border-radius:999px;background:${bg};color:#fff;font-family:'Plus Jakarta Sans',sans-serif;font-weight:700;font-size:12px;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 4px 10px rgba(15,23,42,0.28);">${letter}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });

    L.marker([demoAnalysis.origin.lat, demoAnalysis.origin.lon], {
      icon: createPinIcon('A', '#0F172A'),
    })
      .bindTooltip(`From: ${demoAnalysis.origin.label}`)
      .addTo(endpointGroup);

    (demoAnalysis.stops || []).forEach((s, idx) => {
      L.marker([s.lat, s.lon], {
        icon: createPinIcon(String(idx + 1), '#4F46E5'),
      })
        .bindTooltip(`Stop ${idx + 1}: ${s.label}`)
        .addTo(endpointGroup);
    });

    L.marker([demoAnalysis.destination.lat, demoAnalysis.destination.lon], {
      icon: createPinIcon('B', '#0284C7'),
    })
      .bindTooltip(`To: ${demoAnalysis.destination.label}`)
      .addTo(endpointGroup);
  }, [demoAnalysis, activeRoute, isDriving, demoMile > 0]);

  const demoTrackBucketMile = Math.floor(demoMile * 50) / 50;
  const demoJamBucketMile = Math.floor(demoMile * 10) / 10;

  // Render clean solid blue navigation track AHEAD ONLY (ZERO line behind truck); skip clearLayers during active 60fps driving unless route/recovery changed
  useEffect(() => {
    const navGroup = navLineGroupRef.current;
    if (!navGroup) return;

    const structuralKey = `${activeRoute?.id ?? ''}:${demoRecovery?.mode ?? 'main'}`;
    if (
      isDriving &&
      remainingLineRef.current &&
      prevNavRebuildKeyRef.current === structuralKey
    ) {
      return;
    }
    prevNavRebuildKeyRef.current = structuralKey;

    navGroup.clearLayers();
    remainingLineRef.current = null;
    if (!activeRoute || activeRoute.geometry.length === 0) return;

    const totalMi = activeRoute.summary.totalMiles;
    const startSliceMile = isDriving
      ? Math.max(demoTrackBucketMile, liveDemoMileRef.current)
      : demoTrackBucketMile;
    const endSliceMile =
      isDriving && fastRoutePath
        ? Math.min(totalMi, startSliceMile + 28)
        : totalMi;
    const remaining = fastRoutePath
      ? sliceFastRoutePathBetweenMiles(fastRoutePath, startSliceMile, endSliceMile)
      : slicePolylineBetweenMiles(
          activeRoute.geometry,
          totalMi,
          startSliceMile,
          totalMi
        );

    if (remaining.length >= 2) {
      const remLine = L.polyline(remaining, {
        color: '#2563EB',
        weight: 7,
        opacity: 0.68,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(navGroup);
      remainingLineRef.current = remLine;
    }

    if (demoRecovery && demoRecovery.recoveryGeometry.length >= 2) {
      L.polyline(demoRecovery.recoveryGeometry, {
        color: '#F59E0B',
        weight: 6.5,
        opacity: 0.9,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(navGroup);

      const recStep = Math.max(0.12, demoRecovery.recoveryMiles / 6);
      for (let m = 0.06; m < demoRecovery.recoveryMiles - 0.04; m += recStep) {
        const pos = interpolateFastRoutePath(demoRecovery.recoveryFastPath, m);
        L.marker([pos.lat, pos.lon], {
          icon: L.divIcon({
            className: 'safehaul-road-arrow',
            html: buildRoadArrowHtml(pos.bearingDeg),
            iconSize: [18, 18],
            iconAnchor: [9, 9],
          }),
          interactive: false,
          zIndexOffset: 640,
        }).addTo(navGroup);
      }

      const rejoinLabel =
        demoRecovery.mode === 'uturn' ? 'U-Turn Rejoin' : 'Short Cut Rejoin';
      L.marker([demoRecovery.rejoinLat, demoRecovery.rejoinLon], {
        icon: L.divIcon({
          className: 'safehaul-rejoin-pin',
          html: `<div class="safehaul-counter-rot" style="background:#D97706;color:#fff;border:2px solid #fff;border-radius:999px;padding:2px 8px;font-family:'Public Sans',sans-serif;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 4px 10px rgba(0,0,0,0.4);">${rejoinLabel}</div>`,
          iconSize: [0, 0],
        }),
        interactive: false,
        zIndexOffset: 880,
      }).addTo(navGroup);
    }
  }, [activeRoute, fastRoutePath, demoTrackBucketMile, demoRecovery, isDriving]);

  // Render Red (High Traffic Jam) & Yellow (Low/Slow Traffic) overlays strictly over congested spans ahead using O(log N) slicing
  useEffect(() => {
    const jamGroup = trafficJamLineGroupRef.current;
    if (!jamGroup) return;
    jamGroup.clearLayers();
    if (!activeRoute || activeRoute.geometry.length === 0) return;

    const totalMi = activeRoute.summary.totalMiles;
    for (const zone of activeSlowZones) {
      const rawStart = zone.startMile ?? zone.mileMarker ?? 0;
      const rawEnd = zone.endMile ?? rawStart + 0.9;
      const spanStart = Math.max(demoJamBucketMile, rawStart);
      if (rawEnd <= spanStart + 0.02) continue;

      const jamCoords = fastRoutePath
        ? sliceFastRoutePathBetweenMiles(fastRoutePath, spanStart, rawEnd)
        : slicePolylineBetweenMiles(
            activeRoute.geometry,
            totalMi,
            spanStart,
            rawEnd
          );
      if (jamCoords.length >= 2) {
        const isHeavy =
          zone.severity === 'High' ||
          (zone.speedMph !== undefined && zone.speedMph <= 15);
        L.polyline(jamCoords, {
          color: isHeavy ? '#DC2626' : '#FACC15',
          weight: 9,
          opacity: 0.96,
          lineCap: 'round',
          lineJoin: 'round',
        })
          .bindTooltip(`${zone.title}`, { sticky: true })
          .addTo(jamGroup);
      }
    }
  }, [activeRoute, fastRoutePath, activeSlowZones, demoJamBucketMile]);

  const turnCalloutRenderKey = `${activeRoute?.id ?? ''}-${currentStepInfo?.index ?? 0}-${currentStepInfo?.distShort ?? ''}-${demoRecovery?.mode ?? 'main'}`;

  // Render upcoming REAL Turn / U-turn callouts strictly ahead (zero phantom straight turns)
  useEffect(() => {
    const turnGroup = turnCalloutGroupRef.current;
    if (!turnGroup) return;
    turnGroup.clearLayers();

    if (!activeRoute || activeRoute.steps.length === 0) return;

    const upcomingSteps = demoRecovery
      ? filterUpcomingMapTurnCallouts(
          demoRecovery.recoverySteps,
          demoRecovery.recoveryMile,
          3
        )
      : filterUpcomingMapTurnCallouts(activeRoute.steps, demoMile, 3);
    const cursorMile = demoRecovery ? demoRecovery.recoveryMile : demoMile;

    upcomingSteps.forEach((step, offset) => {
      const distMiles = Math.max(0, step.startMile - cursorMile);
      const distFmt = formatManeuverDistance(distMiles);
      const labelShort =
        step.maneuverModifier === 'uturn'
          ? `${distFmt.short} · U-turn`
          : `${distFmt.short}`;

      const icon = L.divIcon({
        className: 'safehaul-map-turn-callout',
        html: buildOnMapTurnMarkerHtml(
          step.maneuverType,
          step.maneuverModifier,
          labelShort,
          offset === 0
        ),
        iconSize: [0, 0],
      });

      L.marker([step.lat, step.lon], { icon, zIndexOffset: 850 })
        .bindTooltip(`${distFmt.short}: ${step.instruction}`, {
          direction: 'top',
          offset: [0, -14],
        })
        .addTo(turnGroup);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnCalloutRenderKey]);

  // Render real Traffic Slowdowns, Construction, Closures, Landslides & NWS Alerts on Demo map
  useEffect(() => {
    const hazardGroup = roadHazardGroupRef.current;
    if (!hazardGroup) return;
    hazardGroup.clearLayers();
    if (!demoAnalysis) return;

    const seenIds = new Set<string>();
    const combined = [
      ...activeRoadAlerts,
      ...(demoAnalysis.roadHazards || []),
      ...activeSlowZones,
    ].filter((hz) => {
      if (seenIds.has(hz.id)) return false;
      seenIds.add(hz.id);
      return true;
    });

    for (const hz of combined) {
      const hex = RISK_COLORS[hz.severity]?.hex || '#F97316';
      const glyph =
        hz.category === 'closure'
          ? '⛔'
          : hz.category === 'landslide'
          ? '⛰️'
          : hz.category === 'construction'
          ? '🚧'
          : hz.category === 'slow_traffic'
          ? '🚦'
          : hz.category === 'weather_warning'
          ? '⛈️'
          : '⚠️';

      const icon = L.divIcon({
        className: 'safehaul-road-hazard-pin',
        html: `<div class="safehaul-counter-rot" style="width:26px;height:26px;border-radius:8px;background:${hex};border:2px solid #ffffff;box-shadow:0 4px 10px rgba(15,23,42,0.38);display:flex;align-items:center;justify-content:center;font-size:13px;">${glyph}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
      });

      L.marker([hz.lat, hz.lon], { icon, zIndexOffset: 700 })
        .bindPopup(
          `<div style="padding:10px 12px;min-width:210px;font-family:'Public Sans',sans-serif;">
            <div style="font-weight:700;font-size:12px;color:${hex};margin-bottom:3px;">${hz.title}</div>
            <div style="font-size:11px;opacity:0.85;margin-bottom:4px;">${hz.detail}</div>
            <div style="font-size:10px;opacity:0.65;font-family:'JetBrains Mono',monospace;">Source: ${hz.source} · Risk: ${hz.severity}</div>
          </div>`
        )
        .addTo(hazardGroup);
    }
  }, [demoAnalysis, activeRoadAlerts, activeSlowZones]);

  // Render Exact Pulsing Hazard Point Marker on Map at the upcoming hazard's exact coordinates
  useEffect(() => {
    const exactLayer = exactHazardLayerRef.current;
    if (!exactLayer) return;
    exactLayer.clearLayers();
    if (!activeHazardBanner) return;

    const hex = RISK_COLORS[activeHazardBanner.level]?.hex || '#EF4444';
    const icon = L.divIcon({
      className: 'safehaul-exact-hazard-marker',
      html: `
        <div style="position:relative;transform:translate(-50%,-135%);display:flex;flex-direction:column;align-items:center;pointer-events:auto;">
          <div class="safehaul-hazard-pulse" style="position:absolute;top:18px;width:44px;height:44px;border-radius:999px;border:3px solid ${hex};background:${hex}29;"></div>
          <div class="safehaul-counter-rot" style="position:relative;z-index:2;background:${hex};color:#ffffff;border:2px solid #ffffff;border-radius:999px;padding:3px 9px;font-family:'Public Sans',sans-serif;font-size:11px;font-weight:800;white-space:nowrap;box-shadow:0 6px 16px rgba(15,23,42,0.45);">
            ⚠ Exact Hazard · Mile ${activeHazardBanner.mileMarker.toFixed(0)}
          </div>
        </div>
      `,
      iconSize: [0, 0],
    });

    L.marker([activeHazardBanner.exactLat, activeHazardBanner.exactLon], {
      icon,
      zIndexOffset: 980,
    })
      .bindPopup(
        `<div style="padding:10px 12px;min-width:210px;font-family:'Public Sans',sans-serif;">
          <div style="font-weight:800;font-size:12px;color:${hex};margin-bottom:3px;">${activeHazardBanner.title}</div>
          <div style="font-size:11px;opacity:0.9;">${activeHazardBanner.detail}</div>
        </div>`
      )
      .addTo(exactLayer);
  }, [activeHazardBanner]);

  // Render & sync Demo Truck marker (smooth 30fps rAF handles motion while driving)
  useEffect(() => {
    const truckGroup = truckGroupRef.current;
    const map = mapRef.current;
    if (!truckGroup || !map) return;

    if (!truckPosition || !activeRoute) {
      truckGroup.clearLayers();
      truckMarkerRef.current = null;
      return;
    }

    const latLng: [number, number] = [truckPosition.lat, truckPosition.lon];
    const hasHazard = Boolean(upcomingHazard);
    const ringColor = hasHazard
      ? RISK_COLORS[upcomingHazard!.checkpoint.risk.level].hex
      : '#38BDF8';

    if (!isDriving) {
      if (is3DView && demoMile > 0) {
        const nextContinuous = accumulateContinuousBearing(
          continuousHeadingRef.current,
          truckPosition.bearingDeg
        );
        continuousHeadingRef.current = nextContinuous;
        setDriveHeadingDeg(nextContinuous);
      } else if (!is3DView || demoMile === 0) {
        continuousHeadingRef.current = null;
        setDriveHeadingDeg(0);
      }
    }

    if (!truckMarkerRef.current) {
      const icon = L.divIcon({
        className: 'safehaul-demo-truck-marker',
        html: `<div class="safehaul-demo-truck-rot" style="width:42px;height:42px;border-radius:999px;background:#0F172A;border:3px solid ${ringColor};box-shadow:0 6px 20px rgba(15,23,42,0.52);display:flex;align-items:center;justify-content:center;transform:rotate(${Math.round(
          truckPosition.bearingDeg
        )}deg);"><svg width="20" height="20" viewBox="0 0 24 24" fill="${ringColor}" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 19 21 12 17 5 21 12 2"/></svg></div>`,
        iconSize: [42, 42],
        iconAnchor: [21, 21],
      });
      truckMarkerRef.current = L.marker(latLng, { icon, zIndexOffset: 1000 })
        .bindTooltip(`Demo Truck · Mile ${demoMile.toFixed(1)}`)
        .addTo(truckGroup);

      if ((isDriving || demoMile > 0) && followTruckRef.current) {
        const aheadCam = projectPointAhead(
          latLng[0],
          latLng[1],
          truckPosition.bearingDeg,
          0.045
        );
        const targetZoom = getDemoCameraZoomForSpeed(speedMultiplier);
        map.invalidateSize({ animate: false });
        map.setView(aheadCam, Math.max(map.getZoom(), targetZoom), { animate: false });
      }
    } else {
      const rotEl = truckMarkerRef.current
        .getElement()
        ?.querySelector('.safehaul-demo-truck-rot') as HTMLElement | null;
      if (rotEl) {
        rotEl.style.borderColor = demoRecovery ? '#F59E0B' : ringColor;
        if (!isDriving) {
          rotEl.style.transform = `rotate(${Math.round(truckPosition.bearingDeg)}deg)`;
        }
      }
      if (!isDriving) {
        truckMarkerRef.current.setTooltipContent(
          `Demo Truck · Mile ${demoMile.toFixed(1)}`
        );
        truckMarkerRef.current.setLatLng(latLng);
        if (demoMile > 0 && followTruckRef.current) {
          const aheadCam = projectPointAhead(
            latLng[0],
            latLng[1],
            truckPosition.bearingDeg,
            0.045
          );
          const targetZoom = getDemoCameraZoomForSpeed(speedMultiplier);
          const curCenter = map.getCenter();
          const movedEnough =
            Math.abs(curCenter.lat - aheadCam[0]) > 0.00004 ||
            Math.abs(curCenter.lng - aheadCam[1]) > 0.00004 ||
            map.getZoom() !== targetZoom;
          if (movedEnough) {
            map.setView(aheadCam, targetZoom, { animate: false });
          }
        }
      }
    }
  }, [truckPosition, activeRoute, demoMile, isDriving, is3DView, upcomingHazard, speedMultiplier, demoRecovery]);

  const handleSimulateWrongTurn = useCallback(async () => {
    if (!activeRoute || !truckPosition || isLoadingRecovery) return;
    primeHazardAudio();
    setDemoError(null);
    setAllClearNotice(null);
    setIsLoadingRecovery(true);

    try {
      const offCoord = projectPointAhead(
        truckPosition.lat,
        truckPosition.lon,
        (truckPosition.bearingDeg + 90) % 360,
        0.35
      );
      const res = await fetch(apiUrl('/api/off-route-recovery'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentLat: offCoord[0],
          currentLon: offCoord[1],
          bearingDeg: truckPosition.bearingDeg,
          routeGeometry: activeRoute.geometry,
          totalMiles: activeRoute.summary.totalMiles,
          snappedMile: demoMile,
        }),
      });
      const plan = (await res.json()) as OffRouteRecoveryPlan & { error?: string };
      if (!res.ok) {
        throw new Error(plan.error || 'Failed to compute wrong-route recovery.');
      }

      const recoveryFastPath = buildFastRoutePath(
        plan.recoveryGeometry,
        plan.recoveryMiles
      );
      const startPos = interpolateFastRoutePath(recoveryFastPath, 0);
      const nextCont = accumulateContinuousBearing(
        continuousHeadingRef.current,
        startPos.bearingDeg
      );
      continuousHeadingRef.current = nextCont;
      setDriveHeadingDeg(nextCont);
      liveRecoveryMileRef.current = 0;

      if (truckMarkerRef.current) {
        truckMarkerRef.current.setLatLng([startPos.lat, startPos.lon]);
        const rotEl = truckMarkerRef.current
          .getElement()
          ?.querySelector('.safehaul-demo-truck-rot') as HTMLElement | null;
        if (rotEl) {
          rotEl.style.borderColor = '#F59E0B';
          rotEl.style.transform = `rotate(${Math.round(startPos.bearingDeg)}deg)`;
        }
      }
      if (mapWrapRef.current) {
        mapWrapRef.current.style.transform = `perspective(2000px) rotateX(47deg) scale(1.32) rotateZ(${-nextCont.toFixed(
          2
        )}deg)`;
      }
      if (mapRef.current) {
        const aheadCam = projectPointAhead(
          startPos.lat,
          startPos.lon,
          startPos.bearingDeg,
          0.045
        );
        const targetZoom = getDemoCameraZoomForSpeed(speedMultiplier);
        mapRef.current.stop();
        mapRef.current.setView(aheadCam, targetZoom, { animate: false });
      }

      setDemoRecovery({
        ...plan,
        recoveryFastPath,
        recoveryMile: 0,
      });
      setIs3DView(true);
      setFollowTruck(true);
      setIsDriving(true);

      if (hazardBeepEnabled) {
        const started = startContinuousHazardAlarm('OffRoute');
        setIsAlarmRinging(started);
      }

      setAlertEvents((prev) => [
        {
          id: `wrong-turn-${Date.now()}`,
          checkpointId: 'off-route',
          mileMarker: Number(demoMile.toFixed(1)),
          level: 'High',
          reason: `${plan.headline}: ${plan.detail}`,
          beeped: hazardBeepEnabled,
          recordedAt: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        },
        ...prev,
      ]);
    } catch (err) {
      setDemoError(
        err instanceof Error ? err.message : 'Unable to test wrong-route recovery.'
      );
    } finally {
      setIsLoadingRecovery(false);
    }
  }, [activeRoute, truckPosition, demoMile, hazardBeepEnabled, isLoadingRecovery, speedMultiplier]);

  const handleToggleDrive = () => {
    if (!activeRoute || isScanningHazards || isLoadingRoute) return;
    primeHazardAudio();
    void requestBrowserNotificationPermission();
    if (demoMile >= totalMiles - 0.15) {
      setDemoMile(0);
      setDemoRecovery(null);
      liveRecoveryMileRef.current = 0;
      setAlertEvents([]);
      triggeredEventKeysRef.current.clear();
      acknowledgedAlarmKeyRef.current = '';
      hadActiveHazardRef.current = false;
      setAllClearNotice(null);
    }
    const startingDrive = !isDriving;
    setIsDriving(startingDrive);
    if (!startingDrive) {
      setLiveSpeedMph(0);
      stopContinuousHazardAlarm();
      setIsAlarmRinging(false);
    } else {
      liveSpeedRef.current = currentDynamicSpeed.targetMph;
      setLiveSpeedMph(currentDynamicSpeed.targetMph);
      setIs3DView(true);
      setFollowTruck(true);
      setShowWeatherPeek(false);
      if (mapRef.current && truckPosition) {
        const nextContinuous = accumulateContinuousBearing(
          continuousHeadingRef.current,
          truckPosition.bearingDeg
        );
        continuousHeadingRef.current = nextContinuous;
        setDriveHeadingDeg(nextContinuous);
        const targetZoom = getDemoCameraZoomForSpeed(speedMultiplier);
        const snapCamera = () => {
          if (!mapRef.current || !followTruckRef.current) return;
          const aheadCam = projectPointAhead(
            truckPosition.lat,
            truckPosition.lon,
            truckPosition.bearingDeg,
            0.045
          );
          mapRef.current.stop();
          mapRef.current.invalidateSize({ animate: false });
          mapRef.current.setView(aheadCam, targetZoom, { animate: false });
        };
        snapCamera();
        requestAnimationFrame(snapCamera);
      }
    }
  };

  const handleToggleTrafficJamTest = useCallback(() => {
    if (!activeRoute) return;
    if (simSlowZones.length > 0) {
      setSimSlowZones([]);
      return;
    }
    const baseMile = demoMile;
    const z1Start = Number(Math.min(totalMiles - 0.8, baseMile + 0.15).toFixed(2));
    const z1End = Number(Math.min(totalMiles - 0.4, z1Start + 0.75).toFixed(2));
    const z2Start = Number(Math.min(totalMiles - 0.35, z1End + 0.25).toFixed(2));
    const z2End = Number(Math.min(totalMiles - 0.1, z2Start + 0.95).toFixed(2));
    const p1 = interpolateRoutePositionAtMile(activeRoute.geometry, totalMiles, z1Start);
    const p2 = interpolateRoutePositionAtMile(activeRoute.geometry, totalMiles, z2Start);

    setSimSlowZones([
      {
        id: `sim-yellow-${Date.now()}`,
        category: 'slow_traffic',
        severity: 'Moderate',
        title: 'Low Traffic Slowdown (~24 mph)',
        detail: `Congestion detected Mile ${z1Start.toFixed(1)}–${z1End.toFixed(1)}`,
        lat: p1.lat,
        lon: p1.lon,
        mileMarker: z1Start,
        startMile: z1Start,
        endMile: z1End,
        speedMph: 24,
        source: 'OSRM',
      },
      {
        id: `sim-red-${Date.now()}`,
        category: 'slow_traffic',
        severity: 'High',
        title: 'Heavy Traffic Jam (~11 mph)',
        detail: `Heavy bottleneck Mile ${z2Start.toFixed(1)}–${z2End.toFixed(1)}`,
        lat: p2.lat,
        lon: p2.lon,
        mileMarker: z2Start,
        startMile: z2Start,
        endMile: z2End,
        speedMph: 11,
        source: 'OSRM',
      },
    ]);
  }, [activeRoute, simSlowZones.length, demoMile, totalMiles]);

  const handleToggleRoadClosureTest = useCallback(() => {
    if (!activeRoute) return;
    primeHazardAudio();
    if (simRoadClosures.length > 0) {
      setSimRoadClosures([]);
      stopContinuousHazardAlarm();
      setIsAlarmRinging(false);
      return;
    }
    setDismissedRoadHazardIds([]);
    const curMile = liveDemoMileRef.current || demoMile;
    const hzMile = Number(Math.min(totalMiles - 0.4, curMile + 2.2).toFixed(2));
    const pos = interpolateRoutePositionAtMile(activeRoute.geometry, totalMiles, hzMile);
    setSimRoadClosures([
      {
        id: `sim-landslide-${Date.now()}`,
        category: 'landslide',
        severity: 'No Travel',
        title: 'Road Closed — Landslide & Roadwork Ahead',
        detail: `Highway blocked by landslide at Mile ${hzMile.toFixed(
          1
        )}.`,
        lat: pos.lat,
        lon: pos.lon,
        mileMarker: hzMile,
        startMile: Math.max(0, hzMile - 0.2),
        endMile: Math.min(totalMiles, hzMile + 0.5),
        source: 'OpenStreetMap',
      },
    ]);
  }, [activeRoute, simRoadClosures.length, totalMiles, demoMile]);

  const handleKeepCurrentRouteForHazard = useCallback((hazardId: string) => {
    setDismissedRoadHazardIds((prev) =>
      prev.includes(hazardId) ? prev : [...prev, hazardId]
    );
    stopContinuousHazardAlarm();
    setIsAlarmRinging(false);
  }, []);

  const handleTakeDemoDetour = useCallback(
    async (hazard: RoadHazardItem) => {
      if (!demoAnalysis || !truckPosition || isDetourLoading) return;
      setIsDetourLoading(true);
      setDemoError(null);
      try {
        const res = await fetch(apiUrl('/api/avoid-hazard-reroute'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            originLat: truckPosition.lat,
            originLon: truckPosition.lon,
            destinationLat: demoAnalysis.destination.lat,
            destinationLon: demoAnalysis.destination.lon,
            hazardLat: hazard.lat,
            hazardLon: hazard.lon,
            loadWeightLbs,
            checkpointIntervalMiles: plannerCheckpointInterval,
          }),
        });
        const data = (await res.json()) as {
          detourRoute?: AnalyzedRoute;
          error?: string;
        };
        if (!res.ok || !data.detourRoute) {
          throw new Error(data.error || 'Unable to compute safe & short detour.');
        }

        const detour = data.detourRoute;
        setSimRoadClosures([]);
        setSimSlowZones([]);
        stopContinuousHazardAlarm();
        setIsAlarmRinging(false);
        acknowledgedAlarmKeyRef.current = '';
        setDemoAnalysis((prev) => {
          if (!prev) return prev;
          const baseRoutes = prev.routes.filter((r) => !r.id.startsWith('detour-route'));
          return {
            ...prev,
            routes: [detour, ...baseRoutes],
            recommendedRouteId: detour.id,
          };
        });
        liveDemoMileRef.current = 0;
        setDemoMile(0);
        setSelectedRouteId(detour.id);
        setFollowTruck(true);
        setAllClearNotice(
          `Safe & Short Detour active via ${detour.name} (${detour.summary.totalMiles.toFixed(
            1
          )} mi) — Hazard avoided!`
        );
        if (hazardBeepEnabled) {
          playAllClearChime();
        }
        setAlertEvents((prev) => [
          {
            id: `detour-${detour.id}-${Date.now()}`,
            checkpointId: 'safe-detour',
            mileMarker: 0,
            level: detour.summary.maxRiskLevel,
            reason: `Switched onto ${detour.name} (${detour.summary.totalMiles.toFixed(
              1
            )} mi) to bypass ${hazard.title}.`,
            beeped: hazardBeepEnabled,
            recordedAt: new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }),
          },
          ...prev,
        ]);
      } catch (err) {
        setDemoError(
          err instanceof Error ? err.message : 'Unable to calculate safe detour.'
        );
      } finally {
        setIsDetourLoading(false);
      }
    },
    [
      demoAnalysis,
      truckPosition,
      isDetourLoading,
      loadWeightLbs,
      plannerCheckpointInterval,
      hazardBeepEnabled,
    ]
  );

  const handleResetDemo = () => {
    stopContinuousHazardAlarm();
    setIsAlarmRinging(false);
    setAllClearNotice(null);
    setIsDriving(false);
    setDemoMile(0);
    setLiveSpeedMph(0);
    liveSpeedRef.current = DEMO_CRUISE_MPH;
    setSimSlowZones([]);
    setSimRoadClosures([]);
    setDemoRecovery(null);
    liveRecoveryMileRef.current = 0;
    setAlertEvents([]);
    setAlertDismissedKey(null);
    triggeredEventKeysRef.current.clear();
    acknowledgedAlarmKeyRef.current = '';
    hadActiveHazardRef.current = false;
    continuousHeadingRef.current = null;
    setDriveHeadingDeg(0);
    if (mapRef.current && demoAnalysis) {
      mapRef.current.fitBounds(
        L.latLngBounds(demoAnalysis.bounds[0], demoAnalysis.bounds[1]),
        { paddingTopLeft: [30, 70], paddingBottomRight: [30, 80] }
      );
    }
  };

  return (
    <main className="flex-1 flex flex-col lg:flex-row min-h-0">
      {/* Left Control Panel */}
      <aside className="w-full lg:w-[410px] shrink-0 bg-white dark:bg-slate-900 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 flex flex-col lg:h-full overflow-y-auto p-3.5 space-y-2.5">
        <div className="space-y-0.5">
          <div className="flex items-center justify-between gap-2">
            <h1 className="font-display text-sm sm:text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <Truck className="w-4 h-4 text-amber-500" aria-hidden="true" />
              Demo Truck Auto-Drive &amp; Real Hazard Test
            </h1>
            <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[10px] font-bold uppercase tracking-wide shrink-0">
              Real Weather
            </span>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-400">
            Drives 1 simulated truck along any real OSRM highway route and triggers live Open-Meteo weather hazard alerts, status colors, and beeps.
          </p>
        </div>

        {/* Real Hazardous Route Finder */}
        <div className="rounded-xl border border-amber-300 dark:border-amber-700/70 bg-amber-50/70 dark:bg-amber-950/30 p-2.5 space-y-2">
          <button
            type="button"
            data-testid="find-dangerous-route-btn"
            disabled={isScanningHazards || isLoadingRoute}
            onClick={handleFindRealDangerousRoute}
            className="w-full py-2 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer"
          >
            {isScanningHazards ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                Scanning 10 US Corridors via Open-Meteo...
              </>
            ) : (
              <>
                <Radar className="w-4 h-4" aria-hidden="true" />
                Find Real Dangerous Route (Live Weather Scan)
              </>
            )}
          </button>

          {activeScanNote && (
            <p className="text-[11px] font-medium text-amber-950 dark:text-amber-200 leading-snug">
              {activeScanNote}
            </p>
          )}

          {scannedCorridors.length > 0 && (
            <div className="space-y-1 pt-0.5">
              <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Top Scanned Corridors (Click any to test):
              </div>
              <div className="max-h-28 overflow-y-auto space-y-1 pr-0.5">
                {scannedCorridors.slice(0, 5).map((c) => {
                  const hex = RISK_COLORS[c.peakRiskLevel].hex;
                  const isCurrent =
                    fromLoc.label === c.origin.label &&
                    toLoc.label === c.destination.label;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => void handleLoadCandidateCorridor(c)}
                      className={`w-full text-left px-2.5 py-2 rounded-lg border text-[11px] transition-colors cursor-pointer ${
                        isCurrent
                          ? 'bg-white dark:bg-slate-800 border-amber-500 shadow-xs'
                          : 'bg-white/80 dark:bg-slate-900/70 border-slate-200 dark:border-slate-700 hover:border-amber-400'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white truncate">
                          {c.label}
                        </span>
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] font-bold text-white shrink-0"
                          style={{ backgroundColor: hex }}
                        >
                          {c.peakRiskLevel}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-600 dark:text-slate-400 font-mono mt-0.5">
                        Wind {c.peakWindMph} mph · Rain {c.peakRainInHr} in/h · Snow{' '}
                        {c.peakSnowInHr} in/h · +{c.peakInHours}h
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Custom Route / Sync From Map */}
        <form
          onSubmit={handleLoadCustomLocations}
          className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              Any Route Locations
            </span>
            {(plannerAnalysis ||
              (plannerOrigin.label.trim() && plannerDestination.label.trim())) && (
              <button
                type="button"
                onClick={handleLoadPlannerRoute}
                className="text-[11px] font-semibold text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
              >
                Use Selected Map Route
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2">
            <div className="relative">
              <MapPin
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5"
                aria-hidden="true"
              />
              <input
                type="text"
                value={fromLoc.label}
                onFocus={() => setActiveSuggestField('from')}
                onBlur={() => setTimeout(() => setActiveSuggestField((f) => (f === 'from' ? null : f)), 180)}
                onChange={(e) => {
                  setActiveSuggestField('from');
                  setFromLoc({ label: e.target.value });
                }}
                placeholder="From city, town, or coordinates"
                aria-label="Demo route From location"
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
              />
              {activeSuggestField === 'from' && fromSuggestions.length > 0 && (
                <ul className="absolute z-40 mt-1 w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg max-h-40 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-700">
                  {fromSuggestions.map((hit, idx) => (
                    <li key={`demo-from-${hit.lat}-${hit.lon}-${idx}`}>
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setFromLoc(hit);
                          setFromSuggestions([]);
                          setActiveSuggestField(null);
                        }}
                        className="w-full text-left px-2.5 py-1.5 text-[11px] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                      >
                        {hit.label}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="relative">
              <MapPin
                className="w-3.5 h-3.5 text-sky-500 absolute left-2.5 top-2.5"
                aria-hidden="true"
              />
              <input
                type="text"
                value={toLoc.label}
                onFocus={() => setActiveSuggestField('to')}
                onBlur={() => setTimeout(() => setActiveSuggestField((f) => (f === 'to' ? null : f)), 180)}
                onChange={(e) => {
                  setActiveSuggestField('to');
                  setToLoc({ label: e.target.value });
                }}
                placeholder="To city, town, or coordinates"
                aria-label="Demo route To location"
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white"
              />
              {activeSuggestField === 'to' && toSuggestions.length > 0 && (
                <ul className="absolute z-40 mt-1 w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg max-h-40 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-700">
                  {toSuggestions.map((hit, idx) => (
                    <li key={`demo-to-${hit.lat}-${hit.lon}-${idx}`}>
                      <button
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setToLoc(hit);
                          setToSuggestions([]);
                          setActiveSuggestField(null);
                        }}
                        className="w-full text-left px-2.5 py-1.5 text-[11px] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                      >
                        {hit.label}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Load Weight for Weight-Adjusted Wind Risk Testing */}
          <div className="space-y-1.5 pt-0.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-slate-700 dark:text-slate-300">
                Truck Load Weight
              </span>
              <span className="font-mono font-bold text-slate-900 dark:text-white">
                {loadWeightLbs.toLocaleString()} lbs
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {WEIGHT_PRESETS.map((p) => (
                <button
                  key={p.lbs}
                  type="button"
                  data-testid={`demo-weight-${p.lbs}`}
                  onClick={() => handleChangeDemoWeight(p.lbs)}
                  className={`py-1 px-1 rounded text-[10px] font-semibold border cursor-pointer ${
                    loadWeightLbs === p.lbs
                      ? 'bg-sky-600 border-sky-600 text-white'
                      : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoadingRoute || isScanningHazards}
            className="w-full py-2 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            {isLoadingRoute ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                Loading Real Route &amp; Weather...
              </>
            ) : (
              <>
                <Navigation className="w-3.5 h-3.5" aria-hidden="true" />
                Load Selected Route
              </>
            )}
          </button>
        </form>

        {demoError && (
          <div
            role="alert"
            className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-950/60 dark:border-red-800 p-2.5 text-xs text-red-800 dark:text-red-200"
          >
            {demoError}
          </div>
        )}

        {/* Route Selector & Auto-Drive Controls */}
        {demoAnalysis && activeRoute && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-3 shadow-xs">
            {/* Switch between the 3 OSRM routes */}
            <div className="flex flex-wrap gap-1.5">
              {demoAnalysis.routes.map((r) => {
                const isSel = r.id === activeRoute.id;
                const hex = RISK_COLORS[r.summary.maxRiskLevel].hex;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => handleSwitchDemoRoute(r.id, isDriving || demoMile > 0)}
                    className={`flex-1 min-w-[92px] px-2 py-1.5 rounded-lg border text-[11px] font-semibold flex items-center justify-between gap-1 cursor-pointer whitespace-nowrap ${
                      isSel
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-900 dark:text-blue-200'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <span>{r.name}</span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-bold text-white"
                      style={{ backgroundColor: hex }}
                    >
                      {r.summary.maxRiskLevel}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Play / Pause & Reset */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="demo-autodrive-toggle"
                disabled={isScanningHazards || isLoadingRoute}
                onClick={handleToggleDrive}
                className={`flex-1 py-2.5 px-3 rounded-lg text-xs font-bold text-white inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-60 cursor-pointer ${
                  isDriving
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {isDriving ? (
                  <>
                    <Pause className="w-4 h-4" aria-hidden="true" />
                    Pause Auto-Drive
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4" aria-hidden="true" />
                    {demoMile > 0 && demoMile < totalMiles - 0.1
                      ? 'Resume Auto-Drive'
                      : 'Start Auto-Drive'}
                  </>
                )}
              </button>

              <button
                type="button"
                data-testid="demo-reset-btn"
                onClick={handleResetDemo}
                aria-label="Reset Demo Truck to Mile 0"
                className="px-3 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                Reset
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="demo-traffic-jam-btn"
                disabled={isScanningHazards || isLoadingRoute}
                onClick={handleToggleTrafficJamTest}
                className={`py-2 px-2.5 rounded-lg border text-[11px] font-bold inline-flex items-center justify-center gap-1 cursor-pointer ${
                  simSlowZones.length > 0
                    ? 'border-red-500 bg-red-600 text-white'
                    : 'border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 hover:bg-amber-100'
                }`}
              >
                {simSlowZones.length > 0 ? 'Clear Traffic Jam' : 'Test Traffic Jam (Red/Yellow)'}
              </button>

              <button
                type="button"
                data-testid="demo-road-closure-btn"
                disabled={isScanningHazards || isLoadingRoute}
                onClick={handleToggleRoadClosureTest}
                className={`py-2 px-2.5 rounded-lg border text-[11px] font-bold inline-flex items-center justify-center gap-1 cursor-pointer ${
                  simRoadClosures.length > 0
                    ? 'border-rose-600 bg-rose-700 text-white'
                    : 'border-rose-400 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200 hover:bg-rose-100'
                }`}
              >
                {simRoadClosures.length > 0 ? 'Clear Closure' : 'Test Landslide / Closure'}
              </button>
            </div>

            <button
              type="button"
              data-testid="demo-wrong-turn-btn"
              disabled={isLoadingRecovery || isScanningHazards || isLoadingRoute || Boolean(demoRecovery)}
              onClick={() => void handleSimulateWrongTurn()}
              className="w-full py-2 px-3 rounded-lg border border-orange-400 dark:border-orange-700 bg-orange-50 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-950/70 disabled:opacity-60 text-orange-900 dark:text-orange-200 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isLoadingRecovery ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  Finding Short Road / U-Turn Back...
                </>
              ) : demoRecovery ? (
                <>
                  <AlertTriangle className="w-3.5 h-3.5 text-orange-500" aria-hidden="true" />
                  Recovering ({demoRecovery.mode === 'uturn' ? 'U-Turn' : 'Short Cut'})...
                </>
              ) : (
                <>
                  <RotateCcw className="w-3.5 h-3.5 text-orange-600" aria-hidden="true" />
                  Test Wrong Turn (Auto Return / U-Turn)
                </>
              )}
            </button>

            {/* Speed Multiplier */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                Drive Speed:
              </span>
              <div className="flex items-center gap-1">
                {DEMO_SPEED_MULTIPLIERS.map((mult) => (
                  <button
                    key={mult}
                    type="button"
                    onClick={() => setSpeedMultiplier(mult)}
                    className={`px-2 py-1 rounded text-[11px] font-mono font-bold border cursor-pointer ${
                      speedMultiplier === mult
                        ? 'bg-slate-900 dark:bg-sky-600 border-slate-900 dark:border-sky-500 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {mult}x
                  </button>
                ))}
              </div>
            </div>

            {/* Interactive Route Mile Scrubber */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                <span className="text-slate-600 dark:text-slate-400">
                  Progress: <strong>{demoMile.toFixed(1)} mi</strong> (
                  {milesToKm(demoMile).toFixed(0)} km)
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  Total {totalMiles.toFixed(1)} mi
                </span>
              </div>
              <input
                type="range"
                data-testid="demo-mile-slider"
                min={0}
                max={Math.max(1, totalMiles)}
                step={0.1}
                value={demoMile}
                onChange={(e) => {
                  const nextM = Number(e.target.value);
                  liveDemoMileRef.current = nextM;
                  setDemoMile(nextM);
                }}
                aria-label="Demo truck position along route miles"
                className="w-full accent-blue-600 cursor-pointer h-1.5"
              />
            </div>
          </div>
        )}

        {/* Live Alert Event Log */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-amber-500" aria-hidden="true" />
              Live Alert Event Log ({alertEvents.length})
            </span>
            <button
              type="button"
              onClick={() => {
                primeHazardAudio();
                playHazardBeep(
                  safetyBoxStatus.level === 'Low'
                    ? 'Moderate'
                    : (safetyBoxStatus.level as HazardBeepSeverity)
                );
              }}
              className="text-[11px] font-semibold text-sky-600 dark:text-sky-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
              Test Beep
            </button>
          </div>

          <div
            data-testid="demo-alert-log"
            className="max-h-48 overflow-y-auto space-y-1.5"
          >
            {alertEvents.length === 0 ? (
              <div className="px-2.5 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
                <span>
                  {demoAnalysis
                    ? 'No hazard alerts fired yet. Start Auto-Drive or scrub ahead to test weather alerts.'
                    : 'Click "Find Real Dangerous Route" or load any route to begin.'}
                </span>
              </div>
            ) : (
              alertEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="px-2.5 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px] space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-slate-900 dark:text-white">
                      Mile {ev.mileMarker.toFixed(1)} · {ev.recordedAt}
                    </span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-bold text-white"
                      style={{ backgroundColor: RISK_COLORS[ev.level].hex }}
                    >
                      {ev.level}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300 leading-snug">
                    {ev.reason}{' '}
                    <span className="text-amber-600 dark:text-amber-400 font-semibold">
                      ({ev.beeped ? 'Beep Fired' : 'Beep Muted'})
                    </span>
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </aside>

      {/* Right Interactive Demo Map (Clean Car/Truck Drive Mode + Heading-Up Auto-Rotation) */}
      <section
        aria-label="Demo truck live auto-drive map"
        data-map-mode={mapIsNight ? 'night' : 'day'}
        data-map-perspective={is3DView && (isDriving || demoMile > 0) ? '3d' : '2d'}
        data-drive-heading={
          is3DView && (isDriving || demoMile > 0) ? Math.round(driveHeadingDeg) : 0
        }
        data-alarm-ringing={isAlarmRinging ? 'true' : 'false'}
        className={`relative flex-1 min-h-[480px] lg:min-h-0 bg-slate-200 dark:bg-slate-900 overflow-hidden ${
          isDriving ? 'order-first lg:order-none' : ''
        }`}
      >
        <div className="absolute inset-0 overflow-hidden z-0 isolation-auto">
          <div
            ref={mapWrapRef}
            className={`safehaul-map-3d-wrap ${
              is3DView && (isDriving || demoMile > 0) ? 'safehaul-map-3d-active' : ''
            } ${isDriving && is3DView ? 'safehaul-driving-smooth' : ''}`}
            style={
              is3DView && !isDriving && demoMile > 0
                ? ({
                    '--map-rot': `${-driveHeadingDeg.toFixed(2)}deg`,
                    '--map-counter-rot': `${driveHeadingDeg.toFixed(2)}deg`,
                  } as React.CSSProperties)
                : undefined
            }
          >
            <div
              ref={mapContainerRef}
              data-testid="demo-leaflet-map"
              className="w-full h-full min-h-[480px]"
            />
          </div>
        </div>

        {/* CLEAN GOOGLE-MAPS DRIVE HUD: Turn Card (only when turning/paused) + Hazard Alert + All-Clear + Arrived */}
        {demoAnalysis && activeRoute && remainingMetrics && (
          <div
            data-testid="demo-nav-hud"
            className="absolute top-3 left-14 right-3 sm:right-auto sm:max-w-[400px] z-[401] space-y-2 pointer-events-none"
          >
            {/* Arrived at Destination Card */}
            {hasArrived && (
              <div
                role="status"
                data-testid="demo-arrived-banner"
                className="pointer-events-auto rounded-xl bg-emerald-800/95 text-white border-2 border-emerald-300 shadow-2xl p-4 space-y-2.5"
              >
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-white text-emerald-700 flex items-center justify-center shrink-0">
                    <Flag className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold uppercase tracking-wider text-emerald-200">
                      Destination Reached
                    </div>
                    <div className="font-display text-base font-extrabold text-white truncate">
                      Arrived at {demoAnalysis.destination.label}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleResetDemo}
                  className="w-full py-2 rounded-lg bg-white text-emerald-900 font-bold text-xs hover:bg-emerald-50 cursor-pointer"
                >
                  Reset Demo Truck
                </button>
              </div>
            )}

            {/* Hazard Alert Card: ONLY appears when a real hazard is active (+ Stop Alarm + Switch to Safest Route) */}
            {activeHazardBanner &&
              !hasArrived &&
              (!(upcomingRoadHazard || demoRecovery) ||
                activeHazardBanner.level === 'Severe' ||
                activeHazardBanner.level === 'No Travel') && (
              <div
                role="alert"
                data-testid="demo-hazard-banner"
                className={`pointer-events-auto px-3.5 py-3 rounded-xl border-2 shadow-2xl space-y-2 text-xs ${
                  activeHazardBanner.level === 'No Travel' ||
                  activeHazardBanner.level === 'Severe'
                    ? 'bg-red-950/95 border-red-400 text-red-50'
                    : activeHazardBanner.level === 'Moderate'
                    ? 'bg-amber-950/95 border-amber-400 text-amber-50'
                    : 'bg-orange-950/95 border-orange-400 text-orange-50'
                }`}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-extrabold uppercase tracking-wide text-[11px] text-white">
                      {activeHazardBanner.level === 'Moderate'
                        ? 'WEATHER CAUTION'
                        : 'DANGER AHEAD'}{' '}
                      · {activeHazardBanner.title}
                    </div>
                    <p className="text-[11px] text-slate-100 leading-snug mt-0.5">
                      {activeHazardBanner.detail}
                    </p>
                    <p className="text-[10px] font-mono text-amber-200/90 mt-0.5">
                      Exact Point: {activeHazardBanner.exactLat.toFixed(4)},{' '}
                      {activeHazardBanner.exactLon.toFixed(4)}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {isAlarmRinging && (
                    <button
                      type="button"
                      data-testid="demo-stop-alarm-btn"
                      onClick={handleStopDemoAlarm}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-[11px] inline-flex items-center gap-1.5 shadow-sm cursor-pointer animate-pulse"
                    >
                      <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
                      Stop Alarm
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="demo-locate-hazard-btn"
                    onClick={() => {
                      setFollowTruck(false);
                      mapRef.current?.setView(
                        [activeHazardBanner.exactLat, activeHazardBanner.exactLon],
                        14,
                        { animate: true }
                      );
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-white/25 text-white font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
                    Locate Hazard
                  </button>

                  {saferAlternative && (
                    <button
                      type="button"
                      data-testid="demo-switch-safest-btn"
                      onClick={() =>
                        handleSwitchDemoRoute(saferAlternative.route.id, true)
                      }
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
                    >
                      <Route className="w-3.5 h-3.5" aria-hidden="true" />
                      Switch to {saferAlternative.route.name} (
                      {saferAlternative.saferMaxLevel})
                    </button>
                  )}

                  {!isAlarmRinging && (
                    <button
                      type="button"
                      onClick={() => setAlertDismissedKey(activeHazardBanner.key)}
                      className="text-[11px] font-semibold text-slate-200 hover:text-white underline cursor-pointer"
                    >
                      Dismiss
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* All Clear Notification Card when Hazard Passes or Driver Switches to Safe Corridor */}
            {allClearNotice && !activeHazardBanner && (
              <div
                role="status"
                data-testid="demo-all-clear-banner"
                className="pointer-events-auto px-3.5 py-2.5 rounded-xl bg-emerald-900/95 border border-emerald-400 text-emerald-50 shadow-xl flex items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <CheckCircle2
                    className="w-4 h-4 text-emerald-300 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="font-bold">{allClearNotice}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setAllClearNotice(null)}
                  className="text-[11px] font-semibold text-emerald-200 hover:text-white underline shrink-0 cursor-pointer"
                >
                  OK
                </button>
              </div>
            )}

            {/* Wrong-Route Alert & Auto Short-Cut / U-Turn Recovery Card */}
            {demoRecovery && !hasArrived && (
              <div
                role="alert"
                data-testid="demo-wrong-route-banner"
                className="pointer-events-auto px-3.5 py-3 rounded-xl border-2 border-orange-400 bg-orange-950/95 text-orange-50 shadow-2xl space-y-2 text-xs"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-extrabold uppercase tracking-wide text-[11px] text-white">
                      {demoRecovery.headline}
                    </div>
                    <p className="text-[11px] text-orange-100 leading-snug mt-0.5">
                      {demoRecovery.detail}
                    </p>
                    <p className="text-[10px] font-mono text-amber-200 mt-0.5">
                      Recovery: {Math.max(0.1, demoRecovery.recoveryMiles - demoRecovery.recoveryMile).toFixed(1)} mi · Rejoins Mile {demoRecovery.rejoinMile.toFixed(1)}
                    </p>
                  </div>
                </div>
                {isAlarmRinging && (
                  <button
                    type="button"
                    data-testid="demo-stop-wrong-alarm-btn"
                    onClick={handleStopDemoAlarm}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-[11px] inline-flex items-center gap-1.5 shadow-sm cursor-pointer animate-pulse"
                  >
                    <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
                    Stop Alarm
                  </button>
                )}
              </div>
            )}

            {/* Advance Road Closure / Construction / Landslide Banner with Optional Alternate Safe Route */}
            {upcomingRoadHazard && !hasArrived && (
              <div
                role="alert"
                data-testid="demo-road-closure-banner"
                className="pointer-events-auto px-3.5 py-3 rounded-xl border-2 border-rose-400 bg-red-950/95 text-red-50 shadow-2xl space-y-2 text-xs"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <ShieldAlert className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-extrabold uppercase tracking-wide text-[11px] text-white">
                      ROAD ISSUE / CLOSURE AHEAD · {upcomingRoadHazard.milesAhead.toFixed(1)} mi ({milesToKm(upcomingRoadHazard.milesAhead).toFixed(1)} km)
                    </div>
                    <p className="font-bold text-[11px] text-rose-100 mt-0.5">
                      {upcomingRoadHazard.hazard.title}
                    </p>
                    <p className="text-[11px] text-red-100/90 leading-snug mt-0.5">
                      {upcomingRoadHazard.hazard.detail}
                    </p>
                    <p className="text-[11px] font-semibold text-amber-200 leading-snug mt-0.5">
                      Aage rasta band hai ya road issue hai — aap safe alternate rasta select kar saktay hain, baqi aap ki marzi hai.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {isAlarmRinging && (
                    <button
                      type="button"
                      data-testid="demo-stop-closure-alarm-btn"
                      onClick={handleStopDemoAlarm}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-[11px] inline-flex items-center gap-1.5 shadow-sm cursor-pointer animate-pulse"
                    >
                      <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
                      Stop Alarm
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="demo-take-detour-btn"
                    disabled={isDetourLoading}
                    onClick={() => void handleTakeDemoDetour(upcomingRoadHazard.hazard)}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-bold text-[11px] inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
                  >
                    <Route className="w-3.5 h-3.5" aria-hidden="true" />
                    {isDetourLoading ? 'Calculating Detour...' : 'Select Alternate Safe Route'}
                  </button>
                  <button
                    type="button"
                    data-testid="demo-keep-route-btn"
                    onClick={() =>
                      handleKeepCurrentRouteForHazard(upcomingRoadHazard.hazard.id)
                    }
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-white/25 text-slate-100 font-semibold text-[11px] cursor-pointer"
                  >
                    Keep Current Route
                  </button>
                </div>
              </div>
            )}

            {/* Turn Card with advance forward km + upcoming Left/Right/U-turn */}
            {!hasArrived &&
              (showExpandedTurnCard ? (
                <div className="pointer-events-auto rounded-xl bg-emerald-700/95 text-white px-3.5 py-2.5 shadow-xl border border-emerald-500/70 space-y-1.5">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-lg bg-white/15 border border-white/25 text-white flex items-center justify-center shrink-0">
                      <ManeuverGlyph
                        maneuverType={currentStepInfo?.step.maneuverType}
                        maneuverModifier={currentStepInfo?.step.maneuverModifier}
                        className="w-6 h-6"
                      />
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-extrabold font-mono text-white tracking-tight">
                          {guidanceCopy.primaryDistanceLabel}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-emerald-100 whitespace-nowrap">
                          Step {(currentStepInfo?.index ?? 0) + 1}/
                          {currentStepInfo?.total ?? 1}
                        </span>
                      </div>
                      <p className="font-display text-sm font-bold text-white leading-snug mt-0.5">
                        {guidanceCopy.primaryInstruction}
                      </p>
                    </div>
                  </div>

                  {currentStepInfo?.thenStep && (
                    <div className="flex items-center gap-1.5 pt-1.5 border-t border-emerald-600/80 text-[11px] text-emerald-50 min-w-0">
                      <span className="font-bold uppercase text-emerald-200 shrink-0">
                        Then
                      </span>
                      <ManeuverGlyph
                        maneuverType={currentStepInfo.thenStep.maneuverType}
                        maneuverModifier={currentStepInfo.thenStep.maneuverModifier}
                        className="w-3.5 h-3.5 shrink-0"
                      />
                      <span className="truncate font-medium">
                        {currentStepInfo.thenStep.instruction}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setExpandStraightCard(true)}
                  className="pointer-events-auto inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-700/95 hover:bg-emerald-700 text-white text-xs font-bold shadow-lg border border-emerald-400/60 cursor-pointer"
                >
                  <ManeuverGlyph
                    maneuverType={currentStepInfo?.step.maneuverType}
                    maneuverModifier={currentStepInfo?.step.maneuverModifier}
                    className="w-4 h-4 shrink-0"
                  />
                  <span className="font-mono whitespace-nowrap">
                    {guidanceCopy.primaryDistanceLabel}
                  </span>
                  <span className="truncate max-w-[230px] font-medium text-emerald-100">
                    {guidanceCopy.primaryInstruction}
                  </span>
                </button>
              ))}
          </div>
        )}

        {/* Top-Right: Compact Live Weather Performance Box (Always Live for Wind/Rain/Snow + Load) */}
        <div className="hidden md:flex absolute top-3 right-3 z-[400] flex-col items-end gap-2 max-w-[330px]">
          <div className="flex items-center gap-1.5">
            {demoAnalysis && (
              <button
                type="button"
                onClick={() => setShowWeatherPeek((v) => !v)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-slate-900/90 text-white border border-slate-700 shadow-md text-[11px] font-semibold cursor-pointer"
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={{
                    backgroundColor:
                      RISK_COLORS[liveWeatherTelemetry?.risk.level ?? safetyBoxStatus.level].hex,
                  }}
                />
                <span>{liveWeatherTelemetry?.risk.level ?? safetyBoxStatus.level}</span>
                <span className="font-mono text-slate-300">
                  {(liveWeatherTelemetry?.windMph ?? activeWeatherCp?.weather.windMph ?? 0).toFixed(0)} mph
                </span>
              </button>
            )}
            <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 rounded-full px-2.5 py-1.5 shadow-sm flex items-center gap-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300">
              {mapIsNight ? (
                <Moon className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
              ) : (
                <Sun className="w-3.5 h-3.5 text-amber-500" aria-hidden="true" />
              )}
              {mapIsNight ? 'Night' : 'Day'}
            </div>
          </div>

          {demoAnalysis && liveWeatherTelemetry && (
            <div
              data-testid="demo-right-weather-box"
              className="w-[225px] bg-slate-950/90 text-white border border-slate-700/90 rounded-xl p-2.5 shadow-xl space-y-1.5 backdrop-blur-xs"
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-sky-300">
                  Live Weather · {(loadWeightLbs / 1000).toFixed(0)}k lbs
                </span>
                <span
                  data-testid="demo-live-weather-risk"
                  className="px-2 py-0.5 rounded-full text-[10px] font-extrabold text-white"
                  style={{
                    backgroundColor: RISK_COLORS[liveWeatherTelemetry.risk.level].hex,
                  }}
                >
                  {liveWeatherTelemetry.risk.level}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1 font-mono text-[10px] tabular-nums">
                <div className="bg-slate-900/90 rounded px-1.5 py-1">
                  <span className="text-slate-400">Wind </span>
                  <strong>{liveWeatherTelemetry.windMph.toFixed(1)} mph</strong>
                </div>
                <div className="bg-slate-900/90 rounded px-1.5 py-1">
                  <span className="text-slate-400">Temp </span>
                  <strong>{liveWeatherTelemetry.tempF}°F</strong>
                </div>
                <div className="bg-slate-900/90 rounded px-1.5 py-1">
                  <span className="text-slate-400">Rain </span>
                  <strong>{liveWeatherTelemetry.rainInHr.toFixed(2)}&quot;</strong>
                </div>
                <div className="bg-slate-900/90 rounded px-1.5 py-1">
                  <span className="text-slate-400">Snow </span>
                  <strong>{liveWeatherTelemetry.snowInHr.toFixed(2)}&quot;</strong>
                </div>
              </div>
              <div className="text-[10px] text-slate-300 truncate">
                {liveWeatherTelemetry.conditionLabel} · {liveWeatherTelemetry.risk.reason}
              </div>
            </div>
          )}

          {demoAnalysis && showWeatherPeek && (
            <div
              data-testid="demo-safety-status-box"
              className={`w-[320px] bg-white/95 dark:bg-slate-900/95 border-2 ${safetyBoxStatus.borderClass} rounded-xl p-3 shadow-md space-y-2`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Safety &amp; Weather
                  </span>
                  <button
                    type="button"
                    disabled={isLoadingRoute}
                    onClick={() =>
                      void analyzeCorridor(
                        fromLoc,
                        toLoc,
                        stopsLoc,
                        new Date().toISOString(),
                        loadWeightLbs,
                        false
                      )
                    }
                    aria-label="Refresh weather for demo corridor"
                    className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-sky-600 dark:text-sky-400 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${isLoadingRoute ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <span
                    className="px-2.5 py-0.5 rounded-full text-xs font-bold text-white shadow-xs"
                    style={{ backgroundColor: safetyBoxStatus.badgeBg }}
                  >
                    {safetyBoxStatus.level}
                  </span>
                  {(isDriving || demoMile > 0) && (
                    <button
                      type="button"
                      onClick={() => setShowWeatherPeek(false)}
                      aria-label="Close weather panel"
                      className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-0.5">
                <div className="text-[11px] font-bold tracking-wide text-slate-900 dark:text-white truncate">
                  {safetyBoxStatus.roadStatus}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {safetyBoxStatus.context} · {safetyBoxStatus.reason}
                </div>
              </div>

              {activeWeatherCp && (
                <div className="grid grid-cols-3 gap-1.5 px-2 py-1.5 rounded-lg bg-slate-100/90 dark:bg-slate-800/90 text-[10px] font-mono tabular-nums">
                  <div className="flex items-center gap-1 text-slate-800 dark:text-slate-200">
                    <Wind className="w-3 h-3 text-sky-500 shrink-0" aria-hidden="true" />
                    <span>
                      {activeWeatherCp.weather.windMph.toFixed(0)}/
                      {(
                        activeWeatherCp.weather.windGustsMph ??
                        activeWeatherCp.weather.windMph
                      ).toFixed(0)}
                      <span className="text-slate-500">g</span> mph
                    </span>
                  </div>
                  <div className="text-slate-800 dark:text-slate-200 text-center">
                    Rain {activeWeatherCp.weather.rainInHr.toFixed(2)} · Snow{' '}
                    {activeWeatherCp.weather.snowInHr.toFixed(1)}
                  </div>
                  <div className="flex items-center justify-end gap-1 text-slate-800 dark:text-slate-200">
                    <Eye className="w-3 h-3 text-indigo-400 shrink-0" aria-hidden="true" />
                    <span>
                      {(activeWeatherCp.weather.visibilityMiles ?? 10).toFixed(0)} mi ·{' '}
                      {activeWeatherCp.weather.tempF}°F
                    </span>
                  </div>
                </div>
              )}

              <div className="px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 text-[10px] flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-700 dark:text-slate-300 truncate">
                  {routeHazardsSummary.total > 0
                    ? `${routeHazardsSummary.total} Road/Traffic Alert${
                        routeHazardsSummary.total > 1 ? 's' : ''
                      } (${routeHazardsSummary.slowCount} slow · ${
                        routeHazardsSummary.nwsCount
                      } NWS)`
                    : '0 Road Closures or Slowdowns Detected'}
                </span>
                <span className="font-mono text-sky-600 dark:text-sky-400 shrink-0">
                  {activeWeatherCp?.weather.conditionLabel || 'Live'}
                </span>
              </div>

              <div className="grid grid-cols-5 gap-1 pt-0.5">
                {(
                  [
                    { level: 'Low', short: 'Low' },
                    { level: 'Moderate', short: 'Mod' },
                    { level: 'High', short: 'High' },
                    { level: 'Severe', short: 'Sev' },
                    { level: 'No Travel', short: 'No Trv' },
                  ] as { level: RiskLevel; short: string }[]
                ).map(({ level, short }) => {
                  const isActiveLvl = safetyBoxStatus.level === level;
                  return (
                    <div
                      key={level}
                      className={`text-center py-0.5 px-0.5 rounded text-[10px] font-semibold transition-all whitespace-nowrap ${
                        isActiveLvl
                          ? 'text-white shadow-xs scale-[1.03]'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 opacity-75'
                      }`}
                      style={
                        isActiveLvl
                          ? { backgroundColor: RISK_COLORS[level].hex }
                          : undefined
                      }
                    >
                      {short}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Google Maps Floating Recenter Button on Demo Map */}
        {demoAnalysis && activeRoute && (
          <button
            type="button"
            data-testid="demo-recenter-btn"
            onClick={() => {
              setFollowTruck(true);
              setIs3DView(true);
              if (mapRef.current && truckPosition) {
                const aheadCam = projectPointAhead(
                  truckPosition.lat,
                  truckPosition.lon,
                  truckPosition.bearingDeg,
                  0.045
                );
                mapRef.current.stop();
                mapRef.current.invalidateSize({ animate: false });
                mapRef.current.setView(
                  aheadCam,
                  getDemoCameraZoomForSpeed(speedMultiplier),
                  { animate: true }
                );
              }
            }}
            aria-label="Recenter on live truck and track"
            className={`absolute bottom-20 right-3 z-[402] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full font-bold text-xs shadow-xl border transition-all cursor-pointer ${
              followTruck
                ? 'bg-slate-900/90 text-sky-300 border-slate-700 hover:bg-slate-800'
                : 'bg-blue-600 text-white border-white ring-2 ring-blue-400/50 animate-pulse'
            }`}
          >
            <Crosshair className="w-4 h-4" aria-hidden="true" />
            Recenter
          </button>
        )}

        {/* Clean Bottom Drive Bar: Live Dynamic Speedometer + Speed Limit Sign + Remaining mi/km */}
        {demoAnalysis && activeRoute && remainingMetrics && (
          <div
            data-testid="demo-speed-tracker"
            className="absolute bottom-3 left-3 right-3 sm:left-1/2 sm:-translate-x-1/2 sm:w-auto sm:min-w-[525px] z-[401] bg-slate-900/95 text-white border border-slate-700 rounded-2xl px-3.5 py-2.5 shadow-2xl flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2.5 font-mono tabular-nums">
              <div className="flex items-center gap-2">
                <div className="flex items-baseline gap-1">
                  <Gauge
                    className={`w-3.5 h-3.5 self-center ${
                      currentDynamicSpeed.isTrafficSlowdown
                        ? 'text-red-400'
                        : currentDynamicSpeed.isWeatherSlowdown
                        ? 'text-amber-400'
                        : 'text-emerald-400'
                    }`}
                    aria-hidden="true"
                  />
                  <span
                    data-testid="demo-speed-mph"
                    className={`text-xl font-extrabold ${
                      currentDynamicSpeed.isTrafficSlowdown
                        ? 'text-red-400'
                        : currentDynamicSpeed.isWeatherSlowdown
                        ? 'text-amber-300'
                        : 'text-white'
                    }`}
                  >
                    {isDriving ? liveSpeedMph : 0}
                  </span>
                  <span className="text-[10px] text-slate-400">
                    mph ({isDriving ? mphToKmh(liveSpeedMph) : 0} km/h)
                  </span>
                </div>
                <div
                  title="Road speed limit"
                  className="px-1.5 py-0.5 rounded bg-white text-slate-950 border-2 border-slate-900 text-[9px] font-black leading-tight text-center shadow-xs"
                >
                  <div className="text-[7px] uppercase tracking-tighter text-slate-600">
                    LIMIT
                  </div>
                  <div>{currentDynamicSpeed.speedLimitMph}</div>
                </div>
              </div>
              <div className="h-5 w-px bg-slate-700" />
              <div className="text-[11px]">
                <strong className="text-emerald-300">
                  {formatMinutesShort(remainingMetrics.remainingMinutes)}
                </strong>{' '}
                <span className="text-slate-300">
                  · {remainingMetrics.remainingMiles.toFixed(1)} mi (
                  {remainingMetrics.remainingKm.toFixed(0)} km)
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIs3DView((v) => !v)}
                aria-pressed={is3DView}
                className={`px-2 py-1.5 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer ${
                  is3DView
                    ? 'bg-blue-600 border-blue-500 text-white'
                    : 'bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                {is3DView ? (
                  <Box className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Compass className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                {is3DView ? 'Drive 3D' : '2D'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setFollowTruck(true);
                  if (mapRef.current && truckPosition) {
                    const aheadCam = projectPointAhead(
                      truckPosition.lat,
                      truckPosition.lon,
                      truckPosition.bearingDeg,
                      0.065
                    );
                    mapRef.current.setView(
                      aheadCam,
                      getDemoCameraZoomForSpeed(speedMultiplier),
                      { animate: true }
                    );
                  }
                }}
                aria-pressed={followTruck}
                aria-label="Follow truck in drive view"
                className={`p-1.5 rounded-lg border text-xs cursor-pointer ${
                  followTruck
                    ? 'bg-sky-600 border-sky-500 text-white'
                    : 'bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setFollowTruck(false);
                  if (mapRef.current && demoAnalysis) {
                    mapRef.current.fitBounds(
                      L.latLngBounds(
                        demoAnalysis.bounds[0],
                        demoAnalysis.bounds[1]
                      ),
                      { paddingTopLeft: [30, 70], paddingBottomRight: [30, 80] }
                    );
                  }
                }}
                aria-label="Overview entire demo corridor"
                title="Overview full route"
                className="p-1.5 rounded-lg border bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={() => {
                  const next = !hazardBeepEnabled;
                  setHazardBeepEnabled(next);
                  if (!next) {
                    stopContinuousHazardAlarm();
                    setIsAlarmRinging(false);
                  }
                }}
                aria-pressed={hazardBeepEnabled}
                aria-label={hazardBeepEnabled ? 'Mute alarm' : 'Arm alarm'}
                className={`p-1.5 rounded-lg border text-xs cursor-pointer ${
                  hazardBeepEnabled
                    ? 'bg-amber-600 border-amber-500 text-white'
                    : 'bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                {hazardBeepEnabled ? (
                  <Bell className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        )}

        {/* Guidance prompt before route loaded */}
        {!demoAnalysis && !isLoadingRoute && !isScanningHazards && (
          <div className="pointer-events-none absolute bottom-6 left-6 right-6 flex justify-center z-[400]">
            <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 rounded-xl px-4 py-3 shadow-sm text-xs text-slate-700 dark:text-slate-300 max-w-lg text-center">
              Click <strong>Find Real Dangerous Route</strong> on the left to automatically scan US corridors for real Open-Meteo hazards and auto-drive the Demo Truck.
            </div>
          </div>
        )}
      </section>
    </main>
  );
};
