import React, { useMemo, useState } from 'react';
import {
  RISK_COLORS,
  RISK_SCORE,
  formatDuration,
  type AnalysisResponse,
  type Checkpoint,
  type RiskLevel,
} from '../lib/riskEngine';

interface CheckpointTableViewProps {
  analysis: AnalysisResponse | null;
  selectedRouteId: string;
  onSelectRoute: (routeId: string) => void;
  onInspectCheckpointOnMap: (routeId: string, checkpoint: Checkpoint) => void;
  onReturnToPlanner: () => void;
}

type RiskFilter = 'all' | 'moderate' | 'high' | 'severe';

export const CheckpointTableView: React.FC<CheckpointTableViewProps> = ({
  analysis,
  selectedRouteId,
  onSelectRoute,
  onInspectCheckpointOnMap,
  onReturnToPlanner,
}) => {
  const [riskFilter, setRiskFilter] = useState<RiskFilter>('all');

  const activeRoute = useMemo(() => {
    if (!analysis) return null;
    return (
      analysis.routes.find((r) => r.id === selectedRouteId) ||
      analysis.routes[0] ||
      null
    );
  }, [analysis, selectedRouteId]);

  const filteredCheckpoints = useMemo(() => {
    if (!activeRoute) return [];
    const minScore =
      riskFilter === 'severe'
        ? 4
        : riskFilter === 'high'
        ? 3
        : riskFilter === 'moderate'
        ? 2
        : 1;
    return activeRoute.checkpoints.filter(
      (cp) => cp.risk.numericScore >= minScore
    );
  }, [activeRoute, riskFilter]);

  if (!analysis || !activeRoute) {
    return (
      <main className="flex-1 flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="max-w-md text-center space-y-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8">
          <h1 className="font-display text-xl font-semibold text-slate-900 dark:text-white">
            No Route Checkpoints Loaded
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Enter From, optional stops, To, departure time, and load weight on the Map to generate mile-by-mile weather checkpoints.
          </p>
          <button
            type="button"
            onClick={onReturnToPlanner}
            className="px-4 py-2 text-sm font-semibold text-white bg-sky-600 hover:bg-sky-700 rounded-lg transition-colors cursor-pointer"
          >
            Go to Route Map
          </button>
        </div>
      </main>
    );
  }

  const formatEta = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <main className="flex-1 overflow-y-auto bg-slate-50 dark:bg-slate-950 p-4 lg:p-8">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              Checkpoint Weather Log
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 tabular-nums">
              {analysis.origin.label}
              {analysis.stops?.length
                ? ` → ${analysis.stops.map((s) => s.label).join(' → ')}`
                : ''}{' '}
              → {analysis.destination.label} ·{' '}
              {analysis.loadWeightLbs.toLocaleString()} lbs · Every{' '}
              {analysis.checkpointIntervalMiles} mi
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div
              role="group"
              aria-label="Filter checkpoints by risk level"
              className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-lg"
            >
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'moderate', label: 'Moderate+' },
                  { id: 'high', label: 'High+' },
                  { id: 'severe', label: 'Severe+' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setRiskFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    riskFilter === tab.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Route switcher tabs */}
        <div
          role="tablist"
          aria-label="Analyzed routes"
          className="grid grid-cols-1 md:grid-cols-3 gap-3"
        >
          {analysis.routes.map((route) => {
            const isSelected = route.id === activeRoute.id;
            return (
              <button
                key={route.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => onSelectRoute(route.id)}
                className={`text-left p-4 rounded-xl border transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-white dark:bg-slate-900 border-sky-600 ring-1 ring-sky-600'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
                    <span
                      className="w-3 h-3 rounded-full shrink-0"
                      style={{ backgroundColor: route.color }}
                      aria-hidden="true"
                    />
                    {route.name}
                  </span>
                  {route.isRecommended && (
                    <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                      Recommended
                    </span>
                  )}
                </div>
                <div className="mt-1.5 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                  {route.summary.totalMiles.toFixed(1)} mi ·{' '}
                  {formatDuration(route.summary.durationMinutes)} · Avg Risk{' '}
                  {route.summary.averageRisk.toFixed(2)}
                </div>
              </button>
            );
          })}
        </div>

        {/* Checkpoint Data Table */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/70 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <th className="py-3 px-4">Mile</th>
                  <th className="py-3 px-4">ETA</th>
                  <th className="py-3 px-4 text-right">Wind</th>
                  <th className="py-3 px-4 text-right">Rain</th>
                  <th className="py-3 px-4 text-right">Snow</th>
                  <th className="py-3 px-4 text-right">Temp</th>
                  <th className="py-3 px-4">Risk Level</th>
                  <th className="py-3 px-4">Assessment</th>
                  <th className="py-3 px-4 text-right">Map</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                {filteredCheckpoints.length === 0 ? (
                  <tr>
                    <td
                      colSpan={9}
                      className="py-10 px-4 text-center text-sm text-slate-500 dark:text-slate-400"
                    >
                      No checkpoints match this severity filter on{' '}
                      {activeRoute.name}.
                    </td>
                  </tr>
                ) : (
                  filteredCheckpoints.map((cp) => {
                    const riskHex = RISK_COLORS[cp.risk.level].hex;
                    const available = cp.weatherAvailable !== false;
                    return (
                      <tr
                        key={cp.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                          {cp.mileMarker.toFixed(1)} mi
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {formatEta(cp.etaIso)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          {available ? `${cp.weather.windMph.toFixed(1)} mph` : 'N/A'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          {available ? `${cp.weather.rainInHr.toFixed(2)} in/h` : 'N/A'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs text-slate-800 dark:text-slate-200 whitespace-nowrap">
                          {available ? `${cp.weather.snowInHr.toFixed(2)} in/h` : 'N/A'}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {available ? `${cp.weather.tempF}°F` : 'N/A'}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: riskHex }}
                              aria-hidden="true"
                            />
                            {available ? cp.risk.level : 'Unavailable'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 max-w-xs">
                          {cp.risk.reason}
                          {cp.risk.weightEscalated && (
                            <span className="ml-1.5 font-semibold text-amber-700 dark:text-amber-400">
                              (Weight rule)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              onInspectCheckpointOnMap(activeRoute.id, cp)
                            }
                            className="text-xs font-semibold text-sky-700 dark:text-sky-400 hover:text-sky-900 dark:hover:text-sky-300 cursor-pointer"
                          >
                            Locate
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
};
