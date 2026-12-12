import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Header, type AppView, type ThemeMode } from './components/Header';
import { RouteInputSidebar } from './components/RouteInputSidebar';
import { WeatherMap } from './components/WeatherMap';
import { CheckpointTableView } from './components/CheckpointTableView';
import { DemoTestView } from './components/DemoTestView';
import { RiskRulesView } from './components/RiskRulesView';
import { apiUrl } from './lib/api.ts';
import type {
  AnalysisResponse,
  AnalyzedRoute,
  Checkpoint,
  CheckpointIntervalMiles,
  DirectionStep,
  RiskEvaluation,
  RiskLevel,
  RoadHazardItem,
} from './lib/riskEngine';
import {
  convertMpsToMph,
  findUpcomingHazardAtMile,
  findUpcomingRoadHazardAtMile,
  formatUpcomingGuidanceCopy,
  getUpcomingNavigationStep,
  haversineMiles,
  projectGpsOntoRoute,
  reorderStopsList,
  swapWaypoints,
  type GpsRouteProjection,
  type LocationInputValue,
  type OffRouteRecoveryPlan,
  type PinTarget,
} from './lib/routeGeometry';
import {
  playAllClearChime,
  playHazardBeep,
  primeHazardAudio,
  requestBrowserNotificationPermission,
  sendHazardBrowserNotification,
  startContinuousHazardAlarm,
  stopContinuousHazardAlarm,
  type HazardBeepSeverity,
} from './lib/hazardAudio';

export interface ActiveHazardAlert {
  level: RiskLevel | 'OffRoute';
  title: string;
  detail: string;
  exactLat?: number;
  exactLon?: number;
  mileMarker?: number;
  milesAhead?: number;
  roadHazard?: RoadHazardItem;
}

export interface LivePointWeather {
  lat: number;
  lon: number;
  windMph: number;
  windGustsMph: number;
  rainInHr: number;
  snowInHr: number;
  tempF: number;
  visibilityMiles: number;
  conditionLabel: string;
  risk: RiskEvaluation;
}

export interface LiveGpsFix {
  lat: number;
  lon: number;
  accuracyMeters: number;
  speedMph: number | null;
  headingDeg: number | null;
  timestamp: number;
}

export type GpsNavigationStatus =
  | 'idle'
  | 'acquiring'
  | 'active'
  | 'error';

function getDefaultDepartureLocalString(): string {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('safehaul-theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage read errors
  }
  return 'light';
}

function createStopId(): string {
  return `stop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [activeView, setActiveView] = useState<AppView>('planner');
  const [origin, setOrigin] = useState<LocationInputValue>({ label: '' });
  const [stops, setStops] = useState<LocationInputValue[]>([]);
  const [destination, setDestination] = useState<LocationInputValue>({
    label: '',
  });
  const [departureTime, setDepartureTime] = useState<string>(
    getDefaultDepartureLocalString
  );
  const [loadWeightLbs, setLoadWeightLbs] = useState<number>(35000);
  const [checkpointInterval, setCheckpointInterval] =
    useState<CheckpointIntervalMiles>(25);

  const [analysis, setAnalysis] = useState<AnalysisResponse | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string>('');
  const [focusedCheckpoint, setFocusedCheckpoint] = useState<Checkpoint | null>(
    null
  );
  const [focusedStep, setFocusedStep] = useState<DirectionStep | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [locatingTarget, setLocatingTarget] = useState<PinTarget | null>(null);
  const [pinningTarget, setPinningTarget] = useState<PinTarget | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Real Live GPS Navigation State (zero dummy fallback)
  const [isNavigating, setIsNavigating] = useState<boolean>(false);
  const [gpsStatus, setGpsStatus] = useState<GpsNavigationStatus>('idle');
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [liveGps, setLiveGps] = useState<LiveGpsFix | null>(null);
  const [autoReroute, setAutoReroute] = useState<boolean>(true);
  const [isRerouting, setIsRerouting] = useState<boolean>(false);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(false);
  const [is3DView, setIs3DView] = useState<boolean>(false);
  const [hazardBeepEnabled, setHazardBeepEnabled] = useState<boolean>(true);
  const [isAlarmRinging, setIsAlarmRinging] = useState<boolean>(false);
  const [activeHazardAlert, setActiveHazardAlert] =
    useState<ActiveHazardAlert | null>(null);
  const [allClearNotice, setAllClearNotice] = useState<string | null>(null);
  const [offRouteRecovery, setOffRouteRecovery] =
    useState<OffRouteRecoveryPlan | null>(null);
  const [livePointWeather, setLivePointWeather] =
    useState<LivePointWeather | null>(null);
  const [isDetourLoading, setIsDetourLoading] = useState<boolean>(false);
  const [dismissedRoadHazardIds, setDismissedRoadHazardIds] = useState<string[]>([]);

  const watchIdRef = useRef<number | null>(null);
  const lastRerouteAtRef = useRef<number>(0);
  const lastPointWeatherAtRef = useRef<{ ts: number; lat: number; lon: number } | null>(
    null
  );
  const lastSpokenKeyRef = useRef<string>('');
  const lastHazardKeyRef = useRef<string>('');
  const acknowledgedAlarmKeyRef = useRef<string>('');
  const hadActiveHazardRef = useRef<boolean>(false);
  const prevGpsFixRef = useRef<{ lat: number; lon: number; ts: number } | null>(
    null
  );

  // Sync dark/light class onto <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('safehaul-theme', theme);
    } catch {
      // Ignore storage write errors
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const activeRoute = useMemo(() => {
    if (!analysis) return null;
    return (
      analysis.routes.find((r) => r.id === selectedRouteId) ||
      analysis.routes[0] ||
      null
    );
  }, [analysis, selectedRouteId]);

  const gpsProjection: GpsRouteProjection | null = useMemo(() => {
    if (!isNavigating || !activeRoute || !liveGps) return null;
    return projectGpsOntoRoute(
      activeRoute.geometry,
      activeRoute.steps,
      activeRoute.summary.totalMiles,
      liveGps.lat,
      liveGps.lon
    );
  }, [isNavigating, activeRoute, liveGps]);

  const clearGpsWatch = useCallback(() => {
    if (watchIdRef.current !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }, []);

  const serializeLocation = (loc: LocationInputValue) =>
    loc.lat !== undefined && loc.lon !== undefined
      ? {
          label: loc.label.trim() || `${loc.lat.toFixed(4)}, ${loc.lon.toFixed(4)}`,
          lat: loc.lat,
          lon: loc.lon,
        }
      : loc.label.trim();

  const runAnalysis = useCallback(
    async (
      overrideOrigin?: LocationInputValue,
      overrideDest?: LocationInputValue,
      keepNavigationActive = false,
      overrideStops?: LocationInputValue[]
    ) => {
      const targetOrigin = overrideOrigin ?? origin;
      const targetDest = overrideDest ?? destination;
      const targetStops = (overrideStops ?? stops).filter(
        (s) => s.label.trim().length > 0 || (s.lat !== undefined && s.lon !== undefined)
      );

      const hasOrigin =
        targetOrigin.label.trim().length > 0 ||
        (targetOrigin.lat !== undefined && targetOrigin.lon !== undefined);
      const hasDest =
        targetDest.label.trim().length > 0 ||
        (targetDest.lat !== undefined && targetDest.lon !== undefined);

      if (!hasOrigin || !hasDest) {
        setError('Please enter or pinpoint both From and To locations.');
        setAnalysis(null);
        return;
      }

      setError(null);
      setAnalysis(null);
      setPinningTarget(null);
      setIsLoading(true);
      setFocusedCheckpoint(null);
      setFocusedStep(null);

      if (!keepNavigationActive) {
        clearGpsWatch();
        setIsNavigating(false);
        setIs3DView(false);
        setGpsStatus('idle');
        setGpsError(null);
        setLiveGps(null);
        setActiveHazardAlert(null);
        setOffRouteRecovery(null);
        prevGpsFixRef.current = null;
      }

      try {
        const departureIso = keepNavigationActive
          ? new Date().toISOString()
          : departureTime
          ? new Date(departureTime).toISOString()
          : new Date().toISOString();

        const res = await fetch(apiUrl('/api/analyze-routes'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            origin: serializeLocation(targetOrigin),
            stops: targetStops.map(serializeLocation),
            destination: serializeLocation(targetDest),
            departureTime: departureIso,
            loadWeightLbs,
            checkpointIntervalMiles: checkpointInterval,
          }),
        });

        const data = (await res.json()) as AnalysisResponse & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || 'Failed to analyze routes.');
        }

        setAnalysis(data);
        setSelectedRouteId(data.recommendedRouteId || data.routes[0]?.id || '');
        setOrigin(data.origin);
        setStops(
          (data.stops || []).map((s, idx) => ({
            ...s,
            id: targetStops[idx]?.id || createStopId(),
          }))
        );
        setDestination(data.destination);
      } catch (err) {
        setAnalysis(null);
        setError(
          err instanceof Error ? err.message : 'Unable to complete route check.'
        );
      } finally {
        setIsLoading(false);
      }
    },
    [
      origin,
      stops,
      destination,
      departureTime,
      loadWeightLbs,
      checkpointInterval,
      clearGpsWatch,
    ]
  );

  // Cleanup GPS watch and continuous alarm on unmount
  useEffect(() => {
    return () => {
      clearGpsWatch();
      stopContinuousHazardAlarm();
    };
  }, [clearGpsWatch]);

  const startRealGpsWatch = useCallback(() => {
    clearGpsWatch();

    if (!('geolocation' in navigator)) {
      setGpsStatus('error');
      setGpsError(
        'This device or browser does not support live GPS geolocation.'
      );
      return;
    }

    setGpsStatus('acquiring');
    setGpsError(null);

    prevGpsFixRef.current = null;
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const nowTs = pos.timestamp || Date.now();
        let speedMph = convertMpsToMph(pos.coords.speed);
        if (speedMph === null && prevGpsFixRef.current) {
          const dtHours = (nowTs - prevGpsFixRef.current.ts) / 3600000;
          if (dtHours > 0.0001 && dtHours < 0.05) {
            const movedMiles = haversineMiles(
              prevGpsFixRef.current.lat,
              prevGpsFixRef.current.lon,
              pos.coords.latitude,
              pos.coords.longitude
            );
            if (movedMiles > 0.004) {
              speedMph = Math.min(95, Math.round(movedMiles / dtHours));
            } else {
              speedMph = 0;
            }
          }
        }
        prevGpsFixRef.current = {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          ts: nowTs,
        };

        setGpsStatus('active');
        setGpsError(null);
        setLiveGps({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          accuracyMeters: Math.round(pos.coords.accuracy || 0),
          speedMph,
          headingDeg:
            pos.coords.heading !== null &&
            Number.isFinite(pos.coords.heading) &&
            pos.coords.heading >= 0
              ? Math.round(pos.coords.heading)
              : null,
          timestamp: nowTs,
        });
      },
      (geoErr) => {
        setGpsStatus('error');
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setGpsError(
            'GPS location permission denied. Allow location access in your browser so Spotter can track live movement.'
          );
        } else if (geoErr.code === geoErr.POSITION_UNAVAILABLE) {
          setGpsError(
            'Live GPS signal is unavailable on this device right now. Check GPS/location services and retry.'
          );
        } else if (geoErr.code === geoErr.TIMEOUT) {
          setGpsError(
            'Timed out waiting for a live GPS fix. Move to an open sky view and tap Retry GPS.'
          );
        } else {
          setGpsError(geoErr.message || 'Unable to read live GPS position.');
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 1500,
        timeout: 15000,
      }
    );
  }, [clearGpsWatch]);

  const handleStartDirection = useCallback(
    (routeId: string) => {
      primeHazardAudio();
      void requestBrowserNotificationPermission();
      setSelectedRouteId(routeId);
      setIsNavigating(true);
      setIs3DView(true);
      setPinningTarget(null);
      setFocusedStep(null);
      setActiveHazardAlert(null);
      setActiveView('planner');
      lastSpokenKeyRef.current = '';
      lastHazardKeyRef.current = '';
      acknowledgedAlarmKeyRef.current = '';
      hadActiveHazardRef.current = false;
      setDismissedRoadHazardIds([]);
      setAllClearNotice(null);
      setIsAlarmRinging(false);
      stopContinuousHazardAlarm();
      startRealGpsWatch();
    },
    [startRealGpsWatch]
  );

  const handleKeepCurrentRouteFromHazard = useCallback((hazardId: string) => {
    setDismissedRoadHazardIds((prev) =>
      prev.includes(hazardId) ? prev : [...prev, hazardId]
    );
    stopContinuousHazardAlarm();
    setIsAlarmRinging(false);
  }, []);

  const handleStopDirection = useCallback(() => {
    clearGpsWatch();
    stopContinuousHazardAlarm();
    setIsAlarmRinging(false);
    setAllClearNotice(null);
    hadActiveHazardRef.current = false;
    setIsNavigating(false);
    setIs3DView(false);
    setGpsStatus('idle');
    setGpsError(null);
    setLiveGps(null);
    setActiveHazardAlert(null);
    setOffRouteRecovery(null);
    prevGpsFixRef.current = null;
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, [clearGpsWatch]);

  const handleRerouteFromGps = useCallback(async () => {
    if (!liveGps || !analysis || isRerouting) return;
    lastRerouteAtRef.current = Date.now();
    setIsRerouting(true);
    try {
      const gpsOrigin: LocationInputValue = {
        label: `Live GPS (${liveGps.lat.toFixed(4)}, ${liveGps.lon.toFixed(4)})`,
        lat: liveGps.lat,
        lon: liveGps.lon,
      };
      try {
        const revRes = await fetch(apiUrl(`/api/reverse-geocode?lat=${liveGps.lat}&lon=${liveGps.lon}`)
        );
        if (revRes.ok) {
          const rev = (await revRes.json()) as { label?: string };
          if (rev.label) gpsOrigin.label = rev.label;
        }
      } catch {
        // Keep exact GPS coordinate label if reverse-geocode fails
      }
      await runAnalysis(gpsOrigin, analysis.destination, true, analysis.stops);
    } finally {
      setIsRerouting(false);
    }
  }, [liveGps, analysis, isRerouting, runAnalysis]);

  const handleDetourAroundHazard = useCallback(
    async (hazard: RoadHazardItem) => {
      if (!analysis || isDetourLoading) return;
      setIsDetourLoading(true);
      setError(null);
      try {
        const originLat =
          liveGps?.lat ?? gpsProjection?.snappedLat ?? analysis.origin.lat;
        const originLon =
          liveGps?.lon ?? gpsProjection?.snappedLon ?? analysis.origin.lon;
        const res = await fetch(apiUrl('/api/avoid-hazard-reroute'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            originLat,
            originLon,
            destinationLat: analysis.destination.lat,
            destinationLon: analysis.destination.lon,
            hazardLat: hazard.lat,
            hazardLon: hazard.lon,
            loadWeightLbs: analysis.loadWeightLbs,
            checkpointIntervalMiles: analysis.checkpointIntervalMiles,
          }),
        });
        const data = (await res.json()) as {
          detourRoute?: AnalyzedRoute;
          error?: string;
        };
        if (!res.ok || !data.detourRoute) {
          throw new Error(data.error || 'Unable to compute safe detour.');
        }

        const detour = data.detourRoute;
        setAnalysis((prev) => {
          if (!prev) return prev;
          const withoutOldDetour = prev.routes.filter((r) => !r.id.startsWith('detour-route'));
          return {
            ...prev,
            routes: [detour, ...withoutOldDetour],
            recommendedRouteId: detour.id,
          };
        });
        acknowledgedAlarmKeyRef.current = '';
        lastHazardKeyRef.current = '';
        stopContinuousHazardAlarm();
        setIsAlarmRinging(false);
        setSelectedRouteId(detour.id);
        setFocusedStep(null);
        setAllClearNotice(
          `Detour active via ${detour.name} (${detour.summary.totalMiles.toFixed(
            1
          )} mi) — avoids ${hazard.title}.`
        );
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unable to calculate hazard detour.'
        );
      } finally {
        setIsDetourLoading(false);
      }
    },
    [analysis, isDetourLoading, liveGps, gpsProjection]
  );

  // Live Open-Meteo point-weather polling during GPS navigation (~every 20s or 0.25 mi moved)
  useEffect(() => {
    if (!isNavigating || gpsStatus !== 'active' || !liveGps) {
      if (!isNavigating) {
        setLivePointWeather(null);
        lastPointWeatherAtRef.current = null;
      }
      return;
    }

    const now = Date.now();
    const prev = lastPointWeatherAtRef.current;
    const movedMiles = prev
      ? haversineMiles(prev.lat, prev.lon, liveGps.lat, liveGps.lon)
      : 999;
    if (prev && now - prev.ts < 20000 && movedMiles < 0.25) {
      return;
    }

    lastPointWeatherAtRef.current = {
      ts: now,
      lat: liveGps.lat,
      lon: liveGps.lon,
    };

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(apiUrl(`/api/point-weather?lat=${liveGps.lat.toFixed(5)}&lon=${liveGps.lon.toFixed(
            5
          )}&loadWeightLbs=${loadWeightLbs}`)
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as LivePointWeather;
        if (!cancelled) setLivePointWeather(data);
      } catch {
        // Keep last valid weather reading if offline briefly
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isNavigating, gpsStatus, liveGps, loadWeightLbs]);

  // Automatic off-route recovery: keeps planned track intact and calculates shortest street connector or U-turn back onto route
  useEffect(() => {
    if (!isNavigating || gpsStatus !== 'active' || !gpsProjection) {
      return;
    }
    if (!gpsProjection.isOffRoute) {
      if (offRouteRecovery) {
        setOffRouteRecovery(null);
      }
      return;
    }
    if (!autoReroute || !activeRoute || !liveGps || isRerouting || isLoading) {
      return;
    }

    const now = Date.now();
    if (now - lastRerouteAtRef.current < 10000) return;
    lastRerouteAtRef.current = now;

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(apiUrl('/api/off-route-recovery'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            currentLat: liveGps.lat,
            currentLon: liveGps.lon,
            bearingDeg:
              liveGps.headingDeg ?? gpsProjection.segmentBearingDeg,
            routeGeometry: activeRoute.geometry,
            totalMiles: activeRoute.summary.totalMiles,
            snappedMile: gpsProjection.mileAlongRoute,
          }),
        });
        if (!res.ok || cancelled) return;
        const plan = (await res.json()) as OffRouteRecoveryPlan;
        if (!cancelled) {
          setOffRouteRecovery(plan);
        }
      } catch {
        // Keep alert active if network briefly unavailable
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isNavigating,
    autoReroute,
    gpsStatus,
    gpsProjection,
    activeRoute,
    liveGps,
    isRerouting,
    isLoading,
    offRouteRecovery,
  ]);

  // Optional real turn-by-turn & advance forward km voice guidance
  useEffect(() => {
    if (
      !voiceEnabled ||
      !isNavigating ||
      gpsStatus !== 'active' ||
      !gpsProjection ||
      !activeRoute ||
      !('speechSynthesis' in window)
    ) {
      return;
    }

    const stepInfo = getUpcomingNavigationStep(
      activeRoute.steps,
      gpsProjection.mileAlongRoute
    );
    if (!stepInfo) return;
    const key = `${activeRoute.id}-step-${stepInfo.step.index}`;
    if (lastSpokenKeyRef.current === key) return;
    lastSpokenKeyRef.current = key;

    const guidance = formatUpcomingGuidanceCopy(stepInfo, activeRoute.name);
    const utterance = new SpeechSynthesisUtterance(
      `${guidance.primaryDistanceLabel}, ${guidance.primaryInstruction}`
    );
    utterance.rate = 1;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }, [voiceEnabled, isNavigating, gpsStatus, gpsProjection, activeRoute]);

  // Automatic loud continuous hazard alarm (Weather + Road Closure / Landslide / Construction + Off-Route)
  useEffect(() => {
    if (!isNavigating || gpsStatus !== 'active' || !gpsProjection || !activeRoute) {
      return;
    }

    if (gpsProjection.hasArrived) {
      stopContinuousHazardAlarm();
      setIsAlarmRinging(false);
      setActiveHazardAlert(null);
      return;
    }

    const activeAlertsFiltered = (activeRoute.roadAlerts || []).filter(
      (a) => !dismissedRoadHazardIds.includes(a.id)
    );
    const upcomingRoad = findUpcomingRoadHazardAtMile(
      activeAlertsFiltered,
      gpsProjection.mileAlongRoute,
      0.3,
      30
    );
    const upcoming = findUpcomingHazardAtMile(
      activeRoute.checkpoints,
      gpsProjection.mileAlongRoute,
      5,
      35
    );
    const aheadCheckpoint = upcoming?.checkpoint ?? null;

    if (gpsProjection.isOffRoute) {
      const alertKey = `offroute-${activeRoute.id}-${offRouteRecovery?.mode ?? 'pending'}`;
      hadActiveHazardRef.current = true;
      setAllClearNotice(null);
      setActiveHazardAlert({
        level: 'OffRoute',
        title:
          offRouteRecovery?.headline ||
          `Wrong Route! (${gpsProjection.offRouteMiles.toFixed(1)} mi off track)`,
        detail:
          offRouteRecovery?.detail ||
          'Aap ghalat raste par chal rahe hain! Finding shortest street connector or U-turn back to your planned route...',
        exactLat: liveGps?.lat,
        exactLon: liveGps?.lon,
      });
      if (hazardBeepEnabled && acknowledgedAlarmKeyRef.current !== alertKey) {
        startContinuousHazardAlarm('OffRoute');
        setIsAlarmRinging(true);
      }
      if (lastHazardKeyRef.current !== alertKey) {
        lastHazardKeyRef.current = alertKey;
        sendHazardBrowserNotification(
          'Spotter Wrong Route Alert',
          offRouteRecovery?.detail ||
            `Aap ghalat raste par hain (${gpsProjection.offRouteMiles.toFixed(1)} mi off ${activeRoute.name}).`
        );
      }
      return;
    }

    if (upcomingRoad) {
      const hz = upcomingRoad.hazard;
      const alertKey = `road-${activeRoute.id}-${hz.id}`;
      hadActiveHazardRef.current = true;
      setAllClearNotice(null);
      setActiveHazardAlert({
        level: hz.severity,
        title: `${hz.title} · Mile ${(hz.mileMarker ?? gpsProjection.mileAlongRoute).toFixed(
          0
        )} (${upcomingRoad.milesAhead.toFixed(1)} mi ahead)`,
        detail: hz.detail,
        exactLat: hz.lat,
        exactLon: hz.lon,
        mileMarker: hz.mileMarker,
        milesAhead: upcomingRoad.milesAhead,
        roadHazard: hz,
      });

      if (hazardBeepEnabled && acknowledgedAlarmKeyRef.current !== alertKey) {
        const sev = (hz.severity === 'Low' ? 'High' : hz.severity) as HazardBeepSeverity;
        startContinuousHazardAlarm(sev);
        setIsAlarmRinging(true);
      }

      if (lastHazardKeyRef.current !== alertKey) {
        lastHazardKeyRef.current = alertKey;
        sendHazardBrowserNotification(
          `Spotter Road Block Alert: ${hz.title}`,
          `${upcomingRoad.milesAhead.toFixed(1)} mi ahead — ${hz.detail}`
        );
      }
      return;
    }

    if (aheadCheckpoint && upcoming) {
      const alertKey = `${activeRoute.id}-${aheadCheckpoint.id}-${aheadCheckpoint.risk.level}`;
      hadActiveHazardRef.current = true;
      setAllClearNotice(null);
      setActiveHazardAlert({
        level: aheadCheckpoint.risk.level,
        title: `${aheadCheckpoint.risk.level} Hazard · Mile ${aheadCheckpoint.mileMarker.toFixed(
          0
        )} (${upcoming.milesAhead.toFixed(1)} mi ahead)`,
        detail: aheadCheckpoint.risk.reason,
        exactLat: aheadCheckpoint.lat,
        exactLon: aheadCheckpoint.lon,
        mileMarker: aheadCheckpoint.mileMarker,
        milesAhead: upcoming.milesAhead,
      });

      if (hazardBeepEnabled && acknowledgedAlarmKeyRef.current !== alertKey) {
        startContinuousHazardAlarm(
          aheadCheckpoint.risk.level as HazardBeepSeverity
        );
        setIsAlarmRinging(true);
      }

      if (lastHazardKeyRef.current !== alertKey) {
        lastHazardKeyRef.current = alertKey;
        sendHazardBrowserNotification(
          `Spotter ${aheadCheckpoint.risk.level} Weather Alert`,
          `Exact Point Mile ${aheadCheckpoint.mileMarker.toFixed(0)}: ${aheadCheckpoint.risk.reason}`
        );
      }
    } else {
      stopContinuousHazardAlarm();
      setIsAlarmRinging(false);
      setActiveHazardAlert(null);
      lastHazardKeyRef.current = '';
      if (hadActiveHazardRef.current) {
        hadActiveHazardRef.current = false;
        if (hazardBeepEnabled) {
          playAllClearChime();
        }
        setAllClearNotice(
          'All Clear — Hazard passed. Koi khatra nahi, road ahead is safe.'
        );
      }
    }
  }, [isNavigating, gpsStatus, gpsProjection, activeRoute, liveGps, hazardBeepEnabled, offRouteRecovery]);

  useEffect(() => {
    if (!allClearNotice) return;
    const t = setTimeout(() => setAllClearNotice(null), 8000);
    return () => clearTimeout(t);
  }, [allClearNotice]);

  const handleStopHazardAlarm = useCallback(() => {
    stopContinuousHazardAlarm();
    setIsAlarmRinging(false);
    if (lastHazardKeyRef.current) {
      acknowledgedAlarmKeyRef.current = lastHazardKeyRef.current;
    }
  }, []);

  const handleTestHazardBeep = useCallback(
    (level: RiskLevel | 'OffRoute') => {
      primeHazardAudio();
      const sev: HazardBeepSeverity =
        level === 'Low' ? 'Moderate' : (level as HazardBeepSeverity);
      playHazardBeep(sev);
    },
    []
  );

  const applyWaypointValue = useCallback(
    (target: PinTarget, val: LocationInputValue) => {
      if (target === 'from') {
        setOrigin(val);
      } else if (target === 'to') {
        setDestination(val);
      } else {
        setStops((prev) =>
          prev.map((item, idx) =>
            idx === target.stopIndex ? { ...val, id: item.id || createStopId() } : item
          )
        );
      }
    },
    []
  );

  const resolveReverseGeocodeLabel = useCallback(
    async (target: PinTarget, lat: number, lon: number) => {
      const coordFallback = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
      try {
        const revRes = await fetch(apiUrl(`/api/reverse-geocode?lat=${lat}&lon=${lon}`)
        );
        if (revRes.ok) {
          const rev = (await revRes.json()) as { label?: string };
          if (rev.label) {
            const label = rev.label;
            if (target === 'from') {
              setOrigin((cur) =>
                cur.lat === lat && cur.lon === lon ? { ...cur, label } : cur
              );
            } else if (target === 'to') {
              setDestination((cur) =>
                cur.lat === lat && cur.lon === lon ? { ...cur, label } : cur
              );
            } else {
              setStops((prev) =>
                prev.map((item, idx) =>
                  idx === target.stopIndex &&
                  item.lat === lat &&
                  item.lon === lon
                    ? { ...item, label }
                    : item
                )
              );
            }
            return label;
          }
        }
      } catch {
        // Keep exact real coordinates when reverse-geocode fails
      }
      return coordFallback;
    },
    []
  );

  const handleUseCurrentGps = useCallback(
    (target: PinTarget) => {
      if (!('geolocation' in navigator)) {
        setError('This browser does not support GPS geolocation.');
        return;
      }
      setError(null);
      setPinningTarget(null);
      setLocatingTarget(target);
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const lat = Number(pos.coords.latitude.toFixed(5));
          const lon = Number(pos.coords.longitude.toFixed(5));
          applyWaypointValue(target, {
            label: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
            lat,
            lon,
          });
          setLocatingTarget(null);
          await resolveReverseGeocodeLabel(target, lat, lon);
        },
        (geoErr) => {
          setLocatingTarget(null);
          setError(
            geoErr.code === geoErr.PERMISSION_DENIED
              ? 'Location permission denied. Enable GPS access or use Pin on Map.'
              : geoErr.message || 'Unable to acquire current GPS coordinates.'
          );
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 5000 }
      );
    },
    [applyWaypointValue, resolveReverseGeocodeLabel]
  );

  const handleMapPinSelect = useCallback(
    (target: PinTarget, rawLat: number, rawLon: number) => {
      const lat = Number(rawLat.toFixed(5));
      const lon = Number(rawLon.toFixed(5));
      setError(null);
      setPinningTarget(null);
      applyWaypointValue(target, {
        label: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
        lat,
        lon,
      });
      void resolveReverseGeocodeLabel(target, lat, lon);
    },
    [applyWaypointValue, resolveReverseGeocodeLabel]
  );

  const handleAddStop = useCallback(() => {
    setStops((prev) => [...prev, { id: createStopId(), label: '' }]);
  }, []);

  const handleUpdateStop = useCallback((index: number, val: LocationInputValue) => {
    setStops((prev) =>
      prev.map((item, idx) =>
        idx === index ? { ...val, id: item.id || createStopId() } : item
      )
    );
  }, []);

  const handleRemoveStop = useCallback((index: number) => {
    setStops((prev) => prev.filter((_, idx) => idx !== index));
    setPinningTarget((cur) => {
      if (cur && typeof cur === 'object' && cur.stopIndex === index) return null;
      return cur;
    });
  }, []);

  const handleMoveStop = useCallback((index: number, direction: -1 | 1) => {
    setStops((prev) => reorderStopsList(prev, index, direction));
    setPinningTarget(null);
  }, []);

  const handleSwapLocations = useCallback(() => {
    const swapped = swapWaypoints(origin, stops, destination);
    setOrigin(swapped.from);
    setStops(swapped.stops);
    setDestination(swapped.to);
    setPinningTarget(null);
  }, [origin, stops, destination]);

  const handleResetTrip = () => {
    clearGpsWatch();
    stopContinuousHazardAlarm();
    setIsAlarmRinging(false);
    setAllClearNotice(null);
    hadActiveHazardRef.current = false;
    setAnalysis(null);
    setSelectedRouteId('');
    setFocusedCheckpoint(null);
    setFocusedStep(null);
    setError(null);
    setIsNavigating(false);
    setIs3DView(false);
    setGpsStatus('idle');
    setGpsError(null);
    setLiveGps(null);
    setActiveHazardAlert(null);
    setOffRouteRecovery(null);
    setOrigin({ label: '' });
    setStops([]);
    setDestination({ label: '' });
    setPinningTarget(null);
    setActiveView('planner');
  };

  const handleInspectCheckpointOnMap = (
    routeId: string,
    checkpoint: Checkpoint
  ) => {
    setSelectedRouteId(routeId);
    setFocusedCheckpoint(checkpoint);
    setActiveView('planner');
  };

  const handleSelectRoute = useCallback((routeId: string) => {
    setSelectedRouteId(routeId);
    setFocusedStep(null);
  }, []);

  return (
    <div
      className="min-h-screen lg:h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors"
      data-state={isLoading ? 'loading' : analysis ? 'results' : 'idle'}
      data-theme={theme}
    >
      <Header
        activeView={activeView}
        onSelectView={setActiveView}
        hasResults={Boolean(analysis)}
        onResetTrip={handleResetTrip}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      {activeView === 'planner' && (
        <main className="flex-1 flex flex-col lg:flex-row min-h-0">
          <RouteInputSidebar
            origin={origin}
            stops={stops}
            destination={destination}
            departureTime={departureTime}
            loadWeightLbs={loadWeightLbs}
            checkpointInterval={checkpointInterval}
            onChangeOrigin={setOrigin}
            onAddStop={handleAddStop}
            onChangeStop={handleUpdateStop}
            onRemoveStop={handleRemoveStop}
            onMoveStop={handleMoveStop}
            onChangeDestination={setDestination}
            onChangeDepartureTime={setDepartureTime}
            onChangeLoadWeight={setLoadWeightLbs}
            onChangeCheckpointInterval={setCheckpointInterval}
            onSwapLocations={handleSwapLocations}
            onUseCurrentGps={handleUseCurrentGps}
            locatingTarget={locatingTarget}
            pinningTarget={pinningTarget}
            onStartPinning={(target) =>
              setPinningTarget((cur) => {
                if (!cur) return target;
                if (
                  cur === target ||
                  (typeof cur === 'object' &&
                    typeof target === 'object' &&
                    cur.stopIndex === target.stopIndex)
                ) {
                  return null;
                }
                return target;
              })
            }
            onAnalyze={runAnalysis}
            isLoading={isLoading}
            error={error}
            onDismissError={() => setError(null)}
            analysis={analysis}
            selectedRouteId={selectedRouteId}
            onSelectRoute={handleSelectRoute}
            onOpenCheckpointLog={(routeId) => {
              setSelectedRouteId(routeId);
              setActiveView('checkpoints');
            }}
            isNavigating={isNavigating}
            gpsStatus={gpsStatus}
            gpsProjection={gpsProjection}
            onStartDirection={handleStartDirection}
            onStopDirection={handleStopDirection}
            onInspectStep={(step) => setFocusedStep(step)}
          />

          <WeatherMap
            origin={origin}
            stops={stops}
            destination={destination}
            pinningTarget={pinningTarget}
            onCancelPinning={() => setPinningTarget(null)}
            onMapPinSelect={handleMapPinSelect}
            analysis={analysis}
            selectedRouteId={selectedRouteId}
            onSelectRoute={handleSelectRoute}
            focusedCheckpoint={focusedCheckpoint}
            focusedStep={focusedStep}
            isLoading={isLoading}
            theme={theme}
            isNavigating={isNavigating}
            gpsStatus={gpsStatus}
            gpsError={gpsError}
            liveGps={liveGps}
            gpsProjection={gpsProjection}
            offRouteRecovery={offRouteRecovery}
            autoReroute={autoReroute}
            isRerouting={isRerouting}
            voiceEnabled={voiceEnabled}
            is3DView={is3DView}
            hazardBeepEnabled={hazardBeepEnabled}
            isAlarmRinging={isAlarmRinging}
            activeHazardAlert={activeHazardAlert}
            allClearNotice={allClearNotice}
            livePointWeather={livePointWeather}
            loadWeightLbs={loadWeightLbs}
            isDetourLoading={isDetourLoading}
            onDetourAroundHazard={handleDetourAroundHazard}
            onKeepCurrentRoute={handleKeepCurrentRouteFromHazard}
            onToggleAutoReroute={() => setAutoReroute((v) => !v)}
            onToggleVoice={() => setVoiceEnabled((v) => !v)}
            onToggle3DView={() => setIs3DView((v) => !v)}
            onToggleHazardBeep={() => {
              setHazardBeepEnabled((prev) => {
                if (prev) {
                  stopContinuousHazardAlarm();
                  setIsAlarmRinging(false);
                }
                return !prev;
              });
            }}
            onStopHazardAlarm={handleStopHazardAlarm}
            onDismissAllClear={() => setAllClearNotice(null)}
            onSwitchToSafestRoute={(routeId) => {
              acknowledgedAlarmKeyRef.current = '';
              lastHazardKeyRef.current = '';
              setSelectedRouteId(routeId);
              setFocusedStep(null);
            }}
            onTestHazardBeep={handleTestHazardBeep}
            onRetryGps={startRealGpsWatch}
            onRerouteFromGps={handleRerouteFromGps}
            onRefreshWeather={() => {
              if (analysis) {
                void runAnalysis(
                  analysis.origin,
                  analysis.destination,
                  isNavigating,
                  analysis.stops
                );
              }
            }}
            onStartDirection={handleStartDirection}
            onStopDirection={handleStopDirection}
          />
        </main>
      )}

      {activeView === 'checkpoints' && (
        <CheckpointTableView
          analysis={analysis}
          selectedRouteId={selectedRouteId}
          onSelectRoute={setSelectedRouteId}
          onInspectCheckpointOnMap={handleInspectCheckpointOnMap}
          onReturnToPlanner={() => setActiveView('planner')}
        />
      )}

      {activeView === 'demo' && (
        <DemoTestView
          plannerOrigin={origin}
          plannerStops={stops}
          plannerDestination={destination}
          plannerLoadWeightLbs={loadWeightLbs}
          plannerCheckpointInterval={checkpointInterval}
          plannerAnalysis={analysis}
          plannerSelectedRouteId={selectedRouteId}
        />
      )}

      {activeView === 'rules' && <RiskRulesView />}
    </div>
  );
}

