import React from 'react';
import { Moon, PlayCircle, Sun } from 'lucide-react';

export type AppView = 'planner' | 'checkpoints' | 'demo' | 'rules';
export type ThemeMode = 'light' | 'dark';

interface HeaderProps {
  activeView: AppView;
  onSelectView: (view: AppView) => void;
  hasResults: boolean;
  onResetTrip: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeView,
  onSelectView,
  hasResults,
  onResetTrip,
  theme,
  onToggleTheme,
}) => {
  const navItems: { id: AppView; label: string; isDemo?: boolean }[] = [
    { id: 'planner', label: 'Map' },
    { id: 'checkpoints', label: 'Checkpoints' },
    { id: 'demo', label: 'Demo Test', isDemo: true },
    { id: 'rules', label: 'Rules' },
  ];

  const isDark = theme === 'dark';

  return (
    <header className="h-14 bg-slate-900 dark:bg-slate-950 border-b border-slate-800 px-3 sm:px-5 lg:px-6 flex items-center justify-between gap-2 sm:gap-5 lg:gap-8 shrink-0 z-30">
      <a
        href="#top"
        onClick={(e) => {
          e.preventDefault();
          onSelectView('planner');
        }}
        className="font-display text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
      >
        Safe<span className="text-sky-400">Haul</span>
      </a>

      <nav
        aria-label="Primary navigation"
        className="flex items-center gap-2.5 sm:gap-6 overflow-x-auto"
      >
        {navItems.map((item) => {
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`py-4 text-[11px] sm:text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 ${
                isActive
                  ? item.isDemo
                    ? 'border-amber-400 text-amber-300'
                    : 'border-sky-400 text-white'
                  : item.isDemo
                  ? 'border-transparent text-amber-300/90 hover:text-amber-200'
                  : 'border-transparent text-slate-300 hover:text-white'
              }`}
            >
              {item.isDemo && (
                <PlayCircle className="w-3.5 h-3.5 hidden sm:inline" aria-hidden="true" />
              )}
              {item.label}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-pressed={isDark}
          aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
          className="inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
        >
          {isDark ? (
            <>
              <Sun className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
              <span className="hidden sm:inline">Light</span>
            </>
          ) : (
            <>
              <Moon className="w-3.5 h-3.5 text-sky-300" aria-hidden="true" />
              <span className="hidden sm:inline">Dark</span>
            </>
          )}
        </button>

        {hasResults && (
          <button
            type="button"
            onClick={onResetTrip}
            className="px-2 sm:px-4 py-2 text-[11px] sm:text-xs font-semibold text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
          >
            New<span className="hidden sm:inline"> Trip</span>
          </button>
        )}
      </div>
    </header>
  );
};

