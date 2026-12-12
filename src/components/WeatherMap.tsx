import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Box,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  Crosshair,
  Eye,
  Flag,
  Gauge,
  Layers,
  Loader2,
  Maximize2,
  Moon,
  Navigation,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Route,
  ShieldAlert,
  Square,
  Sun,
  Volume2,
  VolumeX,
  Wind,
  X,
} from 'lucide-react';
import {
  RISK_COLORS,
  getRoadTravelStatusLabel,
  type AnalysisResponse,
  type Checkpoint,
  type DirectionStep,
  type HeatmapLayerMode,
  type HeatmapPoint,
  type RiskLevel,
  type RoadHazardItem,
} from '../lib/riskEngine';
import {
  accumulateContinuousBearing,
  buildFastRoutePath,
  calculateRemainingNavigationMetrics,
  computeDynamicTruckSpeedMph,
  filterUpcomingMapTurnCallouts,
  findSaferAlternativeRoute,
  formatManeuverDistance,
  formatUpcomingGuidanceCopy,
  getUpcomingNavigationStep,
  interpolateFastRoutePath,
  interpolateRoutePositionAtMile,
  interpolateWeatherAtMile,
  isNightTime,
  milesToKm,
  mphToKmh,
  projectPointAhead,
  shouldExpandTurnBanner,
  sliceFastRoutePathBetweenMiles,
  slicePolylineBetweenMiles,
  type GpsRouteProjection,
  type LocationInputValue,
  type OffRouteRecoveryPlan,
  type PinTarget,
} from '../lib/routeGeometry';
import {
  ManeuverGlyph,
  buildOnMapTurnMarkerHtml,
  buildRoadArrowHtml,
} from './ManeuverGlyph';
import type {
  ActiveHazardAlert,
  GpsNavigationStatus,
  LiveGpsFix,
  LivePointWeather,
} from '../App';
import type { ThemeMode } from './Header';

interface WeatherMapProps {
  origin: LocationInputValue;
  stops: LocationInputValue[];
  destination: LocationInputValue;
  pinningTarget: PinTarget | null;
  onCancelPinning: () => void;
  onMapPinSelect: (target: PinTarget, lat: number, lon: number) => void;
  analysis: AnalysisResponse | null;
  selectedRouteId: string;
  onSelectRoute: (routeId: string) => void;
  focusedCheckpoint: Checkpoint | null;
  focusedStep: DirectionStep | null;
  isLoading: boolean;
  theme: ThemeMode;
  isNavigating: boolean;
  gpsStatus: GpsNavigationStatus;
  gpsError: string | null;
  liveGps: LiveGpsFix | null;
  gpsProjection: GpsRouteProjection | null;
  offRouteRecovery?: OffRouteRecoveryPlan | null;
  autoReroute: boolean;
  isRerouting: boolean;
  voiceEnabled: boolean;
  is3DView: boolean;
  hazardBeepEnabled: boolean;
  isAlarmRinging: boolean;
  activeHazardAlert: ActiveHazardAlert | null;
  allClearNotice: string | null;
  livePointWeather?: LivePointWeather | null;
  loadWeightLbs?: number;
  isDetourLoading?: boolean;
  onDetourAroundHazard?: (hazard: RoadHazardItem) => void;
  onKeepCurrentRoute?: (hazardId: string) => void;
  onToggleAutoReroute: () => void;
  onToggleVoice: () => void;
  onToggle3DView: () => void;
  onToggleHazardBeep: () => void;
  onStopHazardAlarm: () => void;
  onDismissAllClear: () => void;
  onSwitchToSafestRoute: (routeId: string) => void;
  onTestHazardBeep: (level: RiskLevel | 'OffRoute') => void;
  onRetryGps: () => void;
  onRerouteFromGps: () => void;
  onRefreshWeather: () => void;
  onStartDirection: (routeId: string) => void;
  onStopDirection: () => void;
}

function getHeatmapColorRgba(
  mode: HeatmapLayerMode,
  value: number
): [number, number, number, number] {
  const lerp = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);

  if (mode === 'risk') {
    const stops: { v: number; rgb: [number, number, number]; a: number }[] = [
      { v: 1.0, rgb: [22, 163, 74], a: 38 },
      { v: 2.0, rgb: [234, 179, 8], a: 120 },
      { v: 3.0, rgb: [249, 115, 22], a: 160 },
      { v: 4.0, rgb: [239, 68, 68], a: 190 },
      { v: 5.0, rgb: [127, 29, 29], a: 215 },
    ];
    const clamped = Math.max(1, Math.min(5, value));
    for (let i = 0; i < stops.length - 1; i++) {
      if (clamped <= stops[i + 1].v) {
        const t = (clamped - stops[i].v) / (stops[i + 1].v - stops[i].v);
        return [
          lerp(stops[i].rgb[0], stops[i + 1].rgb[0], t),
          lerp(stops[i].rgb[1], stops[i + 1].rgb[1], t),
          lerp(stops[i].rgb[2], stops[i + 1].rgb[2], t),
          lerp(stops[i].a, stops[i + 1].a, t),
        ];
      }
    }
    return [127, 29, 29, 210];
  }

  if (mode === 'wind') {
    const t = Math.max(0, Math.min(1, value / 55));
    if (t < 0.45) {
      const k = t / 0.45;
      return [lerp(56, 234, k), lerp(189, 179, k), lerp(248, 8, k), lerp(45, 115, k)];
    }
    if (t < 0.75) {
      const k = (t - 0.45) / 0.3;
      return [lerp(234, 249, k), lerp(179, 115, k), lerp(8, 22, k), lerp(115, 165, k)];
    }
    const k = (t - 0.75) / 0.25;
    return [lerp(249, 153, k), lerp(115, 27, k), lerp(22, 27, k), lerp(165, 200, k)];
  }

  if (mode === 'rain') {
    if (value < 0.01) return [56, 189, 248, 0];
    const t = Math.max(0, Math.min(1, value / 1.0));
    return [
      lerp(56, 220, t),
      lerp(189, 38, t),
      lerp(248, 38, t),
      lerp(75, 200, t),
    ];
  }

  if (value < 0.02) return [129, 140, 248, 0];
  const t = Math.max(0, Math.min(1, value / 3.0));
  return [
    lerp(147, 136, t),
    lerp(197, 19, t),
    lerp(253, 55, t),
    lerp(80, 205, t),
  ];
}

class WeatherHeatmapCanvasLayer extends L.Layer {
  private canvas: HTMLCanvasElement | null = null;
  private cachedField: HTMLCanvasElement | null = null;
  private grid: HeatmapPoint[] = [];
  private bounds: L.LatLngBounds | null = null;
  private hourIndex = 0;
  private mode: HeatmapLayerMode = 'risk';
  private visible = true;

  setData(
    grid: HeatmapPoint[],
    bounds: [[number, number], [number, number]],
    hourIndex: number,
    mode: HeatmapLayerMode,
    visible: boolean
  ) {
    this.grid = grid;
    this.bounds = L.latLngBounds(bounds[0], bounds[1]);
    this.hourIndex = hourIndex;
    this.mode = mode;
    this.visible = visible;
    this.rebuildFieldCache();
    this.redraw();
  }

  onAdd(map: L.Map): this {
    this._map = map;
    if (!this.canvas) {
      this.canvas = L.DomUtil.create(
        'canvas',
        'leaflet-weather-heatmap-layer'
      ) as HTMLCanvasElement;
      this.canvas.style.position = 'absolute';
      this.canvas.style.pointerEvents = 'none';
      this.canvas.style.zIndex = '250';
    }
    map.getPanes().overlayPane.appendChild(this.canvas);
    map.on('moveend zoomend viewreset resize', this.redraw, this);
    this.redraw();
    return this;
  }

  onRemove(map: L.Map): this {
    map.off('moveend zoomend viewreset resize', this.redraw, this);
    if (this.canvas && this.canvas.parentNode) {
      this.canvas.parentNode.removeChild(this.canvas);
    }
    return this;
  }

  private rebuildFieldCache() {
    if (!this.visible || !this.bounds || this.grid.length === 0) {
      this.cachedField = null;
      return;
    }

    const gw = 72;
    const gh = 54;
    const offscreen = this.cachedField || document.createElement('canvas');
    offscreen.width = gw;
    offscreen.height = gh;
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) return;

    const imgData = offCtx.createImageData(gw, gh);
    const data = imgData.data;

    const south = this.bounds.getSouth();
    const north = this.bounds.getNorth();
    const west = this.bounds.getWest();
    const east = this.bounds.getEast();

    const samples = this.grid.map((pt) => {
      const h = pt.hourly[Math.min(this.hourIndex, pt.hourly.length - 1)];
      let val = 1;
      if (h) {
        if (this.mode === 'risk') val = h.riskScore;
        else if (this.mode === 'wind') val = h.windMph;
        else if (this.mode === 'rain') val = h.rainInHr;
        else val = h.snowInHr;
      }
      return { lat: pt.lat, lon: pt.lon, val };
    });

    for (let py = 0; py < gh; py++) {
      const vRatio = py / (gh - 1);
      const lat = north - vRatio * (north - south);
      const edgeY = Math.min(vRatio, 1 - vRatio) / 0.22;
      const alphaY = Math.min(1, edgeY);

      for (let px = 0; px < gw; px++) {
        const uRatio = px / (gw - 1);
        const lon = west + uRatio * (east - west);
        const edgeX = Math.min(uRatio, 1 - uRatio) / 0.22;
        const edgeFade = Math.min(alphaY, Math.min(1, edgeX));

        let num = 0;
        let den = 0;
        for (let i = 0; i < samples.length; i++) {
          const dLat = lat - samples[i].lat;
          const dLon = lon - samples[i].lon;
          const d2 = dLat * dLat + dLon * dLon;
          if (d2 < 1e-8) {
            num = samples[i].val;
            den = 1;
            break;
          }
          const w = 1 / (d2 * d2);
          num += w * samples[i].val;
          den += w;
        }
        const interpVal = den > 0 ? num / den : 0;
        const [r, g, b, a] = getHeatmapColorRgba(this.mode, interpVal);

        const idx = (py * gw + px) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = Math.round(a * edgeFade);
      }
    }

    offCtx.putImageData(imgData, 0, 0);
    this.cachedField = offscreen;
  }

  private redraw = () => {
    const map = this._map;
    const canvas = this.canvas;
    if (!map || !canvas) return;

    if (!this.visible || !this.bounds || !this.cachedField) {
      canvas.style.display = 'none';
      return;
    }

    const size = map.getSize();
    if (size.x <= 0 || size.y <= 0) {
      canvas.style.display = 'none';
      return;
    }

    const viewportOrigin = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(canvas, viewportOrigin);
    if (canvas.width !== size.x) canvas.width = size.x;
    if (canvas.height !== size.y) canvas.height = size.y;

    const topLeft = map.latLngToContainerPoint(this.bounds.getNorthWest());
    const bottomRight = map.latLngToContainerPoint(this.bounds.getSouthEast());
    const drawW = bottomRight.x - topLeft.x;
    const drawH = bottomRight.y - topLeft.y;

    if (
      drawW <= 0 ||
      drawH <= 0 ||
      bottomRight.x < 0 ||
      bottomRight.y < 0 ||
      topLeft.x > size.x ||
      topLeft.y > size.y
    ) {
      canvas.style.display = 'none';
      return;
    }

    canvas.style.display = 'block';
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, size.x, size.y);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.cachedField, topLeft.x, topLeft.y, drawW, drawH);
  };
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

const RISK_LEGEND_ITEMS: RiskLevel[] = [
  'Low',
  'Moderate',
  'High',
  'Severe',
  'No Travel',
];

export const WeatherMap: React.FC<WeatherMapProps> = ({
  origin,
  stops,
  destination,
  pinningTarget,
  onCancelPinning,
  onMapPinSelect,
  analysis,
  selectedRouteId,
  onSelectRoute,
  focusedCheckpoint,
  focusedStep,
  isLoading,
  isNavigating,
  gpsStatus,
  gpsError,
  liveGps,
  gpsProjection,
  offRouteRecovery = null,
  autoReroute,
  isRerouting,
  voiceEnabled,
  is3DView,
  hazardBeepEnabled,
  isAlarmRinging,
  activeHazardAlert,
  allClearNotice,
  livePointWeather = null,
  loadWeightLbs = 35000,
  isDetourLoading = false,
  onDetourAroundHazard,
  onKeepCurrentRoute,
  onToggleAutoReroute,
  onToggleVoice,
  onToggle3DView,
  onToggleHazardBeep,
  onStopHazardAlarm,
  onDismissAllClear,
  onSwitchToSafestRoute,
  onTestHazardBeep,
  onRetryGps,
  onRerouteFromGps,
  onRefreshWeather,
  onStartDirection,
  onStopDirection,
}) => {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileGroupRef = useRef<L.LayerGroup | null>(null);
  const routeGroupRef = useRef<L.LayerGroup | null>(null);
  const navLineGroupRef = useRef<L.LayerGroup | null>(null);
  const turnCalloutGroupRef = useRef<L.LayerGroup | null>(null);
  const roadHazardGroupRef = useRef<L.LayerGroup | null>(null);
  const exactHazardLayerRef = useRef<L.LayerGroup | null>(null);
  const checkpointGroupRef = useRef<L.LayerGroup | null>(null);
  const endpointGroupRef = useRef<L.LayerGroup | null>(null);
  const truckGroupRef = useRef<L.LayerGroup | null>(null);
  const truckMarkerRef = useRef<L.Marker | null>(null);
  const accuracyCircleRef = useRef<L.Circle | null>(null);
  const stepFocusLayerRef = useRef<L.LayerGroup | null>(null);
  const heatmapLayerRef = useRef<WeatherHeatmapCanvasLayer | null>(null);
  const checkpointMarkersRef = useRef<Map<string, L.CircleMarker>>(new Map());
  const previewBoundsSigRef = useRef<string>('');
  const continuousHeadingRef = useRef<number | null>(null);

  const [showHeatmap, setShowHeatmap] = useState(true);
  const [heatmapMode, setHeatmapMode] = useState<HeatmapLayerMode>('risk');
  const [heatmapHour, setHeatmapHour] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const heatmapHasPrecipitation = useMemo(() => {
    if (!analysis) return true;
    if (analysis.heatmapGrid.length === 0) return true;
    const t = heatmapMode === 'rain' ? 0.01 : 0.02;
    return analysis.heatmapGrid.some((pt) => {
      const h = pt.hourly[Math.min(heatmapHour, pt.hourly.length - 1)];
      return !!h && (heatmapMode === 'rain' ? h.rainInHr : h.snowInHr) >= t;
    });
  }, [analysis, heatmapMode, heatmapHour]);
  const [showAllCheckpoints, setShowAllCheckpoints] = useState(false);
  const [followTruck, setFollowTruck] = useState(true);
  const [manualStepIdx, setManualStepIdx] = useState<number>(0);
  const [showNavWeatherPeek, setShowNavWeatherPeek] = useState<boolean>(false);
  const [expandStraightCard, setExpandStraightCard] = useState<boolean>(false);
  const [driveHeadingDeg, setDriveHeadingDeg] = useState<number>(0);
  const [mapIsNight, setMapIsNight] = useState<boolean>(() => isNightTime());

  const followTruckRef = useRef(followTruck);
  followTruckRef.current = followTruck;
  const pinningTargetRef = useRef<PinTarget | null>(pinningTarget);
  pinningTargetRef.current = pinningTarget;
  const onMapPinSelectRef = useRef(onMapPinSelect);
  onMapPinSelectRef.current = onMapPinSelect;

  // Automatic Day/Night map clock check (completely decoupled from UI dark/light button)
  useEffect(() => {
    const syncClock = () => setMapIsNight(isNightTime());
    const id = setInterval(syncClock, 60000);
    return () => clearInterval(id);
  }, []);

  const activeRoute = useMemo(() => {
    if (!analysis) return null;
    return (
      analysis.routes.find((r) => r.id === selectedRouteId) ||
      analysis.routes[0] ||
      null
    );
  }, [analysis, selectedRouteId]);

  const fastRoutePath = useMemo(() => {
    if (!activeRoute || activeRoute.geometry.length === 0) return null;
    return buildFastRoutePath(
      activeRoute.geometry,
      activeRoute.summary.totalMiles
    );
  }, [activeRoute]);

  const maxHour = useMemo(() => {
    if (!analysis || analysis.heatmapTimes.length === 0) return 48;
    return Math.max(0, analysis.heatmapTimes.length - 1);
  }, [analysis]);

  useEffect(() => {
    setHeatmapHour(0);
    setIsPlaying(false);
  }, [analysis?.generatedAt]);

  useEffect(() => {
    if (!isPlaying || !analysis) return;
    const id = setInterval(() => {
      setHeatmapHour((prev) => (prev >= maxHour ? 0 : prev + 1));
    }, 550);
    return () => clearInterval(id);
  }, [isPlaying, maxHour, analysis]);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [39.8283, -98.5795],
      zoom: 4,
      zoomControl: true,
      preferCanvas: false,
    });

    const tileGroup = L.layerGroup().addTo(map);
    const heatmapLayer = new WeatherHeatmapCanvasLayer();
    heatmapLayer.addTo(map);

    const routeGroup = L.layerGroup().addTo(map);
    const navLineGroup = L.layerGroup().addTo(map);
    const turnCalloutGroup = L.layerGroup().addTo(map);
    const roadHazardGroup = L.layerGroup().addTo(map);
    const exactHazardLayer = L.layerGroup().addTo(map);
    const checkpointGroup = L.layerGroup().addTo(map);
    const endpointGroup = L.layerGroup().addTo(map);
    const stepFocusLayer = L.layerGroup().addTo(map);
    const truckGroup = L.layerGroup().addTo(map);

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (pinningTargetRef.current) {
        onMapPinSelectRef.current(
          pinningTargetRef.current,
          e.latlng.lat,
          e.latlng.lng
        );
      }
    });

    map.on('dragstart', () => {
      setFollowTruck(false);
    });

    mapRef.current = map;
    tileGroupRef.current = tileGroup;
    heatmapLayerRef.current = heatmapLayer;
    routeGroupRef.current = routeGroup;
    navLineGroupRef.current = navLineGroup;
    turnCalloutGroupRef.current = turnCalloutGroup;
    roadHazardGroupRef.current = roadHazardGroup;
    exactHazardLayerRef.current = exactHazardLayer;
    checkpointGroupRef.current = checkpointGroup;
    endpointGroupRef.current = endpointGroup;
    stepFocusLayerRef.current = stepFocusLayer;
    truckGroupRef.current = truckGroup;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Re-invalidate Leaflet bounds immediately + after transition when 3D drive mode toggles
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const raf = requestAnimationFrame(() => map.invalidateSize({ animate: false }));
    const t = setTimeout(() => map.invalidateSize({ animate: false }), 350);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [is3DView, isNavigating]);

  // Swap Day / Night full OSM street map tiles strictly matching OSRM road centerlines 1:1
  useEffect(() => {
    const tileGroup = tileGroupRef.current;
    if (!tileGroup) return;
    tileGroup.clearLayers();

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: mapIsNight
        ? '&copy; OpenStreetMap contributors · Auto Night Map'
        : '&copy; OpenStreetMap contributors · Auto Day Map',
      maxZoom: 19,
      maxNativeZoom: 19,
      keepBuffer: 2,
      updateWhenZooming: false,
      updateWhenIdle: false,
      className: mapIsNight ? 'safehaul-night-tiles' : '',
    }).addTo(tileGroup);
  }, [mapIsNight]);

  // Update heatmap canvas (hidden during Drive Mode so road view stays clean)
  useEffect(() => {
    if (!heatmapLayerRef.current) return;
    if (!analysis || isNavigating) {
      heatmapLayerRef.current.setData([], [[0, 0], [0, 0]], 0, heatmapMode, false);
      return;
    }
    heatmapLayerRef.current.setData(
      analysis.heatmapGrid,
      analysis.bounds,
      heatmapHour,
      heatmapMode,
      showHeatmap
    );
  }, [analysis, heatmapHour, heatmapMode, showHeatmap, isNavigating]);

  // Fit map bounds when new analysis loads (only when not navigating)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !analysis || isNavigating) return;

    const bounds = L.latLngBounds(analysis.bounds[0], analysis.bounds[1]);
    map.fitBounds(bounds, {
      paddingTopLeft: [24, 24],
      paddingBottomRight: [24, 96],
      animate: false,
    });
  }, [analysis, isNavigating]);

  // Reset manual step inspection & heading when navigation starts/stops or route changes
  useEffect(() => {
    setManualStepIdx(0);
    setFollowTruck(true);
    setShowNavWeatherPeek(false);
    setExpandStraightCard(false);
    if (!isNavigating) {
      continuousHeadingRef.current = null;
      setDriveHeadingDeg(0);
    }
  }, [isNavigating, selectedRouteId]);

  // Auto Car/Truck Drive-Mode street zoom (zoom 17) + smooth heading-up auto-rotation
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !isNavigating || !activeRoute || activeRoute.geometry.length === 0) return;

    if (liveGps) return;
    const step = activeRoute.steps[manualStepIdx] || activeRoute.steps[0];
    const focusMile = step ? step.startMile : 0;
    const pos = interpolateRoutePositionAtMile(
      activeRoute.geometry,
      activeRoute.summary.totalMiles,
      focusMile
    );
    const nextContinuous = accumulateContinuousBearing(
      continuousHeadingRef.current,
      pos.bearingDeg
    );
    continuousHeadingRef.current = nextContinuous;
    setDriveHeadingDeg(nextContinuous);

    const applyCamera = () => {
      if (!followTruckRef.current) return;
      const cameraCenter = projectPointAhead(pos.lat, pos.lon, pos.bearingDeg, 0.045);
      map.stop();
      map.invalidateSize({ animate: false });
      map.setView(cameraCenter, 17, { animate: false });
    };
    applyCamera();
    const rafId = requestAnimationFrame(applyCamera);
    return () => cancelAnimationFrame(rafId);
  }, [isNavigating, activeRoute, liveGps, manualStepIdx]);

  // Render 3 route polylines + checkpoints
  useEffect(() => {
    const routeGroup = routeGroupRef.current;
    const checkpointGroup = checkpointGroupRef.current;
    if (!routeGroup || !checkpointGroup) return;

    routeGroup.clearLayers();
    checkpointGroup.clearLayers();
    checkpointMarkersRef.current.clear();

    if (!analysis) return;

    const orderedRoutes = [...analysis.routes].sort((a, b) => {
      if (a.id === selectedRouteId) return 1;
      if (b.id === selectedRouteId) return -1;
      return b.rank - a.rank;
    });

    if (!isNavigating) {
      for (const route of orderedRoutes) {
        const isSelected = route.id === selectedRouteId;
        // Thick outer casing on all 3 routes so every alternative corridor stands out clearly
        L.polyline(route.geometry, {
          color: mapIsNight ? '#0f172a' : '#ffffff',
          weight: isSelected ? 12 : 9.5,
          opacity: isSelected ? 0.94 : 0.72,
          lineCap: 'round',
          lineJoin: 'round',
        }).addTo(routeGroup);

        const line = L.polyline(route.geometry, {
          color: route.color,
          weight: isSelected ? 8.5 : 6,
          opacity: isSelected ? 0.96 : 0.78,
          dashArray: isSelected ? undefined : '10 6',
          lineCap: 'round',
          lineJoin: 'round',
        }).addTo(routeGroup);

        line.on('click', () => onSelectRoute(route.id));
        line.bindTooltip(
          `${route.name}${route.isRecommended ? ' (Recommended)' : ''} · ${route.summary.totalMiles.toFixed(0)} mi (${milesToKm(route.summary.totalMiles).toFixed(0)} km)`,
          { sticky: true }
        );
      }
    }

    const routesToPlot = showAllCheckpoints
      ? analysis.routes
      : analysis.routes.filter((r) => r.id === selectedRouteId);

    for (const route of routesToPlot) {
      const isSelected = route.id === selectedRouteId;
      for (const cp of route.checkpoints) {
        const hex = RISK_COLORS[cp.risk.level].hex;
        const radius =
          cp.risk.numericScore >= 4 ? (isSelected ? 8 : 6) : isSelected ? 6.5 : 5;

        const marker = L.circleMarker([cp.lat, cp.lon], {
          radius,
          color: '#ffffff',
          weight: 2,
          fillColor: hex,
          fillOpacity: isSelected ? 0.96 : 0.72,
        }).addTo(checkpointGroup);

        marker.bindPopup(buildCheckpointPopupHtml(cp, route.name), {
          maxWidth: 280,
        });
        checkpointMarkersRef.current.set(cp.id, marker);
      }
    }
  }, [
    analysis,
    selectedRouteId,
    showAllCheckpoints,
    onSelectRoute,
    mapIsNight,
    isNavigating,
  ]);

  // Render live draggable From (A), Stops (1..N), and To (B) markers + pre-analysis preview path
  useEffect(() => {
    const endpointGroup = endpointGroupRef.current;
    const map = mapRef.current;
    if (!endpointGroup || !map) return;

    endpointGroup.clearLayers();

    const createPinIcon = (letter: string, bg: string) =>
      L.divIcon({
        className: 'safehaul-endpoint-pin',
        html: `<div style="width:28px;height:28px;border-radius:999px;background:${bg};color:#fff;font-family:'Plus Jakarta Sans',sans-serif;font-weight:700;font-size:12px;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 4px 10px rgba(15,23,42,0.28);cursor:grab;">${letter}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

    const pins: {
      target: PinTarget;
      badge: string;
      bg: string;
      tooltip: string;
      lat: number;
      lon: number;
    }[] = [];

    if (origin.lat !== undefined && origin.lon !== undefined) {
      pins.push({
        target: 'from',
        badge: 'A',
        bg: '#0F172A',
        tooltip: `From: ${origin.label || `${origin.lat.toFixed(4)}, ${origin.lon.toFixed(4)}`} (drag to adjust)`,
        lat: origin.lat,
        lon: origin.lon,
      });
    }

    stops.forEach((stop, idx) => {
      if (stop.lat !== undefined && stop.lon !== undefined) {
        pins.push({
          target: { stopIndex: idx },
          badge: String(idx + 1),
          bg: '#4F46E5',
          tooltip: `Stop ${idx + 1}: ${stop.label || `${stop.lat.toFixed(4)}, ${stop.lon.toFixed(4)}`} (drag to adjust)`,
          lat: stop.lat,
          lon: stop.lon,
        });
      }
    });

    if (destination.lat !== undefined && destination.lon !== undefined) {
      pins.push({
        target: 'to',
        badge: 'B',
        bg: '#0284C7',
        tooltip: `To: ${destination.label || `${destination.lat.toFixed(4)}, ${destination.lon.toFixed(4)}`} (drag to adjust)`,
        lat: destination.lat,
        lon: destination.lon,
      });
    }

    if (!analysis && pins.length >= 2) {
      L.polyline(
        pins.map((p) => [p.lat, p.lon] as [number, number]),
        {
          color: '#4F46E5',
          weight: 3,
          opacity: 0.72,
          dashArray: '7 7',
        }
      ).addTo(endpointGroup);
    }

    for (const pin of pins) {
      const marker = L.marker([pin.lat, pin.lon], {
        icon: createPinIcon(pin.badge, pin.bg),
        draggable: true,
        zIndexOffset: 650,
      })
        .bindTooltip(pin.tooltip)
        .addTo(endpointGroup);

      marker.on('dragend', () => {
        const ll = marker.getLatLng();
        onMapPinSelectRef.current(pin.target, ll.lat, ll.lng);
      });
    }

    if (!analysis && pins.length > 0) {
      const sig = pins.map((p) => `${p.badge}:${p.lat.toFixed(3)},${p.lon.toFixed(3)}`).join('|');
      if (sig !== previewBoundsSigRef.current) {
        previewBoundsSigRef.current = sig;
        if (pins.length === 1) {
          map.setView([pins[0].lat, pins[0].lon], Math.max(map.getZoom(), 9), {
            animate: true,
          });
        } else {
          map.fitBounds(
            L.latLngBounds(pins.map((p) => [p.lat, p.lon] as [number, number])),
            { padding: [54, 54], maxZoom: 11 }
          );
        }
      }
    } else if (pins.length === 0) {
      previewBoundsSigRef.current = '';
    }
  }, [origin, stops, destination, analysis]);

  const activeNavMile =
    gpsProjection?.mileAlongRoute ??
    activeRoute?.steps[manualStepIdx]?.startMile ??
    0;
  const navTrackBucketMile = Math.floor(activeNavMile * 50) / 50;

  // Google Maps-style clean solid blue navigation line AHEAD ONLY (zero line behind truck) + Red/Yellow jam spans + junction arrows
  useEffect(() => {
    const navGroup = navLineGroupRef.current;
    if (!navGroup) return;
    navGroup.clearLayers();

    if (!isNavigating || !activeRoute || activeRoute.geometry.length === 0) {
      return;
    }

    const totalMi = activeRoute.summary.totalMiles;
    const endSliceMile =
      liveGps && fastRoutePath ? Math.min(totalMi, navTrackBucketMile + 35) : totalMi;
    const remaining = fastRoutePath
      ? sliceFastRoutePathBetweenMiles(fastRoutePath, navTrackBucketMile, endSliceMile)
      : slicePolylineBetweenMiles(
          activeRoute.geometry,
          totalMi,
          navTrackBucketMile,
          totalMi
        );

    if (remaining.length >= 2) {
      L.polyline(remaining, {
        color: '#2563EB',
        weight: 7,
        opacity: 0.68,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(navGroup);

      // Render Red (Heavy Jam <=15 mph) & Yellow (Low/Slow Traffic) overlays strictly over jam spans ahead
      for (const zone of activeRoute.slowZones || []) {
        const rawStart = zone.startMile ?? zone.mileMarker ?? 0;
        const rawEnd = zone.endMile ?? rawStart + 0.9;
        const spanStart = Math.max(navTrackBucketMile, rawStart);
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
            weight: 8.5,
            opacity: 0.95,
            lineCap: 'round',
            lineJoin: 'round',
          })
            .bindTooltip(`${zone.title}`, { sticky: true })
            .addTo(navGroup);
        }
      }

      // Keep the blue route line crisp and uncluttered without chevron arrows
    }

    if (offRouteRecovery && gpsProjection?.isOffRoute && offRouteRecovery.recoveryGeometry.length >= 2) {
      L.polyline(offRouteRecovery.recoveryGeometry, {
        color: '#F59E0B',
        weight: 6.5,
        opacity: 0.9,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(navGroup);

      const recFast = buildFastRoutePath(
        offRouteRecovery.recoveryGeometry,
        offRouteRecovery.recoveryMiles
      );
      const stepMi = Math.max(0.12, offRouteRecovery.recoveryMiles / 6);
      for (let m = 0.06; m < offRouteRecovery.recoveryMiles - 0.04; m += stepMi) {
        const pos = interpolateFastRoutePath(recFast, m);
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
        offRouteRecovery.mode === 'uturn' ? 'U-Turn Rejoin' : 'Short Cut Rejoin';
      L.marker([offRouteRecovery.rejoinLat, offRouteRecovery.rejoinLon], {
        icon: L.divIcon({
          className: 'safehaul-rejoin-pin',
          html: `<div class="safehaul-counter-rot" style="background:#D97706;color:#fff;border:2px solid #fff;border-radius:999px;padding:2px 8px;font-family:'Public Sans',sans-serif;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 4px 10px rgba(0,0,0,0.4);">${rejoinLabel}</div>`,
          iconSize: [0, 0],
        }),
        interactive: false,
        zIndexOffset: 880,
      }).addTo(navGroup);
    } else if (liveGps && gpsProjection && gpsProjection.isOffRoute) {
      L.polyline(
        [
          [liveGps.lat, liveGps.lon],
          [gpsProjection.snappedLat, gpsProjection.snappedLon],
        ],
        {
          color: '#F97316',
          weight: 4,
          dashArray: '6 6',
          opacity: 0.95,
        }
      ).addTo(navGroup);
    }
  }, [isNavigating, activeRoute, fastRoutePath, navTrackBucketMile, gpsProjection?.isOffRoute, liveGps, offRouteRecovery]);

  // Render upcoming REAL Turn / U-turn callouts strictly ahead along the route (zero phantom straight turns)
  useEffect(() => {
    const turnGroup = turnCalloutGroupRef.current;
    if (!turnGroup) return;
    turnGroup.clearLayers();

    if (!isNavigating || !activeRoute || activeRoute.steps.length === 0) return;

    const currentMile =
      gpsProjection?.mileAlongRoute ??
      activeRoute.steps[manualStepIdx]?.startMile ??
      0;
    const upcomingSteps = filterUpcomingMapTurnCallouts(
      activeRoute.steps,
      currentMile,
      3
    );

    upcomingSteps.forEach((step, offset) => {
      const targetLatLon: [number, number] = [step.lat, step.lon];
      const distMiles = Math.max(0, step.startMile - currentMile);
      const distFmt = formatManeuverDistance(distMiles);
      const labelShort =
        step.maneuverModifier === 'uturn'
          ? `${distFmt.short} · U-turn`
          : `${distFmt.short}`;
      const isImmediateNext = offset === 0;

      const icon = L.divIcon({
        className: 'safehaul-map-turn-callout',
        html: buildOnMapTurnMarkerHtml(
          step.maneuverType,
          step.maneuverModifier,
          labelShort,
          isImmediateNext
        ),
        iconSize: [0, 0],
      });

      L.marker(targetLatLon, { icon, zIndexOffset: 850 })
        .bindTooltip(`${distFmt.short}: ${step.instruction}`, {
          direction: 'top',
          offset: [0, -14],
        })
        .addTo(turnGroup);
    });
  }, [isNavigating, activeRoute, gpsProjection, manualStepIdx]);

  // Render real Traffic Slowdowns, Construction, Road Closures, Landslides & NWS Alerts on map
  useEffect(() => {
    const hazardGroup = roadHazardGroupRef.current;
    if (!hazardGroup) return;
    hazardGroup.clearLayers();
    if (!analysis) return;

    const seenIds = new Set<string>();
    const combinedHazards = [
      ...(activeRoute?.roadAlerts || []),
      ...(analysis.roadHazards || []),
      ...(activeRoute?.slowZones || []),
    ].filter((hz) => {
      if (seenIds.has(hz.id)) return false;
      seenIds.add(hz.id);
      return true;
    });

    for (const hz of combinedHazards) {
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
  }, [analysis, activeRoute]);

  // Pan and open popup when user clicks Locate on a specific checkpoint
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusedCheckpoint) return;

    map.setView([focusedCheckpoint.lat, focusedCheckpoint.lon], 9, {
      animate: true,
    });
    const marker = checkpointMarkersRef.current.get(focusedCheckpoint.id);
    if (marker) {
      marker.openPopup();
    }
  }, [focusedCheckpoint]);

  // Pan and highlight maneuver when driver clicks a turn-by-turn step in sidebar
  useEffect(() => {
    const map = mapRef.current;
    const layer = stepFocusLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!map || !focusedStep) return;

    L.circleMarker([focusedStep.lat, focusedStep.lon], {
      radius: 9,
      color: '#ffffff',
      weight: 2.5,
      fillColor: '#0284C7',
      fillOpacity: 1,
    })
      .bindTooltip(`${focusedStep.instruction} (Mile ${focusedStep.startMile.toFixed(1)})`, {
        permanent: true,
        direction: 'top',
        offset: [0, -8],
      })
      .addTo(layer)
      .openTooltip();

    map.setView([focusedStep.lat, focusedStep.lon], Math.max(map.getZoom(), 11), {
      animate: true,
    });
  }, [focusedStep]);

  // Render Exact Pulsing Hazard Point Marker on Map when a hazard is detected
  useEffect(() => {
    const exactLayer = exactHazardLayerRef.current;
    if (!exactLayer) return;
    exactLayer.clearLayers();
    if (!isNavigating || !activeHazardAlert) return;
    if (
      activeHazardAlert.exactLat === undefined ||
      activeHazardAlert.exactLon === undefined
    ) {
      return;
    }

    const hex =
      activeHazardAlert.level === 'OffRoute'
        ? '#EA580C'
        : RISK_COLORS[activeHazardAlert.level]?.hex || '#EF4444';
    const labelText =
      activeHazardAlert.mileMarker !== undefined
        ? `⚠ Exact Hazard · Mile ${activeHazardAlert.mileMarker.toFixed(0)}`
        : '⚠ Exact Hazard Point';

    const icon = L.divIcon({
      className: 'safehaul-exact-hazard-marker',
      html: `
        <div style="position:relative;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;">
          <div class="safehaul-hazard-pulse" style="position:absolute;width:44px;height:44px;border-radius:999px;border:3px solid ${hex};background:${hex}33;"></div>
          <div class="safehaul-counter-rot" style="position:relative;z-index:2;background:${hex};color:#ffffff;border:2px solid #ffffff;border-radius:999px;padding:3px 9px;font-family:'Public Sans',sans-serif;font-size:11px;font-weight:800;white-space:nowrap;box-shadow:0 6px 16px rgba(15,23,42,0.45);">
            ${labelText}
          </div>
        </div>
      `,
      iconSize: [0, 0],
    });

    L.marker([activeHazardAlert.exactLat, activeHazardAlert.exactLon], {
      icon,
      zIndexOffset: 980,
    })
      .bindPopup(
        `<div style="padding:10px 12px;min-width:210px;font-family:'Public Sans',sans-serif;">
          <div style="font-weight:800;font-size:12px;color:${hex};margin-bottom:3px;">${activeHazardAlert.title}</div>
          <div style="font-size:11px;opacity:0.9;">${activeHazardAlert.detail}</div>
        </div>`
      )
      .addTo(exactLayer);
  }, [isNavigating, activeHazardAlert]);

  // Render live GPS truck marker & accuracy ring (Drive-mode heading-up + auto-zoom 15)
  const buildLiveTruckIcon = (bearingDeg: number, isOffRoute: boolean) =>
    L.divIcon({
      className: 'safehaul-truck-marker',
      html: `<div class="safehaul-truck-rot" style="width:42px;height:42px;border-radius:999px;background:#0F172A;border:3px solid ${
        isOffRoute ? '#F97316' : '#38BDF8'
      };box-shadow:0 6px 20px rgba(15,23,42,0.52);display:flex;align-items:center;justify-content:center;transform:rotate(${Math.round(
        bearingDeg
      )}deg);"><svg width="20" height="20" viewBox="0 0 24 24" fill="${
        isOffRoute ? '#F97316' : '#38BDF8'
      }" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 19 21 12 17 5 21 12 2"/></svg></div>`,
      iconSize: [42, 42],
      iconAnchor: [21, 21],
    });

  useEffect(() => {
    const truckGroup = truckGroupRef.current;
    const map = mapRef.current;
    if (!truckGroup || !map) return;

    if (!isNavigating || !activeRoute || activeRoute.geometry.length === 0) {
      truckGroup.clearLayers();
      truckMarkerRef.current = null;
      accuracyCircleRef.current = null;
      return;
    }

    const previewStep = activeRoute.steps[manualStepIdx] || activeRoute.steps[0];
    const previewPos = interpolateRoutePositionAtMile(
      activeRoute.geometry,
      activeRoute.summary.totalMiles,
      previewStep?.startMile ?? 0
    );
    const hasFix = Boolean(liveGps);
    const offRoute = gpsProjection?.isOffRoute ?? false;
    // Snap marker tightly onto exact road track when within route corridor so GPS jitter never causes visual track offset
    const latLng: [number, number] =
      liveGps && gpsProjection && !offRoute
        ? [gpsProjection.snappedLat, gpsProjection.snappedLon]
        : liveGps
        ? [liveGps.lat, liveGps.lon]
        : [previewPos.lat, previewPos.lon];
    const bearing = liveGps
      ? liveGps.headingDeg ?? gpsProjection?.segmentBearingDeg ?? previewPos.bearingDeg
      : previewPos.bearingDeg;

    if (hasFix) {
      const nextContinuous = accumulateContinuousBearing(
        continuousHeadingRef.current,
        bearing
      );
      continuousHeadingRef.current = nextContinuous;
      setDriveHeadingDeg(nextContinuous);
    }

    if (!truckMarkerRef.current) {
      const circle = L.circle(latLng, {
        radius: hasFix ? Math.max(15, Math.min(2500, liveGps!.accuracyMeters || 30)) : 45,
        color: offRoute ? '#F97316' : '#38BDF8',
        weight: 1.5,
        fillColor: offRoute ? '#F97316' : '#38BDF8',
        fillOpacity: hasFix ? 0.14 : 0.08,
      }).addTo(truckGroup);

      const marker = L.marker(latLng, {
        icon: buildLiveTruckIcon(bearing, offRoute),
        zIndexOffset: 1000,
      })
        .bindTooltip(hasFix ? 'Live Truck GPS Position' : 'Active Truck Drive Mode')
        .addTo(truckGroup);

      accuracyCircleRef.current = circle;
      truckMarkerRef.current = marker;

      if (hasFix && followTruckRef.current) {
        const aheadCam = projectPointAhead(latLng[0], latLng[1], bearing, 0.045);
        map.invalidateSize({ animate: false });
        map.setView(aheadCam, Math.max(map.getZoom(), 17), { animate: false });
      }
    } else {
      truckMarkerRef.current.setLatLng(latLng);
      truckMarkerRef.current.setTooltipContent(
        hasFix ? 'Live Truck GPS Position' : 'Active Truck Drive Mode'
      );
      const rotEl = truckMarkerRef.current
        .getElement()
        ?.querySelector('.safehaul-truck-rot') as HTMLElement | null;
      if (rotEl) {
        rotEl.style.transform = `rotate(${Math.round(bearing)}deg)`;
        rotEl.style.borderColor = offRoute ? '#F97316' : '#38BDF8';
      }
      if (accuracyCircleRef.current) {
        accuracyCircleRef.current.setLatLng(latLng);
        accuracyCircleRef.current.setRadius(
          hasFix ? Math.max(15, Math.min(2500, liveGps!.accuracyMeters || 30)) : 45
        );
      }
      if (hasFix && followTruckRef.current) {
        const aheadCam = projectPointAhead(latLng[0], latLng[1], bearing, 0.045);
        if (map.getZoom() !== 17) {
          map.setView(aheadCam, 17, { animate: false });
        } else {
          map.panTo(aheadCam, {
            animate: true,
            duration: 0.45,
            easeLinearity: 1,
            noMoveStart: true,
          });
        }
      }
    }
  }, [isNavigating, activeRoute, liveGps, gpsProjection, manualStepIdx]);

  const effectiveNavMile =
    gpsProjection?.mileAlongRoute ??
    activeRoute?.steps[manualStepIdx]?.startMile ??
    0;

  const currentNavStep = useMemo(() => {
    if (!activeRoute || activeRoute.steps.length === 0) return null;
    if (!gpsProjection && manualStepIdx > 0) {
      const step = activeRoute.steps[manualStepIdx] || activeRoute.steps[0];
      const thenStep = activeRoute.steps[manualStepIdx + 1] || null;
      const distFmt = formatManeuverDistance(step.distanceMiles);
      return {
        step,
        thenStep,
        index: manualStepIdx,
        total: activeRoute.steps.length,
        distToNext: step.distanceMiles,
        distShort: distFmt.short,
      };
    }
    return getUpcomingNavigationStep(activeRoute.steps, effectiveNavMile);
  }, [activeRoute, gpsProjection, manualStepIdx, effectiveNavMile]);

  const nextCheckpointAhead = useMemo(() => {
    if (!activeRoute || activeRoute.checkpoints.length === 0) return null;
    return (
      activeRoute.checkpoints.find((cp) => cp.mileMarker >= effectiveNavMile) ||
      activeRoute.checkpoints[activeRoute.checkpoints.length - 1]
    );
  }, [activeRoute, effectiveNavMile]);

  const remainingMetrics = useMemo(() => {
    if (!activeRoute) return null;
    return calculateRemainingNavigationMetrics(
      activeRoute.summary.totalMiles,
      activeRoute.summary.durationMinutes,
      effectiveNavMile,
      liveGps?.speedMph ?? null
    );
  }, [activeRoute, effectiveNavMile, liveGps]);

  const activeWeatherCp = useMemo(() => {
    if (!activeRoute || activeRoute.checkpoints.length === 0) return null;
    if (nextCheckpointAhead) return nextCheckpointAhead;
    return activeRoute.checkpoints[0];
  }, [activeRoute, nextCheckpointAhead]);

  const liveWeatherTelemetry = useMemo(() => {
    if (livePointWeather) {
      return livePointWeather;
    }
    if (!activeRoute || activeRoute.checkpoints.length === 0) return null;
    return interpolateWeatherAtMile(
      activeRoute.checkpoints,
      effectiveNavMile,
      loadWeightLbs
    );
  }, [livePointWeather, activeRoute, effectiveNavMile, loadWeightLbs]);

  const guidanceCopy = useMemo(
    () => formatUpcomingGuidanceCopy(currentNavStep, activeRoute?.name || 'Route'),
    [currentNavStep, activeRoute?.name]
  );

  const liveSpeedInfo = useMemo(() => {
    if (!activeRoute) {
      return {
        displayMph: liveGps?.speedMph ?? null,
        speedLimitMph: 65,
        isTrafficSlowdown: false,
        isWeatherSlowdown: false,
      };
    }
    const dyn = computeDynamicTruckSpeedMph({
      currentMile: effectiveNavMile,
      totalMiles: activeRoute.summary.totalMiles,
      steps: activeRoute.steps,
      slowZones: activeRoute.slowZones,
      weatherRiskLevel: liveWeatherTelemetry?.risk.level ?? 'Low',
      upcomingTurnDistMiles: currentNavStep?.distToNext ?? null,
      upcomingTurnModifier: currentNavStep?.step.maneuverModifier,
      isRecovery: Boolean(offRouteRecovery && gpsProjection?.isOffRoute),
    });
    const displayMph =
      liveGps?.speedMph !== null && liveGps?.speedMph !== undefined
        ? liveGps.speedMph
        : null;
    return {
      displayMph,
      ...dyn,
    };
  }, [
    activeRoute,
    effectiveNavMile,
    liveWeatherTelemetry?.risk.level,
    currentNavStep,
    offRouteRecovery,
    gpsProjection?.isOffRoute,
    liveGps?.speedMph,
  ]);

  const saferAlternative = useMemo(() => {
    if (!analysis || !activeRoute) return null;
    return findSaferAlternativeRoute(analysis.routes, activeRoute.id);
  }, [analysis, activeRoute]);

  const showExpandedTurnCard = useMemo(() => {
    if (!currentNavStep) return true;
    return (
      expandStraightCard ||
      shouldExpandTurnBanner(
        currentNavStep.distToNext,
        currentNavStep.index,
        Boolean(gpsProjection?.hasArrived),
        !liveGps
      )
    );
  }, [currentNavStep, expandStraightCard, gpsProjection, liveGps]);

  const routeHazardsSummary = useMemo(() => {
    const all = [
      ...(analysis?.roadHazards || []),
      ...(activeRoute?.slowZones || []),
    ];
    return {
      total: all.length,
      items: all,
      nwsCount: analysis?.nwsAlerts?.length ?? 0,
      slowCount: activeRoute?.slowZones?.length ?? 0,
    };
  }, [analysis, activeRoute]);

  const safetyBoxStatus = useMemo<{
    level: RiskLevel | 'OffRoute';
    label: string;
    roadStatus: string;
    context: string;
    reason: string;
    badgeBg: string;
    borderClass: string;
  }>(() => {
    if (activeHazardAlert?.level === 'OffRoute' || gpsProjection?.isOffRoute) {
      return {
        level: 'OffRoute',
        label: 'Off Route',
        roadStatus: 'OFF PLANNED CORRIDOR',
        context: 'Live GPS Corridor Deviation',
        reason:
          activeHazardAlert?.detail ||
          `Off planned corridor by ${(gpsProjection?.offRouteMiles ?? 0).toFixed(1)} mi`,
        badgeBg: '#EA580C',
        borderClass: 'border-orange-500 ring-2 ring-orange-500/30',
      };
    }

    if (isNavigating && activeRoute) {
      const nearbyCps = activeRoute.checkpoints.filter(
        (cp) =>
          cp.mileMarker >= effectiveNavMile - 5 &&
          cp.mileMarker <= effectiveNavMile + 35
      );
      const worstNearby = nearbyCps.reduce<Checkpoint | null>(
        (worst, cp) =>
          !worst || cp.risk.numericScore > worst.risk.numericScore ? cp : worst,
        null
      );
      const targetCp =
        worstNearby && worstNearby.risk.numericScore > 1
          ? worstNearby
          : nextCheckpointAhead;

      if (targetCp) {
        const lvl = targetCp.risk.level;
        const milesDiff = targetCp.mileMarker - effectiveNavMile;
        const contextLabel =
          Math.abs(milesDiff) <= 5
            ? `Active Segment · Mile ${targetCp.mileMarker.toFixed(0)}`
            : `Ahead Mile ${targetCp.mileMarker.toFixed(0)} (+${milesDiff.toFixed(
                0
              )} mi)`;
        return {
          level: lvl,
          label: lvl,
          roadStatus: getRoadTravelStatusLabel(lvl),
          context: contextLabel,
          reason: targetCp.risk.reason,
          badgeBg: RISK_COLORS[lvl].hex,
          borderClass:
            lvl === 'No Travel' || lvl === 'Severe'
              ? 'border-red-600 ring-2 ring-red-500/40'
              : lvl === 'High'
              ? 'border-orange-500 ring-2 ring-orange-500/30'
              : lvl === 'Moderate'
              ? 'border-amber-500 ring-2 ring-amber-400/30'
              : 'border-emerald-600',
        };
      }
    }

    const maxLevel: RiskLevel = activeRoute?.summary.maxRiskLevel ?? 'Low';
    const worstCp = activeRoute?.checkpoints.find(
      (c) => c.risk.level === maxLevel
    );
    return {
      level: maxLevel,
      label: maxLevel,
      roadStatus: getRoadTravelStatusLabel(maxLevel),
      context: activeRoute
        ? `Corridor Max Risk · ${activeRoute.name}`
        : 'System Standby',
      reason: worstCp?.risk.reason || 'Nominal weather conditions along corridor',
      badgeBg: RISK_COLORS[maxLevel].hex,
      borderClass:
        maxLevel === 'No Travel' || maxLevel === 'Severe'
          ? 'border-red-600'
          : maxLevel === 'High'
          ? 'border-orange-500'
          : maxLevel === 'Moderate'
          ? 'border-amber-500'
          : 'border-emerald-600',
    };
  }, [
    activeHazardAlert,
    gpsProjection,
    isNavigating,
    effectiveNavMile,
    nextCheckpointAhead,
    activeRoute,
  ]);

  const activeForecastLabel = useMemo(() => {
    if (!analysis || !analysis.heatmapTimes[heatmapHour]) return '';
    const d = new Date(analysis.heatmapTimes[heatmapHour]);
    return d.toLocaleString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }, [analysis, heatmapHour]);

  const formatMinutesShort = (mins: number) => {
    const h = Math.floor(mins / 60);
    const m = Math.round(mins % 60);
    return h > 0 ? `${h}h ${m.toString().padStart(2, '0')}m` : `${m}m`;
  };

  const pinningLabel = useMemo(() => {
    if (!pinningTarget) return null;
    if (pinningTarget === 'from') return { badge: 'A', bg: '#0F172A', name: 'From' };
    if (pinningTarget === 'to') return { badge: 'B', bg: '#0284C7', name: 'To' };
    return {
      badge: String(pinningTarget.stopIndex + 1),
      bg: '#4F46E5',
      name: `Stop ${pinningTarget.stopIndex + 1}`,
    };
  }, [pinningTarget]);

  return (
    <section
      aria-label="Interactive route and weather heatmap"
      data-map-mode={mapIsNight ? 'night' : 'day'}
      data-map-perspective={isNavigating && is3DView ? '3d' : '2d'}
      data-drive-heading={isNavigating && is3DView ? Math.round(driveHeadingDeg) : 0}
      data-alarm-ringing={isAlarmRinging ? 'true' : 'false'}
      data-pinning={pinningTarget ? 'active' : 'idle'}
      className={`relative flex-1 min-h-[480px] lg:min-h-0 bg-slate-200 dark:bg-slate-900 overflow-hidden ${
        isNavigating ? 'order-first lg:order-none' : ''
      } ${pinningTarget ? 'safehaul-map-pinning' : ''}`}
    >
      <div className="absolute inset-0 overflow-hidden z-0 isolation-auto">
        <div
          className={`safehaul-map-3d-wrap ${
            isNavigating && is3DView ? 'safehaul-map-3d-active' : ''
          }`}
          style={
            isNavigating && is3DView
              ? ({
                  '--map-rot': `${-Math.round(driveHeadingDeg)}deg`,
                  '--map-counter-rot': `${Math.round(driveHeadingDeg)}deg`,
                } as React.CSSProperties)
              : undefined
          }
        >
          <div
            ref={mapContainerRef}
            data-testid="leaflet-map"
            className="w-full h-full min-h-[480px]"
          />
        </div>
      </div>

      {/* Interactive Map Pinpointing Prompt */}
      {pinningLabel && (
        <div
          role="status"
          data-testid="map-pin-banner"
          className="absolute top-3 left-1/2 -translate-x-1/2 z-[405] bg-slate-900 text-white border border-sky-400 rounded-xl px-4 py-2 shadow-lg flex items-center gap-3 text-xs whitespace-nowrap"
        >
          <span
            className="w-5 h-5 rounded-full text-[11px] font-bold text-white flex items-center justify-center shrink-0"
            style={{ backgroundColor: pinningLabel.bg }}
            aria-hidden="true"
          >
            {pinningLabel.badge}
          </span>
          <span className="font-semibold">
            Click anywhere on map to pinpoint {pinningLabel.name}
          </span>
          <button
            type="button"
            onClick={onCancelPinning}
            className="px-2 py-1 rounded-md bg-slate-700 hover:bg-slate-600 text-slate-100 font-semibold cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Quick Start Live Navigation Trigger on Map when idle */}
      {analysis && !isNavigating && activeRoute && (
        <div className="absolute top-3 left-14 z-[400]">
          <button
            type="button"
            onClick={() => onStartDirection(activeRoute.id)}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-md border border-emerald-500 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Navigation className="w-3.5 h-3.5" aria-hidden="true" />
            Start Navigation ({activeRoute.name})
          </button>
        </div>
      )}

      {/* CLEAN GOOGLE-MAPS DRIVE HUD: Only Turn Pill/Card (when turning) + Hazard Alert + All-Clear / Arrived */}
      {analysis && isNavigating && activeRoute && remainingMetrics && (
        <div
          data-testid="nav-hud"
          className="absolute top-3 left-14 right-3 sm:right-auto sm:max-w-[400px] z-[401] space-y-2 pointer-events-none"
        >
          {/* Arrived at Destination Celebration Card */}
          {gpsProjection?.hasArrived && (
            <div
              role="status"
              data-testid="arrived-banner"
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
                    Arrived at {analysis.destination.label}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onStopDirection}
                className="w-full py-2 rounded-lg bg-white text-emerald-900 font-bold text-xs hover:bg-emerald-50 cursor-pointer"
              >
                Finish Navigation
              </button>
            </div>
          )}

          {/* Hazard Alert Card: ONLY appears when a real hazard exists (+ Stop Alarm + Safest Route Switch) */}
          {activeHazardAlert && !gpsProjection?.hasArrived && (
            <div
              role="alert"
              data-testid="hazard-beep-banner"
              className={`pointer-events-auto px-3.5 py-3 rounded-xl border-2 shadow-2xl space-y-2 text-xs ${
                activeHazardAlert.level === 'No Travel' ||
                activeHazardAlert.level === 'Severe'
                  ? 'bg-red-950/95 border-red-400 text-red-50'
                  : activeHazardAlert.level === 'Moderate'
                  ? 'bg-amber-950/95 border-amber-400 text-amber-50'
                  : 'bg-orange-950/95 border-orange-400 text-orange-50'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <ShieldAlert className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-extrabold uppercase tracking-wide text-[11px] text-white">
                      {activeHazardAlert.level === 'Moderate'
                        ? 'WEATHER CAUTION'
                        : 'DANGER AHEAD'}{' '}
                      · {activeHazardAlert.title}
                    </div>
                    <p className="text-[11px] text-slate-100 leading-snug mt-0.5">
                      {activeHazardAlert.detail}
                    </p>
                    {activeHazardAlert.roadHazard && (
                      <p className="text-[11px] font-semibold text-amber-200 leading-snug mt-0.5">
                        Aage rasta band hai ya road issue hai — aap safe alternate rasta select kar saktay hain, baqi aap ki marzi hai.
                      </p>
                    )}
                    {activeHazardAlert.exactLat !== undefined &&
                      activeHazardAlert.exactLon !== undefined && (
                        <p className="text-[10px] font-mono text-amber-200/90 mt-0.5">
                          Exact Point: {activeHazardAlert.exactLat.toFixed(4)},{' '}
                          {activeHazardAlert.exactLon.toFixed(4)}
                        </p>
                      )}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {isAlarmRinging && (
                  <button
                    type="button"
                    data-testid="stop-alarm-btn"
                    onClick={onStopHazardAlarm}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-[11px] inline-flex items-center gap-1.5 shadow-sm cursor-pointer animate-pulse"
                  >
                    <BellOff className="w-3.5 h-3.5" aria-hidden="true" />
                    Stop Alarm
                  </button>
                )}

                {activeHazardAlert.exactLat !== undefined &&
                  activeHazardAlert.exactLon !== undefined && (
                    <button
                      type="button"
                      data-testid="locate-hazard-btn"
                      onClick={() => {
                        setFollowTruck(false);
                        mapRef.current?.setView(
                          [activeHazardAlert.exactLat!, activeHazardAlert.exactLon!],
                          14,
                          { animate: true }
                        );
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-white/25 text-white font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
                      Locate Hazard
                    </button>
                  )}

                {activeHazardAlert.roadHazard && onDetourAroundHazard && (
                  <button
                    type="button"
                    data-testid="live-detour-btn"
                    disabled={isDetourLoading}
                    onClick={() => onDetourAroundHazard(activeHazardAlert.roadHazard!)}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-bold text-[11px] inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
                  >
                    <Route className="w-3.5 h-3.5" aria-hidden="true" />
                    {isDetourLoading ? 'Calculating Detour...' : 'Select Alternate Safe Route'}
                  </button>
                )}

                {activeHazardAlert.roadHazard && onKeepCurrentRoute && (
                  <button
                    type="button"
                    data-testid="live-keep-route-btn"
                    onClick={() => onKeepCurrentRoute(activeHazardAlert.roadHazard!.id)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 border border-white/25 text-slate-100 font-semibold text-[11px] cursor-pointer"
                  >
                    Keep Current Route
                  </button>
                )}

                {saferAlternative && (
                  <button
                    type="button"
                    data-testid="switch-safest-route-btn"
                    onClick={() => onSwitchToSafestRoute(saferAlternative.route.id)}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
                  >
                    <Route className="w-3.5 h-3.5" aria-hidden="true" />
                    Switch to {saferAlternative.route.name} ({saferAlternative.saferMaxLevel})
                  </button>
                )}

                {liveGps && !saferAlternative && !activeHazardAlert.roadHazard && (
                  <button
                    type="button"
                    disabled={isRerouting}
                    onClick={onRerouteFromGps}
                    className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${isRerouting ? 'animate-spin' : ''}`}
                    />
                    Reroute
                  </button>
                )}
              </div>
            </div>
          )}

          {/* All Clear Banner when Hazard Clears */}
          {allClearNotice && !activeHazardAlert && (
            <div
              role="status"
              data-testid="all-clear-banner"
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
                onClick={onDismissAllClear}
                className="text-[11px] font-semibold text-emerald-200 hover:text-white underline shrink-0 cursor-pointer"
              >
                OK
              </button>
            </div>
          )}

          {/* Clean Google-Maps Turn Card with advance forward km + upcoming Left/Right/U-turn */}
          {!gpsProjection?.hasArrived &&
            (showExpandedTurnCard ? (
              <div className="pointer-events-auto rounded-xl bg-emerald-700/95 text-white px-3.5 py-2.5 shadow-xl border border-emerald-500/70 space-y-1.5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-white/15 border border-white/25 text-white flex items-center justify-center shrink-0">
                    <ManeuverGlyph
                      maneuverType={currentNavStep?.step.maneuverType}
                      maneuverModifier={currentNavStep?.step.maneuverModifier}
                      className="w-6 h-6"
                    />
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-extrabold font-mono text-white tracking-tight">
                        {guidanceCopy.primaryDistanceLabel}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-emerald-100 whitespace-nowrap">
                        Step {(currentNavStep?.index ?? 0) + 1}/
                        {currentNavStep?.total ?? 1}
                      </span>
                    </div>
                    <p className="font-display text-sm font-bold text-white leading-snug mt-0.5">
                      {guidanceCopy.primaryInstruction}
                    </p>
                  </div>
                </div>

                {currentNavStep?.thenStep && (
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-emerald-600/80 text-[11px] text-emerald-50">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-bold uppercase text-emerald-200 shrink-0">
                        Then
                      </span>
                      <ManeuverGlyph
                        maneuverType={currentNavStep.thenStep.maneuverType}
                        maneuverModifier={currentNavStep.thenStep.maneuverModifier}
                        className="w-3.5 h-3.5 shrink-0"
                      />
                      <span className="truncate font-medium">
                        {currentNavStep.thenStep.instruction}
                      </span>
                    </div>
                    {!gpsProjection && activeRoute.steps.length > 1 && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={manualStepIdx <= 0}
                          onClick={() =>
                            setManualStepIdx((i) => Math.max(0, i - 1))
                          }
                          aria-label="Previous turn step"
                          className="p-0.5 rounded bg-emerald-800 hover:bg-emerald-900 disabled:opacity-40 cursor-pointer"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          disabled={manualStepIdx >= activeRoute.steps.length - 1}
                          onClick={() =>
                            setManualStepIdx((i) =>
                              Math.min(activeRoute.steps.length - 1, i + 1)
                            )
                          }
                          aria-label="Next turn step"
                          className="p-0.5 rounded bg-emerald-800 hover:bg-emerald-900 disabled:opacity-40 cursor-pointer"
                        >
                          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {gpsStatus === 'error' && gpsError && (
                  <div className="pt-1 border-t border-emerald-600/70 text-[10px] text-amber-200 flex items-center justify-between gap-2">
                    <span className="truncate">{gpsError}</span>
                    <button
                      type="button"
                      onClick={onRetryGps}
                      className="font-bold text-white underline shrink-0 cursor-pointer"
                    >
                      Retry GPS
                    </button>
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
                  maneuverType={currentNavStep?.step.maneuverType}
                  maneuverModifier={currentNavStep?.step.maneuverModifier}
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

      {/* Top-Right: Full Controls in Planning Mode; Clean Auto-Hiding Pill in Drive Mode */}
      {analysis && (
        <div className="hidden md:flex absolute top-3 right-3 z-[400] flex-col items-end gap-2 max-w-[335px]">
          {!isNavigating ? (
            <div className="hidden md:flex bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 rounded-xl p-1.5 shadow-sm flex-wrap items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setShowHeatmap((v) => !v)}
                aria-pressed={showHeatmap}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  showHeatmap
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                Heatmap
              </button>

              {showHeatmap && (
                <div
                  role="group"
                  aria-label="Heatmap metric"
                  className="flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg"
                >
                  {(
                    [
                      { id: 'risk', label: 'Risk', active: 'bg-emerald-600 text-white' },
                      { id: 'wind', label: 'Wind', active: 'bg-sky-600 text-white' },
                      { id: 'rain', label: 'Rain', active: 'bg-blue-600 text-white' },
                      { id: 'snow', label: 'Snow', active: 'bg-indigo-600 text-white' },
                    ] as { id: HeatmapLayerMode; label: string; active: string }[]
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setHeatmapMode(m.id)}
                      className={`px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        heatmapMode === m.id
                          ? `${m.active} shadow-xs`
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowAllCheckpoints((v) => !v)}
                aria-pressed={showAllCheckpoints}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  showAllCheckpoints
                    ? 'bg-indigo-600 border-indigo-600 text-white'
                    : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
                }`}
              >
                {showAllCheckpoints ? 'All Checkpoints' : 'Active Route Pins'}
              </button>

              <span
                title="Map switches automatically between Day (6 AM–6 PM) and Night (6 PM–6 AM)"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap"
              >
                {mapIsNight ? (
                  <Moon className="w-3 h-3 text-indigo-400" aria-hidden="true" />
                ) : (
                  <Sun className="w-3 h-3 text-amber-500" aria-hidden="true" />
                )}
                {mapIsNight ? 'Auto Night' : 'Auto Day'}
              </span>
            </div>
          ) : (
            <div className="flex flex-col items-end gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowNavWeatherPeek((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-slate-900/90 text-white border border-slate-700 shadow-md text-[11px] font-semibold cursor-pointer"
                >
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{
                      backgroundColor:
                        RISK_COLORS[liveWeatherTelemetry?.risk.level ?? 'Low'].hex,
                    }}
                  />
                  <span>{liveWeatherTelemetry?.risk.level ?? safetyBoxStatus.label}</span>
                  <span className="font-mono text-slate-300">
                    {(liveWeatherTelemetry?.windMph ?? activeWeatherCp?.weather.windMph ?? 0).toFixed(0)} mph
                  </span>
                </button>
                <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300 shadow-sm">
                  {mapIsNight ? (
                    <Moon className="w-3 h-3 text-indigo-400" aria-hidden="true" />
                  ) : (
                    <Sun className="w-3 h-3 text-amber-500" aria-hidden="true" />
                  )}
                  {mapIsNight ? 'Night' : 'Day'}
                </span>
              </div>

              {/* Compact Right-Side Live Weather Telemetry Box (Always visible in Drive Mode) */}
              {liveWeatherTelemetry && (
                <div
                  data-testid="live-right-weather-box"
                  className="w-[218px] bg-slate-950/90 text-white border border-slate-700/90 rounded-xl p-2.5 shadow-xl space-y-1.5 backdrop-blur-xs"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-sky-300">
                      Live Weather
                    </span>
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-extrabold text-white"
                      style={{
                        backgroundColor:
                          RISK_COLORS[liveWeatherTelemetry.risk.level].hex,
                      }}
                    >
                      {liveWeatherTelemetry.risk.level}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1 font-mono text-[10px] tabular-nums">
                    <div className="bg-slate-900/90 rounded px-1.5 py-1">
                      <span className="text-slate-400">Wind </span>
                      <strong>{liveWeatherTelemetry.windMph.toFixed(0)} mph</strong>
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
                    {liveWeatherTelemetry.conditionLabel} ·{' '}
                    {liveWeatherTelemetry.risk.reason}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Safety & Weather Detail Card: Only shown in Planning mode, or when driver taps Weather chip */}
          {(!isNavigating || showNavWeatherPeek) && (
            <div
              data-testid="safety-status-box"
              className={`w-full md:w-[315px] bg-white/95 dark:bg-slate-900/95 border-2 ${safetyBoxStatus.borderClass} rounded-xl p-3 shadow-md space-y-2`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Safety &amp; Weather
                  </span>
                  <button
                    type="button"
                    onClick={onRefreshWeather}
                    disabled={isLoading}
                    aria-label="Refresh live weather and road hazards"
                    title="Refresh live weather"
                    className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-sky-600 dark:text-sky-400 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <span
                    className="px-2.5 py-0.5 rounded-full text-xs font-bold text-white shadow-xs"
                    style={{ backgroundColor: safetyBoxStatus.badgeBg }}
                  >
                    {safetyBoxStatus.label}
                  </span>
                  {isNavigating && (
                    <button
                      type="button"
                      onClick={() => setShowNavWeatherPeek(false)}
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
                <div
                  data-testid="live-weather-telemetry"
                  className="grid grid-cols-3 gap-1.5 px-2 py-1.5 rounded-lg bg-slate-100/90 dark:bg-slate-800/90 text-[10px] font-mono tabular-nums"
                >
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
                      title={level}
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

              <div className="flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800 text-[11px]">
                <span className="text-slate-600 dark:text-slate-400">
                  Hazard Alarm:{' '}
                  <strong
                    className={
                      hazardBeepEnabled
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-500'
                    }
                  >
                    {hazardBeepEnabled ? 'Armed' : 'Muted'}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => onTestHazardBeep(safetyBoxStatus.level)}
                  className="font-semibold text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
                >
                  Test Beep
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Google Maps Floating Recenter Button during active navigation */}
      {analysis && activeRoute && isNavigating && (
        <button
          type="button"
          data-testid="live-recenter-btn"
          onClick={() => {
            setFollowTruck(true);
            const map = mapRef.current;
            if (map && activeRoute.geometry.length > 0) {
              const previewStep =
                activeRoute.steps[manualStepIdx] || activeRoute.steps[0];
              const previewPos = interpolateRoutePositionAtMile(
                activeRoute.geometry,
                activeRoute.summary.totalMiles,
                previewStep?.startMile ?? 0
              );
              const target: [number, number] =
                liveGps && gpsProjection && !gpsProjection.isOffRoute
                  ? [gpsProjection.snappedLat, gpsProjection.snappedLon]
                  : liveGps
                  ? [liveGps.lat, liveGps.lon]
                  : [previewPos.lat, previewPos.lon];
              const bearing = liveGps
                ? liveGps.headingDeg ??
                  gpsProjection?.segmentBearingDeg ??
                  previewPos.bearingDeg
                : previewPos.bearingDeg;
              const aheadCam = projectPointAhead(
                target[0],
                target[1],
                bearing,
                0.045
              );
              map.stop();
              map.invalidateSize({ animate: false });
              map.setView(aheadCam, 17, { animate: true });
            }
          }}
          aria-label="Recenter on live location and track"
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

      {/* Clean Bottom Google-Maps Drive Bar (during Navigation) OR Speed Tracker */}
      {analysis && activeRoute && remainingMetrics && isNavigating ? (
        <div
          data-testid="live-speed-tracker"
          className="absolute bottom-3 left-3 right-3 sm:left-1/2 sm:-translate-x-1/2 sm:w-auto sm:min-w-[515px] z-[401] bg-slate-900/95 text-white border border-slate-700 rounded-2xl px-3.5 py-2.5 shadow-2xl flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5 font-mono tabular-nums">
            <div className="flex items-center gap-2">
              <div className="flex items-baseline gap-1">
                <Gauge
                  className={`w-3.5 h-3.5 self-center ${
                    liveSpeedInfo.isTrafficSlowdown
                      ? 'text-red-400'
                      : liveSpeedInfo.isWeatherSlowdown
                      ? 'text-amber-400'
                      : 'text-sky-400'
                  }`}
                  aria-hidden="true"
                />
                <span
                  data-testid="live-speed-mph"
                  className={`text-xl font-extrabold ${
                    liveSpeedInfo.displayMph !== null &&
                    liveSpeedInfo.displayMph > liveSpeedInfo.speedLimitMph + 5
                      ? 'text-red-400'
                      : 'text-white'
                  }`}
                >
                  {liveSpeedInfo.displayMph !== null
                    ? liveSpeedInfo.displayMph
                    : '--'}
                </span>
                <span className="text-[10px] text-slate-400">
                  mph (
                  {liveSpeedInfo.displayMph !== null
                    ? `${mphToKmh(liveSpeedInfo.displayMph)} km/h`
                    : '--'}
                  )
                </span>
              </div>
              <div
                title="Road speed limit"
                className="px-1.5 py-0.5 rounded bg-white text-slate-950 border-2 border-slate-900 text-[9px] font-black leading-tight text-center shadow-xs"
              >
                <div className="text-[7px] uppercase tracking-tighter text-slate-600">
                  LIMIT
                </div>
                <div>{liveSpeedInfo.speedLimitMph}</div>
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
              onClick={onToggle3DView}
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
              onClick={onToggleVoice}
              aria-pressed={voiceEnabled}
              aria-label={voiceEnabled ? 'Mute voice' : 'Enable voice'}
              className={`p-1.5 rounded-lg border text-xs cursor-pointer ${
                voiceEnabled
                  ? 'bg-sky-600 border-sky-500 text-white'
                  : 'bg-slate-800 border-slate-700 text-slate-300'
              }`}
            >
              {voiceEnabled ? (
                <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={onToggleHazardBeep}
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

            <button
              type="button"
              onClick={() => {
                setFollowTruck(true);
                const map = mapRef.current;
                if (map && activeRoute.geometry.length > 0) {
                  const previewStep =
                    activeRoute.steps[manualStepIdx] || activeRoute.steps[0];
                  const previewPos = interpolateRoutePositionAtMile(
                    activeRoute.geometry,
                    activeRoute.summary.totalMiles,
                    previewStep?.startMile ?? 0
                  );
                  const target: [number, number] = liveGps
                    ? [liveGps.lat, liveGps.lon]
                    : [previewPos.lat, previewPos.lon];
                  const bearing = liveGps
                    ? liveGps.headingDeg ??
                      gpsProjection?.segmentBearingDeg ??
                      previewPos.bearingDeg
                    : previewPos.bearingDeg;
                  const aheadCam = projectPointAhead(
                    target[0],
                    target[1],
                    bearing,
                    0.065
                  );
                  map.setView(aheadCam, 17, { animate: true });
                }
              }}
              aria-label="Center truck in drive view"
              className="p-1.5 rounded-lg border bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 cursor-pointer"
            >
              <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => {
                const map = mapRef.current;
                if (map && analysis) {
                  setFollowTruck(false);
                  map.fitBounds(L.latLngBounds(analysis.bounds[0], analysis.bounds[1]), {
                    paddingTopLeft: [24, 24],
                    paddingBottomRight: [24, 96],
                  });
                }
              }}
              aria-label="Overview entire corridor"
              className="p-1.5 rounded-lg border bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700 cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={onStopDirection}
              aria-label="Stop navigation"
              className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
            >
              <Square className="w-3 h-3" aria-hidden="true" />
              Exit
            </button>
          </div>
        </div>
      ) : null}

      {/* Compact Risk Legend (Planning Mode only) */}
      {analysis && !isNavigating && (
        <div className="hidden sm:flex absolute bottom-24 left-3 z-[400] bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 shadow-sm items-center gap-3 text-xs">
          {RISK_LEGEND_ITEMS.map((level) => (
            <span
              key={level}
              className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap"
            >
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: RISK_COLORS[level].hex }}
                aria-hidden="true"
              />
              {level}
            </span>
          ))}
        </div>
      )}

      {/* Bottom 48-Hour Weather Heatmap Slider (Planning Mode only so Drive map stays clean) */}
      {analysis && !isNavigating && showHeatmap && (
        <div
          data-testid="heatmap-slider-panel"
          className="absolute bottom-3 left-3 right-3 lg:left-6 lg:right-6 max-w-2xl mx-auto z-[400] bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 rounded-xl px-4 py-2.5 shadow-md"
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setIsPlaying((p) => !p)}
              aria-label={
                isPlaying
                  ? 'Pause 48-hour weather forecast'
                  : 'Play 48-hour weather forecast'
              }
              className="w-8 h-8 rounded-lg bg-sky-600 text-white hover:bg-sky-700 flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              {isPlaying ? (
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
              )}
            </button>

            <div className="flex-1 min-w-0 space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  48h Forecast Heatmap
                </span>
                <span
                  data-testid="heatmap-timestamp"
                  className="font-mono tabular-nums font-medium text-sky-700 dark:text-sky-400 truncate"
                >
                  +{heatmapHour}h · {activeForecastLabel}
                </span>
              </div>
              {showHeatmap && (heatmapMode === 'rain' || heatmapMode === 'snow') && !heatmapHasPrecipitation && (
                <p data-testid="heatmap-no-precipitation" className="text-[11px] leading-tight text-sky-700 dark:text-sky-300">
                {heatmapMode === 'rain' ? 'No rain in this hour - the layer is working, there is just no rain to show.' : 'No snow in this hour - the layer is working, there is just no snow to show.'}
                </p>
              )}
              <input
                type="range"
                min={0}
                max={maxHour}
                step={1}
                value={heatmapHour}
                onChange={(e) => {
                  setIsPlaying(false);
                  setHeatmapHour(Number(e.target.value));
                }}
                aria-label="48-hour weather forecast hour"
                className="w-full accent-sky-600 cursor-pointer h-1.5"
              />
            </div>
          </div>
        </div>
      )}

      {/* Empty Map Guidance Overlay before first analysis */}
      {!analysis && !isLoading && !pinningTarget && (
        <div className="pointer-events-none absolute bottom-6 left-6 right-6 flex justify-center z-[400]">
          <div className="bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 rounded-xl px-4 py-3 shadow-sm text-xs text-slate-700 dark:text-slate-300 max-w-lg text-center">
            Enter From and To on the left, click Pin to drop markers on the map, or add unlimited Stops before analyzing 3 safe truck corridors.
          </div>
        </div>
      )}
    </section>
  );
};
