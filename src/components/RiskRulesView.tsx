import React from 'react';
import { RISK_COLORS, type RiskLevel } from '../lib/riskEngine';

const THRESHOLD_ROWS: {
  metric: string;
  unit: string;
  low: string;
  moderate: string;
  high: string;
  severe: string;
  noTravel: string;
}[] = [
  {
    metric: 'Wind Speed',
    unit: 'mph',
    low: '< 25',
    moderate: '25 – 34',
    high: '35 – 44',
    severe: '45 – 54',
    noTravel: '55+',
  },
  {
    metric: 'Rainfall Rate',
    unit: 'in/hr',
    low: '< 0.10',
    moderate: '0.10 – 0.25',
    high: '0.25 – 0.50',
    severe: '0.50 – 1.00',
    noTravel: '1.00+',
  },
  {
    metric: 'Snowfall Rate',
    unit: 'in/hr',
    low: '< 0.50',
    moderate: '0.50 – 1.00',
    high: '1.00 – 2.00',
    severe: '2.00 – 3.00',
    noTravel: '3.00+',
  },
];

const RISK_LEVELS: RiskLevel[] = ['Low', 'Moderate', 'High', 'Severe', 'No Travel'];

export const RiskRulesView: React.FC = () => {
  return (
    <main className="flex-1 overflow-y-auto bg-slate-50 dark:bg-slate-950 p-6 lg:p-10">
      <div className="max-w-5xl mx-auto space-y-8">
        <div className="space-y-2">
          <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Safety Scoring &amp; Load-Weight Rules
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            Every route checkpoint evaluates hourly Open-Meteo wind, rain, and snowfall forecasts at your estimated arrival time. The highest hazard factor sets the checkpoint risk level, adjusted for trailer load weight.
          </p>
        </div>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Checkpoint Weather Thresholds
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/70 text-xs font-semibold text-slate-600 dark:text-slate-300">
                  <th className="py-3 px-6">Weather Factor</th>
                  {RISK_LEVELS.map((level) => (
                    <th key={level} className="py-3 px-4 whitespace-nowrap">
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-sm inline-block shrink-0"
                          style={{ backgroundColor: RISK_COLORS[level].hex }}
                          aria-hidden="true"
                        />
                        {level}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 tabular-nums">
                {THRESHOLD_ROWS.map((row) => (
                  <tr
                    key={row.metric}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50"
                  >
                    <td className="py-3.5 px-6 font-medium text-slate-900 dark:text-white">
                      {row.metric}{' '}
                      <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                        ({row.unit})
                      </span>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 dark:text-slate-300">
                      {row.low}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 dark:text-slate-300">
                      {row.moderate}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 dark:text-slate-300">
                      {row.high}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 dark:text-slate-300">
                      {row.severe}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs font-semibold text-rose-900 dark:text-rose-400">
                      {row.noTravel}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Load Weight Wind Escalation
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Heavier trailers experience greater lateral rollover and crosswind instability. Wind thresholds escalate automatically based on gross load weight:
            </p>
            <ul className="space-y-3 text-sm text-slate-700 dark:text-slate-300">
              <li className="pb-3 border-b border-slate-100 dark:border-slate-800">
                <span className="font-semibold text-slate-900 dark:text-white">
                  Wind 55+ mph (Any Load):
                </span>{' '}
                Mandatory <span className="font-semibold text-rose-900 dark:text-rose-400">No Travel</span> regardless of trailer weight.
              </li>
              <li className="pb-3 border-b border-slate-100 dark:border-slate-800">
                <span className="font-semibold text-slate-900 dark:text-white">
                  Wind 45–54 mph &amp; Load &gt; 30,000 lbs:
                </span>{' '}
                Escalates from Severe to{' '}
                <span className="font-semibold text-rose-900 dark:text-rose-400">No Travel</span>.
              </li>
              <li>
                <span className="font-semibold text-slate-900 dark:text-white">
                  Wind 35–44 mph &amp; Load &gt; 40,000 lbs:
                </span>{' '}
                Escalates from High to{' '}
                <span className="font-semibold text-red-700 dark:text-red-400">Severe</span>.
              </li>
            </ul>
          </section>

          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Safe Route Selection Priority
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              Up to 3 alternative corridors are ranked strictly in safety-first order before travel time is considered:
            </p>
            <ol className="space-y-3 text-sm text-slate-700 dark:text-slate-300 list-decimal list-inside">
              <li className="pb-2 border-b border-slate-100 dark:border-slate-800">
                <span className="font-semibold text-slate-900 dark:text-white">
                  Fewest No Travel &amp; Severe miles
                </span>{' '}
                — avoids catastrophic weather segments first.
              </li>
              <li className="pb-2 border-b border-slate-100 dark:border-slate-800">
                <span className="font-semibold text-slate-900 dark:text-white">
                  Fewest High risk miles
                </span>{' '}
                — minimizes elevated crosswind or heavy precipitation stretches.
              </li>
              <li className="pb-2 border-b border-slate-100 dark:border-slate-800">
                <span className="font-semibold text-slate-900 dark:text-white">
                  Lowest average risk score
                </span>{' '}
                — distance-weighted risk index across the full corridor (1.00–5.00).
              </li>
              <li>
                <span className="font-semibold text-slate-900 dark:text-white">
                  Shortest transit duration
                </span>{' '}
                — fastest route is chosen only when safety metrics tie.
              </li>
            </ol>
          </section>
        </div>
      </div>
    </main>
  );
};
