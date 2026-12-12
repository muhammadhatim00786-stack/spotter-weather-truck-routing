import React from 'react';
import {
  ArrowUp,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Merge,
  Redo2,
  RotateCcw,
  Split,
  Undo2,
} from 'lucide-react';

interface ManeuverGlyphProps {
  maneuverType?: string;
  maneuverModifier?: string;
  className?: string;
}

export const ManeuverGlyph: React.FC<ManeuverGlyphProps> = ({
  maneuverType = '',
  maneuverModifier = '',
  className = 'w-6 h-6',
}) => {
  const mod = maneuverModifier.toLowerCase();
  const t = maneuverType.toLowerCase();

  if (t === 'arrive') return <Flag className={className} aria-hidden="true" />;
  if (mod === 'uturn') return <Undo2 className={className} aria-hidden="true" />;
  if (t === 'roundabout' || t === 'rotary') {
    return <RotateCcw className={className} aria-hidden="true" />;
  }
  if (t === 'merge') return <Merge className={className} aria-hidden="true" />;
  if (t === 'fork') return <Split className={className} aria-hidden="true" />;
  if (mod.includes('sharp right')) {
    return <Redo2 className={className} aria-hidden="true" />;
  }
  if (mod.includes('sharp left')) {
    return <Undo2 className={className} aria-hidden="true" />;
  }
  if (mod.includes('left')) {
    return <CornerUpLeft className={className} aria-hidden="true" />;
  }
  if (mod.includes('right')) {
    return <CornerUpRight className={className} aria-hidden="true" />;
  }
  return <ArrowUp className={className} aria-hidden="true" />;
};

/**
 * Generates an inline SVG symbol for on-map Leaflet turn/U-turn callout badges.
 */
export function buildOnMapTurnMarkerHtml(
  maneuverType: string,
  maneuverModifier: string | undefined,
  distanceBadge: string,
  isImmediateNext: boolean
): string {
  const mod = (maneuverModifier || '').toLowerCase();
  const t = (maneuverType || '').toLowerCase();

  let arrowPath = '<path d="M12 19V5M5 12l7-7 7 7"/>'; // Straight / Continue
  if (t === 'arrive') {
    arrowPath = '<path d="M5 21V4h10l-2 4 2 4H5"/>';
  } else if (mod === 'uturn') {
    arrowPath = '<path d="M9 14l-4-4 4-4"/><path d="M5 10h9a4 4 0 1 1 0 8h-1"/>';
  } else if (mod.includes('left')) {
    arrowPath = '<path d="M9 14L4 9l5-5"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>';
  } else if (mod.includes('right')) {
    arrowPath = '<path d="M15 14l5-5-5-5"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/>';
  }

  const bg = isImmediateNext ? '#059669' : '#1E293B';
  const border = isImmediateNext ? '#6EE7B7' : '#38BDF8';

  return `
    <div style="transform:translate(-50%,-50%);">
      <div class="safehaul-counter-rot" style="display:inline-flex;align-items:center;gap:5px;background:${bg};color:#ffffff;border:2px solid ${border};border-radius:999px;padding:3px 9px 3px 6px;box-shadow:0 6px 14px rgba(15,23,42,0.42);white-space:nowrap;font-family:'Public Sans',sans-serif;font-size:11px;font-weight:700;">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${arrowPath}</svg>
        <span>${distanceBadge}</span>
      </div>
    </div>
  `;
}

/**
 * Generates a crisp forward-pointing white directional chevron marker placed directly
 * along the active blue navigation polyline.
 */
export function buildRoadArrowHtml(bearingDeg: number): string {
  return `
    <div style="width:18px;height:18px;display:flex;align-items:center;justify-content:center;transform:rotate(${Math.round(
      bearingDeg
    )}deg);pointer-events:none;">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="3.8" stroke-linecap="round" stroke-linejoin="round" style="filter:drop-shadow(0 1px 2px rgba(15,23,42,0.88));">
        <path d="M6 15l6-7 6 7"/>
      </svg>
    </div>
  `;
}

