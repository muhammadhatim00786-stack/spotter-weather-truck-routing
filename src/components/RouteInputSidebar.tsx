import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiUrl } from '../lib/api.ts';
import {
  ArrowUp,
  ArrowUpDown,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  Crosshair,
  Flag,
  Loader2,
  LocateFixed,
  Navigation,
  Plus,
  X,
} from 'lucide-react';
import {
  RISK_COLORS,
  formatDuration,
  type AnalysisResponse,
  type CheckpointIntervalMiles,
  type DirectionStep,
} from '../lib/riskEngine';
import {
  isSamePinTarget,
  milesToKm,
  type GpsRouteProjection,
  type LocationInputValue,
  type PinTarget,
} from '../lib/routeGeometry';
import type { GpsNavigationStatus } from '../App';

export type { LocationInputValue };

interface GeocodeHit {
  label: string;
  lat: number;
  lon: number;
}

interface RouteInputSidebarProps {
  origin: LocationInputValue;
  stops: LocationInputValue[];
  destination: LocationInputValue;
  departureTime: string;
  loadWeightLbs: number;
  checkpointInterval: CheckpointIntervalMiles;
  onChangeOrigin: (val: LocationInputValue) => void;
  onAddStop: () => void;
  onChangeStop: (index: number, val: LocationInputValue) => void;
  onRemoveStop: (index: number) => void;
  onMoveStop: (index: number, direction: -1 | 1) => void;
  onChangeDestination: (val: LocationInputValue) => void;
  onChangeDepartureTime: (val: string) => void;
  onChangeLoadWeight: (val: number) => void;
  onChangeCheckpointInterval: (val: CheckpointIntervalMiles) => void;
  onSwapLocations: () => void;
  onUseCurrentGps: (target: PinTarget) => void;
  locatingTarget: PinTarget | null;
  pinningTarget: PinTarget | null;
  onStartPinning: (target: PinTarget) => void;
  onAnalyze: (
    overrideOrigin?: LocationInputValue,
    overrideDest?: LocationInputValue,
    keepNavigationActive?: boolean,
    overrideStops?: LocationInputValue[]
  ) => void;
  isLoading: boolean;
  error: string | null;
  onDismissError: () => void;
  analysis: AnalysisResponse | null;
  selectedRouteId: string;
  onSelectRoute: (routeId: string) => void;
  onOpenCheckpointLog: (routeId: string) => void;
  isNavigating: boolean;
  gpsStatus: GpsNavigationStatus;
  gpsProjection: GpsRouteProjection | null;
  onStartDirection: (routeId: string) => void;
  onStopDirection: () => void;
  onInspectStep: (step: DirectionStep) => void;
}

const WEIGHT_PRESETS = [
  { label: '15k', value: 15000 },
  { label: '35k', value: 35000 },
  { label: '45k', value: 45000 },
  { label: '80k', value: 80000 },
];

const LocationAutocomplete: React.FC<{
  id: string;
  label: string;
  placeholder: string;
  value: LocationInputValue;
  onChange: (val: LocationInputValue) => void;
  badgeText: string;
  badgeColor: string;
  rightAction?: React.ReactNode;
}> = ({
  id,
  label,
  placeholder,
  value,
  onChange,
  badgeText,
  badgeColor,
  rightAction,
}) => {
  const [suggestions, setSuggestions] = useState<GeocodeHit[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const skipNextFetchRef = useRef(false);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (skipNextFetchRef.current) {
      skipNextFetchRef.current = false;
      return;
    }
    const q = value.label.trim();
    if (q.length < 2 || (value.lat !== undefined && value.lon !== undefined)) {
      setSuggestions([]);
      return;
    }

    const timer = setTimeout(async () => {
      setIsSearching(true);
      try {
        const res = await fetch(apiUrl(`/api/geocode?q=${encodeURIComponent(q)}`));
        if (res.ok) {
          const data = (await res.json()) as { results?: GeocodeHit[] };
          setSuggestions(data.results || []);
          setIsOpen((data.results || []).length > 0);
        }
      } catch {
        // Ignore transient autocomplete errors; submit geocodes directly
      } finally {
        setIsSearching(false);
      }
    }, 320);

    return () => clearTimeout(timer);
  }, [value.label, value.lat, value.lon]);

  const hasPinnedCoords = value.lat !== undefined && value.lon !== undefined;

  return (
    <div ref={containerRef} className="relative">
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <label
          htmlFor={id}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300"
        >
          <span
            className="w-4 h-4 rounded-full text-[10px] font-bold text-white inline-flex items-center justify-center shrink-0"
            style={{ backgroundColor: badgeColor }}
            aria-hidden="true"
          >
            {badgeText}
          </span>
          <span>{label}</span>
          {hasPinnedCoords && (
            <span className="text-[10px] font-mono font-medium text-emerald-700 dark:text-emerald-400">
              Pinned
            </span>
          )}
        </label>
        {rightAction}
      </div>
      <div className="relative flex items-center">
        <input
          id={id}
          type="text"
          value={value.label}
          placeholder={placeholder}
          autoComplete="off"
          onChange={(e) => onChange({ ...value, label: e.target.value, lat: undefined, lon: undefined })}
          onFocus={() => {
            if (suggestions.length > 0) setIsOpen(true);
          }}
          className="w-full h-10 pl-3 pr-8 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600 focus:ring-1 focus:ring-sky-600"
        />
        {isSearching && (
          <Loader2
            className="w-3.5 h-3.5 text-slate-400 animate-spin absolute right-3"
            aria-hidden="true"
          />
        )}
      </div>

      {isOpen && suggestions.length > 0 && (
        <ul
          role="listbox"
          aria-label={`${label} suggestions`}
          className="absolute z-40 mt-1 w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg shadow-lg max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-700"
        >
          {suggestions.map((hit, i) => (
            <li key={`${hit.lat}-${hit.lon}-${i}`}>
              <button
                type="button"
                onClick={() => {
                  skipNextFetchRef.current = true;
                  onChange({ ...value, label: hit.label, lat: hit.lat, lon: hit.lon });
                  setIsOpen(false);
                }}
                className="w-full text-left px-3 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
              >
                {hit.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export const RouteInputSidebar: React.FC<RouteInputSidebarProps> = ({
  origin,
  stops,
  destination,
  departureTime,
  loadWeightLbs,
  checkpointInterval,
  onChangeOrigin,
  onAddStop,
  onChangeStop,
  onRemoveStop,
  onMoveStop,
  onChangeDestination,
  onChangeDepartureTime,
  onChangeLoadWeight,
  onChangeCheckpointInterval,
  onSwapLocations,
  onUseCurrentGps,
  locatingTarget,
  pinningTarget,
  onStartPinning,
  onAnalyze,
  isLoading,
  error,
  onDismissError,
  analysis,
  selectedRouteId,
  onSelectRoute,
  onOpenCheckpointLog,
  isNavigating,
  gpsStatus,
  gpsProjection,
  onStartDirection,
  onStopDirection,
  onInspectStep,
}) => {
  const weightInputRef = useRef<HTMLInputElement>(null);
  const [weightDraft, setWeightDraft] = useState<string>(String(loadWeightLbs));
  const [isCustomWeightMode, setIsCustomWeightMode] = useState<boolean>(
    !WEIGHT_PRESETS.some((p) => p.value === loadWeightLbs)
  );
  const [sidebarTab, setSidebarTab] = useState<'routes' | 'directions'>('routes');
  const activeStepButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (isNavigating) {
      setSidebarTab('directions');
    } else {
      setSidebarTab('routes');
    }
  }, [isNavigating]);

  const activeRoute = useMemo(() => {
    if (!analysis) return null;
    return (
      analysis.routes.find((r) => r.id === selectedRouteId) ||
      analysis.routes[0] ||
      null
    );
  }, [analysis, selectedRouteId]);

  const activeStepIndex = gpsProjection?.currentStepIndex ?? 0;

  useEffect(() => {
    if (isNavigating && gpsStatus === 'active' && sidebarTab === 'directions') {
      activeStepButtonRef.current?.scrollIntoView({
        block: 'nearest',
      });
    }
  }, [isNavigating, gpsStatus, sidebarTab, activeStepIndex]);

  useEffect(() => {
    setWeightDraft(String(loadWeightLbs));
    if (!WEIGHT_PRESETS.some((p) => p.value === loadWeightLbs)) {
      setIsCustomWeightMode(true);
    }
  }, [loadWeightLbs]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onAnalyze();
  };

  const handleManualWeightChange = (raw: string) => {
    const cleaned = raw.replace(/[^\d]/g, '');
    setWeightDraft(cleaned);
    setIsCustomWeightMode(true);
    if (cleaned === '') {
      onChangeLoadWeight(0);
    } else {
      const parsed = Math.min(160000, Number(cleaned));
      onChangeLoadWeight(parsed);
    }
  };

  const activePresetMatch =
    !isCustomWeightMode && WEIGHT_PRESETS.some((p) => p.value === loadWeightLbs);

  const renderWaypointActions = (target: PinTarget, name: string) => {
    const isLocating = isSamePinTarget(locatingTarget, target);
    const isPinning = isSamePinTarget(pinningTarget, target);

    return (
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={isLocating}
          onClick={() => onUseCurrentGps(target)}
          title={`Use current GPS location for ${name}`}
          aria-label={`Use current GPS location for ${name}`}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold text-sky-700 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/60 disabled:opacity-60 cursor-pointer"
        >
          {isLocating ? (
            <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
          ) : (
            <LocateFixed className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span>Current</span>
        </button>

        <button
          type="button"
          onClick={() => onStartPinning(target)}
          aria-pressed={isPinning}
          aria-label={isPinning ? `Cancel pinning ${name}` : `Pin ${name} on map`}
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
            isPinning
              ? 'bg-sky-600 text-white'
              : 'text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700'
          }`}
        >
          <Crosshair className="w-3 h-3" aria-hidden="true" />
          <span>{isPinning ? 'Click Map...' : 'Pin'}</span>
        </button>
      </div>
    );
  };

  return (
    <aside className="w-full lg:w-[405px] xl:w-[425px] shrink-0 bg-white dark:bg-slate-900 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 flex flex-col lg:h-full lg:overflow-y-auto">
      <div className="px-4 py-4 lg:px-5 lg:py-5 bg-gradient-to-br from-sky-50/90 via-white to-indigo-50/60 dark:from-slate-900 dark:via-slate-900 dark:to-slate-800/80 border-b border-slate-200 dark:border-slate-800 space-y-1">
        <h1 className="font-display text-lg font-bold text-slate-900 dark:text-white text-balance">
          Weather-Aware Dispatch Planner
        </h1>
        <p className="text-xs text-slate-600 dark:text-slate-400">
          Set From, any Stops, and To by search, Current GPS, or Pin on Map.
        </p>
      </div>

      <div className="p-4 lg:p-5 space-y-5">
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div className="space-y-3">
            <LocationAutocomplete
              id="from-input"
              label="From"
              placeholder="Starting city, terminal, or pin on map"
              value={origin}
              onChange={onChangeOrigin}
              badgeText="A"
              badgeColor="#0F172A"
              rightAction={renderWaypointActions('from', 'From')}
            />

            {/* Unlimited Intermediate Stops */}
            {stops.map((stop, idx) => (
              <div
                key={stop.id || `stop-${idx}`}
                className="pl-2.5 border-l-2 border-indigo-400 dark:border-indigo-500 space-y-1"
              >
                <LocationAutocomplete
                  id={`stop-input-${idx}`}
                  label={`Stop ${idx + 1}`}
                  placeholder={`Stop ${idx + 1} city or pin on map`}
                  value={stop}
                  onChange={(val) => onChangeStop(idx, val)}
                  badgeText={String(idx + 1)}
                  badgeColor="#4F46E5"
                  rightAction={
                    <div className="flex items-center gap-1">
                      {renderWaypointActions({ stopIndex: idx }, `Stop ${idx + 1}`)}
                      {stops.length > 1 && (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => onMoveStop(idx, -1)}
                            aria-label={`Move Stop ${idx + 1} up`}
                            className="p-0.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 cursor-pointer"
                          >
                            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === stops.length - 1}
                            onClick={() => onMoveStop(idx, 1)}
                            aria-label={`Move Stop ${idx + 1} down`}
                            className="p-0.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 cursor-pointer"
                          >
                            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveStop(idx)}
                        aria-label={`Remove Stop ${idx + 1}`}
                        className="p-0.5 rounded text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/60 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  }
                />
              </div>
            ))}

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <button
                type="button"
                onClick={onAddStop}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 px-2.5 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800/80 transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add Stop
              </button>

              <button
                type="button"
                onClick={onSwapLocations}
                aria-label="Swap From and To"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <ArrowUpDown className="w-3.5 h-3.5" aria-hidden="true" />
                Swap
              </button>
            </div>

            <LocationAutocomplete
              id="to-input"
              label="To"
              placeholder="Destination city, hub, or pin on map"
              value={destination}
              onChange={onChangeDestination}
              badgeText="B"
              badgeColor="#0284C7"
              rightAction={renderWaypointActions('to', 'To')}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-7">
              <label
                htmlFor="departure-input"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Departure Time
              </label>
              <input
                id="departure-input"
                type="datetime-local"
                value={departureTime}
                onChange={(e) => onChangeDepartureTime(e.target.value)}
                className="w-full h-10 px-2.5 text-xs font-mono text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600 focus:ring-1 focus:ring-sky-600"
              />
            </div>

            <div className="sm:col-span-5">
              <label
                htmlFor="weight-input"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5"
              >
                Load Weight (lbs)
              </label>
              <div className="relative flex items-center">
                <input
                  ref={weightInputRef}
                  id="weight-input"
                  type="text"
                  inputMode="numeric"
                  value={weightDraft}
                  placeholder="Enter lbs"
                  onChange={(e) => handleManualWeightChange(e.target.value)}
                  onBlur={() => {
                    if (weightDraft === '') {
                      setWeightDraft('0');
                    }
                  }}
                  className="w-full h-10 pl-3 pr-9 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600 focus:ring-1 focus:ring-sky-600"
                />
                <span className="absolute right-2.5 text-[11px] font-mono text-slate-400 pointer-events-none">
                  lbs
                </span>
              </div>
            </div>
          </div>

          <div className="space-y-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Quick Load
              </span>
              <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-900/80 rounded-lg">
                {WEIGHT_PRESETS.map((preset) => {
                  const selected =
                    activePresetMatch && loadWeightLbs === preset.value;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => {
                        setIsCustomWeightMode(false);
                        setWeightDraft(String(preset.value));
                        onChangeLoadWeight(preset.value);
                      }}
                      className={`px-2 py-1 text-xs font-mono font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        selected
                          ? 'bg-sky-600 text-white shadow-xs'
                          : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setIsCustomWeightMode(true);
                    weightInputRef.current?.focus();
                    weightInputRef.current?.select();
                  }}
                  className={`px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    !activePresetMatch
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Manual
                </button>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <input
                type="range"
                min={0}
                max={80000}
                step={500}
                value={Math.min(80000, loadWeightLbs)}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setIsCustomWeightMode(
                    !WEIGHT_PRESETS.some((p) => p.value === val)
                  );
                  setWeightDraft(String(val));
                  onChangeLoadWeight(val);
                }}
                aria-label="Adjust load weight in pounds"
                className="flex-1 accent-sky-600 cursor-pointer h-1.5"
              />
              <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                {loadWeightLbs > 40000
                  ? '35+ mph wind → Severe'
                  : loadWeightLbs > 30000
                  ? '45+ mph wind → No Travel'
                  : 'Standard wind limits'}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Checkpoints Every
            </span>
            <div
              role="group"
              aria-label="Checkpoint spacing"
              className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
            >
              {([10, 25, 50] as CheckpointIntervalMiles[]).map((miles) => (
                <button
                  key={miles}
                  type="button"
                  onClick={() => onChangeCheckpointInterval(miles)}
                  className={`px-3 py-1.5 text-xs font-mono font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    checkpointInterval === miles
                      ? 'bg-sky-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {miles} mi
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 flex items-start justify-between gap-2 text-xs text-red-800 dark:text-red-200"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={onDismissError}
                className="text-red-700 dark:text-red-300 font-semibold hover:underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          <button
            type="submit"
            disabled={isLoading}
            className="w-full h-11 px-4 text-sm font-semibold text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-60 rounded-lg shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                Checking 3 Corridors &amp; Weather...
              </>
            ) : (
              'Analyze Routes'
            )}
          </button>
        </form>
      </div>

      {/* Analyzed Route Comparison & Turn-by-Turn Directions */}
      {analysis && (
        <div className="border-t border-slate-200 dark:border-slate-800 p-4 lg:p-5 space-y-3 bg-slate-50/70 dark:bg-slate-950/60 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label="Sidebar results view"
              className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-lg"
            >
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'routes'}
                onClick={() => setSidebarTab('routes')}
                className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  sidebarTab === 'routes'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Routes ({analysis.routes.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'directions'}
                onClick={() => setSidebarTab('directions')}
                className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  sidebarTab === 'directions'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Directions ({activeRoute?.steps.length ?? 0})
              </button>
            </div>
            <span className="text-xs font-mono tabular-nums font-medium text-sky-700 dark:text-sky-400 whitespace-nowrap">
              {analysis.stops?.length ? `${analysis.stops.length} stop${analysis.stops.length > 1 ? 's' : ''} · ` : ''}
              {analysis.loadWeightLbs.toLocaleString()} lbs
            </span>
          </div>

          {sidebarTab === 'routes' && (
            <div className="space-y-3" data-testid="route-comparison-list">
              {analysis.routes.map((route) => {
                const isSelected = route.id === selectedRouteId;
                const maxHex = RISK_COLORS[route.summary.maxRiskLevel].hex;

                return (
                  <div
                    key={route.id}
                    className={`rounded-xl border transition-colors ${
                      isSelected
                        ? route.isRecommended
                          ? 'bg-emerald-50/40 dark:bg-emerald-950/30 border-emerald-600 ring-1 ring-emerald-600'
                          : 'bg-sky-50/40 dark:bg-sky-950/30 border-sky-600 ring-1 ring-sky-600'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectRoute(route.id)}
                      aria-pressed={isSelected}
                      className="w-full text-left p-4 space-y-3 cursor-pointer"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className="w-3 h-3 rounded-full shrink-0"
                              style={{ backgroundColor: route.color }}
                              aria-hidden="true"
                            />
                            <span className="font-display text-sm font-bold text-slate-900 dark:text-white">
                              {route.name}
                            </span>
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                              · Rank #{route.rank}
                            </span>
                          </div>
                          {route.isRecommended && (
                            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5 pt-0.5">
                              <CheckCircle2
                                className="w-3.5 h-3.5 shrink-0"
                                aria-hidden="true"
                              />
                              Recommended Safest Route
                            </p>
                          )}
                        </div>

                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap shrink-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: maxHex }}
                            aria-hidden="true"
                          />
                          {route.summary.maxRiskLevel}
                        </span>
                      </div>

                      {route.recommendationReason && (
                        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                          {route.recommendationReason}
                        </p>
                      )}

                      <div className="grid grid-cols-4 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 tabular-nums">
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Distance
                          </div>
                          <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white leading-tight">
                            <div>{route.summary.totalMiles.toFixed(0)} mi</div>
                            <div className="text-[10px] font-normal text-slate-500 dark:text-slate-400">
                              {milesToKm(route.summary.totalMiles).toFixed(0)} km
                            </div>
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Drive Time
                          </div>
                          <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                            {formatDuration(route.summary.durationMinutes)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Severe
                          </div>
                          <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                            {route.summary.severeMiles.toFixed(0)} mi
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            High / Avg
                          </div>
                          <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white">
                            {route.summary.highMiles.toFixed(0)}m ·{' '}
                            {route.summary.averageRisk.toFixed(2)}
                          </div>
                        </div>
                      </div>

                      {(route.summary.noTravelMiles > 0 ||
                        route.summary.weightEscalatedCount > 0 ||
                        route.summary.missingWeatherCount > 0) && (
                        <div className="text-xs text-rose-800 dark:text-rose-300 font-medium pt-1">
                          {route.summary.noTravelMiles > 0 && (
                            <span>
                              No Travel: {route.summary.noTravelMiles.toFixed(1)} mi
                            </span>
                          )}
                          {route.summary.noTravelMiles > 0 &&
                            route.summary.weightEscalatedCount > 0 &&
                            ' · '}
                          {route.summary.weightEscalatedCount > 0 && (
                            <span>
                              {route.summary.weightEscalatedCount} load-escalated checkpoints
                            </span>
                          )}
                          {route.summary.missingWeatherCount > 0 && (
                            <span className="text-amber-700 dark:text-amber-300">
                              {' '}
                              · Forecast missing at {route.summary.missingWeatherCount} checkpoints
                            </span>
                          )}
                        </div>
                      )}
                    </button>

                    <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() =>
                          isNavigating && isSelected
                            ? onStopDirection()
                            : onStartDirection(route.id)
                        }
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                          isNavigating && isSelected
                            ? 'bg-rose-600 hover:bg-rose-700'
                            : 'bg-emerald-600 hover:bg-emerald-700'
                        }`}
                      >
                        <Navigation className="w-3.5 h-3.5" aria-hidden="true" />
                        {isNavigating && isSelected
                          ? 'Stop Navigation'
                          : 'Start Navigation'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenCheckpointLog(route.id)}
                        className="font-semibold text-sky-700 dark:text-sky-400 hover:text-sky-900 dark:hover:text-sky-300 whitespace-nowrap cursor-pointer"
                      >
                        Checkpoints ({route.checkpoints.length})
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {sidebarTab === 'directions' && activeRoute && (
            <div className="space-y-3" data-testid="directions-step-list">
              <div className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-2">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                  {activeRoute.name} · {activeRoute.summary.totalMiles.toFixed(0)} mi
                </div>
                {isNavigating ? (
                  <button
                    type="button"
                    onClick={onStopDirection}
                    className="text-xs font-semibold text-rose-700 dark:text-rose-400 hover:underline whitespace-nowrap cursor-pointer"
                  >
                    Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onStartDirection(activeRoute.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md whitespace-nowrap cursor-pointer"
                  >
                    <Navigation className="w-3 h-3" aria-hidden="true" />
                    Start Navigation
                  </button>
                )}
              </div>

              {activeRoute.steps.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 p-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
                  Turn-by-turn steps unavailable for this corridor.
                </p>
              ) : (
                <ol className="space-y-1.5 max-h-[380px] overflow-y-auto pr-1">
                  {activeRoute.steps.map((step, idx) => {
                    const isCurrent =
                      isNavigating &&
                      gpsStatus === 'active' &&
                      idx === activeStepIndex;
                    const mod = step.maneuverModifier || '';
                    return (
                      <li key={`${step.index}-${step.startMile}`}>
                        <button
                          ref={isCurrent ? activeStepButtonRef : null}
                          type="button"
                          onClick={() => onInspectStep(step)}
                          className={`w-full text-left px-3 py-2.5 rounded-lg border transition-colors flex items-start gap-2.5 cursor-pointer ${
                            isCurrent
                              ? 'bg-sky-600 border-sky-700 text-white shadow-xs'
                              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-sky-300 dark:hover:border-sky-700 text-slate-800 dark:text-slate-100'
                          }`}
                        >
                          <span
                            className={`mt-0.5 shrink-0 ${
                              isCurrent
                                ? 'text-white'
                                : 'text-sky-600 dark:text-sky-400'
                            }`}
                            aria-hidden="true"
                          >
                            {step.maneuverType === 'arrive' ? (
                              <Flag className="w-4 h-4" />
                            ) : mod.includes('left') ? (
                              <CornerUpLeft className="w-4 h-4" />
                            ) : mod.includes('right') ? (
                              <CornerUpRight className="w-4 h-4" />
                            ) : (
                              <ArrowUp className="w-4 h-4" />
                            )}
                          </span>
                          <div className="flex-1 min-w-0">
                            <div className="text-xs font-semibold leading-snug">
                              {step.instruction}
                            </div>
                            <div
                              className={`mt-0.5 text-[11px] font-mono tabular-nums ${
                                isCurrent
                                  ? 'text-sky-100'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {step.distanceMiles > 0
                                ? `${step.distanceMiles.toFixed(1)} mi · Mile ${step.startMile.toFixed(1)}`
                                : `Mile ${step.endMile.toFixed(1)}`}
                            </div>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
