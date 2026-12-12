"""Python port of src/lib/riskEngine.ts (server-used parts)."""
import math

RISK_SCORE = {'Low': 1, 'Moderate': 2, 'High': 3, 'Severe': 4, 'No Travel': 5}
ROUTE_PALETTE = ['#1D4ED8', '#7C3AED', '#0F766E']


def decode_wmo_weather_code(code):
    if code is None or not isinstance(code, (int, float)) or not math.isfinite(code):
        return 'Clear'
    if code == 0:
        return 'Clear Sky'
    if 1 <= code <= 3:
        return 'Partly Cloudy'
    if code in (45, 48):
        return 'Dense Fog'
    if 51 <= code <= 55:
        return 'Drizzle'
    if code in (56, 57):
        return 'Freezing Drizzle'
    if 61 <= code <= 65:
        return 'Rain'
    if code in (66, 67):
        return 'Freezing Rain'
    if 71 <= code <= 77:
        return 'Snowfall'
    if 80 <= code <= 82:
        return 'Rain Showers'
    if code in (85, 86):
        return 'Heavy Snow'
    if code >= 95:
        return 'Thunderstorm'
    return 'Mixed Weather'


def classify_wind(w):
    if w >= 55: return 'No Travel'
    if w >= 45: return 'Severe'
    if w >= 35: return 'High'
    if w >= 25: return 'Moderate'
    return 'Low'


def classify_rain(r):
    if r >= 1.0: return 'No Travel'
    if r >= 0.5: return 'Severe'
    if r >= 0.25: return 'High'
    if r >= 0.1: return 'Moderate'
    return 'Low'


def classify_snow(s):
    if s >= 3.0: return 'No Travel'
    if s >= 2.0: return 'Severe'
    if s >= 1.0: return 'High'
    if s >= 0.5: return 'Moderate'
    return 'Low'


def _max_risk(a, b):
    return a if RISK_SCORE[a] >= RISK_SCORE[b] else b


def _safe(v):
    return max(0.0, v) if isinstance(v, (int, float)) and math.isfinite(v) else 0.0


def evaluate_weather_risk(wind_mph, rain_in_hr, snow_in_hr, load_weight_lbs):
    wind, rain, snow, weight = _safe(wind_mph), _safe(rain_in_hr), _safe(snow_in_hr), _safe(load_weight_lbs)
    base_wind = classify_wind(wind)
    rain_level, snow_level = classify_rain(rain), classify_snow(snow)
    eff_wind, note = base_wind, ''
    if wind >= 55:
        eff_wind = 'No Travel'
    elif wind >= 45 and weight > 30000:
        eff_wind = 'No Travel'
        note = f'Wind {wind:.0f} mph with load > 30,000 lbs escalates risk to No Travel'
    elif wind >= 35 and weight > 40000:
        eff_wind = 'Severe'
        note = f'Wind {wind:.0f} mph with load > 40,000 lbs escalates risk to Severe'
    base_overall = _max_risk(base_wind, _max_risk(rain_level, snow_level))
    final = _max_risk(eff_wind, _max_risk(rain_level, snow_level))
    escalated = RISK_SCORE[final] > RISK_SCORE[base_overall] and bool(note)
    score = RISK_SCORE[final]
    dominant = 'Clear'
    if score > 1:
        if RISK_SCORE[eff_wind] == score: dominant = 'Wind'
        elif RISK_SCORE[snow_level] == score: dominant = 'Snow'
        elif RISK_SCORE[rain_level] == score: dominant = 'Rain'
    reason = 'Nominal conditions along segment'
    if escalated:
        reason = note
    elif score > 1:
        if dominant == 'Wind': reason = f'Sustained wind {wind:.1f} mph'
        elif dominant == 'Snow': reason = f'Snowfall rate {snow:.2f} in/hr'
        elif dominant == 'Rain': reason = f'Rainfall rate {rain:.2f} in/hr'
    return {
        'level': final, 'numericScore': score, 'dominantFactor': dominant,
        'windLevel': eff_wind, 'rainLevel': rain_level, 'snowLevel': snow_level,
        'weightEscalated': escalated, 'reason': reason,
    }


def summarize_route_checkpoints(checkpoints, total_miles, duration_minutes):
    buckets = {'No Travel': 0.0, 'Severe': 0.0, 'High': 0.0, 'Moderate': 0.0, 'Low': 0.0}
    weighted = total_seg = 0.0
    max_score, max_level = 1, 'Low'
    escalated = missing = 0
    for cp in checkpoints:
        seg = cp['segmentMiles']
        total_seg += seg
        weighted += cp['risk']['numericScore'] * seg
        escalated += 1 if cp['risk']['weightEscalated'] else 0
        missing += 1 if cp['weatherAvailable'] is False else 0
        if cp['risk']['numericScore'] > max_score:
            max_score, max_level = cp['risk']['numericScore'], cp['risk']['level']
        buckets[cp['risk']['level']] += seg
    return {
        'totalMiles': round(total_miles, 1),
        'durationMinutes': round(duration_minutes),
        'noTravelMiles': round(buckets['No Travel'], 1),
        'severeMiles': round(buckets['Severe'], 1),
        'highMiles': round(buckets['High'], 1),
        'moderateMiles': round(buckets['Moderate'], 1),
        'lowMiles': round(buckets['Low'], 1),
        'averageRisk': round(weighted / total_seg, 2) if total_seg > 0 else 1,
        'maxRiskLevel': max_level,
        'checkpointCount': len(checkpoints),
        'weightEscalatedCount': escalated,
        'missingWeatherCount': missing,
    }


def _compare_key(route):
    s = route['summary']
    return (s.get('blockedHazardCount') or 0,)


def compare_routes_for_safety(a, b):
    """Returns negative if a safer. Mirrors TS eps logic via sort key helper below."""
    sa, sb = a['summary'], b['summary']
    if (sa.get('blockedHazardCount') or 0) != (sb.get('blockedHazardCount') or 0):
        return (sa.get('blockedHazardCount') or 0) - (sb.get('blockedHazardCount') or 0)
    eps = 0.005
    for field in ('noTravelMiles', 'severeMiles', 'highMiles', 'averageRisk'):
        if abs(sa[field] - sb[field]) > eps:
            return sa[field] - sb[field]
    return sa['durationMinutes'] - sb['durationMinutes']


def format_duration(total_minutes):
    mins = max(0, round(total_minutes))
    h, m = divmod(mins, 60)
    return f'{m}m' if h == 0 else f'{h}h {m:02d}m'


def rank_and_recommend_routes(routes):
    if not routes:
        return []
    from functools import cmp_to_key
    ordered = sorted(routes, key=cmp_to_key(compare_routes_for_safety))
    best = ordered[0]
    runner = ordered[1] if len(ordered) > 1 else None
    out = []
    for idx, route in enumerate(ordered):
        reason = ''
        if idx == 0:
            if runner is None:
                reason = 'Only available corridor for this trip.'
            elif best['summary']['noTravelMiles'] < runner['summary']['noTravelMiles']:
                reason = f"Avoids {runner['summary']['noTravelMiles']:.1f} mi of No Travel conditions present on {runner['name']}."
            elif best['summary']['severeMiles'] < runner['summary']['severeMiles']:
                reason = f"Lowest Severe exposure ({best['summary']['severeMiles']:.1f} mi vs {runner['summary']['severeMiles']:.1f} mi on {runner['name']})."
            elif best['summary']['highMiles'] < runner['summary']['highMiles']:
                reason = f"Lowest High-risk exposure ({best['summary']['highMiles']:.1f} mi vs {runner['summary']['highMiles']:.1f} mi on {runner['name']})."
            elif best['summary']['averageRisk'] < runner['summary']['averageRisk']:
                reason = f"Lowest average route risk ({best['summary']['averageRisk']:.2f} vs {runner['summary']['averageRisk']:.2f} on {runner['name']})."
            else:
                reason = f"Fastest transit time among equally safe routes ({format_duration(best['summary']['durationMinutes'])})."
        out.append({**route, 'rank': idx + 1, 'isRecommended': idx == 0,
                    'recommendationReason': reason})
    return out
