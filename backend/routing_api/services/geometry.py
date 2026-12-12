"""Python port of server-used parts of src/lib/routeGeometry.ts."""
import math
from datetime import datetime, timezone, timedelta

EARTH_RADIUS_MILES = 3958.7613


def haversine_miles(lat1, lon1, lat2, lon2):
    d_lat = math.radians(lat2 - lat1)
    d_lon = math.radians(lon2 - lon1)
    a = (math.sin(d_lat / 2) ** 2
         + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2))
         * math.sin(d_lon / 2) ** 2)
    return EARTH_RADIUS_MILES * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def _iso_z(dt):
    return dt.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.') + f"{dt.microsecond // 1000:03d}Z"


def parse_iso(value):
    s = value.strip()
    if s.endswith('Z'):
        s = s[:-1] + '+00:00'
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def sample_checkpoints_along_line(coords_lon_lat, osrm_distance_m, osrm_duration_s,
                                  departure_iso, interval_miles):
    if not coords_lon_lat:
        return {'points': [], 'polylineLatLon': [], 'totalMiles': 0, 'durationMinutes': 0}
    polyline = [[lat, lon] for lon, lat in coords_lon_lat]
    cum = [0.0]
    for i in range(1, len(polyline)):
        cum.append(cum[-1] + haversine_miles(*polyline[i - 1], *polyline[i]))
    geom_total = cum[-1]
    osrm_total = osrm_distance_m / 1609.344
    total = osrm_total if osrm_total > 0 else geom_total
    departure = parse_iso(departure_iso)
    targets = [0]
    nxt = interval_miles
    while nxt < total - 0.5:
        targets.append(nxt)
        nxt += interval_miles
    if total > 0.5:
        targets.append(total)
    scale = total / geom_total if geom_total > 0 else 1

    def interp(target_mile):
        if target_mile <= 0 or len(polyline) == 1:
            return polyline[0]
        if target_mile >= total:
            return polyline[-1]
        target_geom = target_mile / scale
        seg = 0
        while seg < len(cum) - 2 and cum[seg + 1] < target_geom:
            seg += 1
        seg_len = cum[seg + 1] - cum[seg]
        t = (target_geom - cum[seg]) / seg_len if seg_len > 0 else 0
        lat1, lon1 = polyline[seg]
        lat2, lon2 = polyline[seg + 1]
        return [lat1 + (lat2 - lat1) * t, lon1 + (lon2 - lon1) * t]

    points = []
    for idx, mile in enumerate(targets):
        lat, lon = interp(mile)
        prev_mid = 0 if idx == 0 else (targets[idx - 1] + mile) / 2
        next_mid = total if idx == len(targets) - 1 else (mile + targets[idx + 1]) / 2
        progress = mile / total if total > 0 else 0
        eta = departure + timedelta(seconds=progress * osrm_duration_s)
        points.append({
            'index': idx, 'mileMarker': round(mile, 1),
            'segmentMiles': round(max(0, next_mid - prev_mid), 2),
            'lat': round(lat, 5), 'lon': round(lon, 5), 'etaIso': _iso_z(eta),
        })
    return {'points': points, 'polylineLatLon': polyline,
            'totalMiles': total, 'durationMinutes': osrm_duration_s / 60}


def _format_modifier(mod):
    return {'slight left': 'slightly left', 'slight right': 'slightly right',
            'sharp left': 'sharply left', 'sharp right': 'sharply right',
            'uturn': 'U-turn'}.get(mod, mod or '')


def format_osrm_step_instruction(step):
    maneuver = step.get('maneuver') or {}
    typ, modifier, exit_no = maneuver.get('type'), maneuver.get('modifier'), maneuver.get('exit')
    name, ref = step.get('name') or '', step.get('ref') or ''
    road = f'{ref} ({name})' if ref and name and ref not in name else (name or ref)
    onto = f' onto {road}' if road else ''
    on = f' on {road}' if road else ''
    mod = _format_modifier(modifier)
    if typ == 'depart':
        return f'Depart{on}' if road else 'Depart from origin'
    if typ == 'arrive':
        return 'Arrive at destination'
    if typ == 'merge':
        return f"Merge {mod or 'ahead'}{onto}".strip()
    if typ in ('on ramp', 'ramp'):
        return ' '.join(f'Take ramp {mod}{onto}'.split())
    if typ == 'off ramp':
        return ' '.join(f'Take exit {mod}{onto}'.split())
    if typ == 'fork':
        return f"Keep {mod or 'straight'} at fork{onto}".strip()
    if typ in ('roundabout', 'rotary'):
        return f"Enter roundabout{f', take exit {exit_no}' if exit_no else ''}{onto}"
    if typ == 'end of road':
        return f"Turn {mod or 'ahead'}{onto}".strip()
    if typ in ('continue', 'new name'):
        return f'Continue{onto}' if road else 'Continue straight'
    if typ == 'turn':
        if mod == 'U-turn': return f'Make a U-turn{onto}'
        if mod == 'straight': return f'Continue straight{onto}'
        return f"Turn {mod or 'ahead'}{onto}".strip()
    return f"Head {mod or 'forward'}{onto}".strip() if road else 'Continue'


def parse_osrm_steps(raw_steps, total_miles):
    if not raw_steps:
        return []
    cum = 0.0
    mapped = []
    for index, step in enumerate(raw_steps):
        dist = step.get('distance', 0) / 1609.344
        start = round(cum, 2)
        cum += dist
        end = round(total_miles, 2) if index == len(raw_steps) - 1 else round(min(total_miles, cum), 2)
        maneuver = dict(step.get('maneuver') or {})
        if index < len(raw_steps) - 1 and maneuver.get('type') == 'arrive':
            continue
        normalized = dict(step)
        if index > 0 and maneuver.get('type') == 'depart':
            maneuver = {**maneuver, 'type': 'continue',
                        'modifier': maneuver.get('modifier') or 'straight'}
            normalized['maneuver'] = maneuver
        name, ref = normalized.get('name') or '', normalized.get('ref') or ''
        road_name = f'{ref} · {name}' if ref and name and ref not in name else (name or ref or 'Highway segment')
        loc = maneuver.get('location') or [0, 0]
        item = {
            'index': len(mapped),
            'instruction': format_osrm_step_instruction(normalized),
            'roadName': road_name,
            'maneuverType': maneuver.get('type'),
            'distanceMiles': round(dist, 2),
            'durationMinutes': round(normalized.get('duration', 0) / 60, 1),
            'startMile': start, 'endMile': end,
            'lat': loc[1], 'lon': loc[0],
        }
        if maneuver.get('modifier') is not None:
            item['maneuverModifier'] = maneuver['modifier']
        mapped.append(item)
    return mapped


def _bearing(lat1, lon1, lat2, lon2):
    d_lon = math.radians(lon2 - lon1)
    y = math.sin(d_lon) * math.cos(math.radians(lat2))
    x = (math.cos(math.radians(lat1)) * math.sin(math.radians(lat2))
         - math.sin(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.cos(d_lon))
    return (math.degrees(math.atan2(y, x)) + 360) % 360


def interpolate_route_position_at_mile(polyline, total_miles, current_mile):
    if not polyline:
        return {'lat': 0, 'lon': 0, 'bearingDeg': 0}
    if len(polyline) == 1 or total_miles <= 0:
        return {'lat': polyline[0][0], 'lon': polyline[0][1], 'bearingDeg': 0}
    cum = [0.0]
    for i in range(1, len(polyline)):
        cum.append(cum[-1] + haversine_miles(*polyline[i - 1], *polyline[i]))
    target = max(0, min(1, current_mile / total_miles)) * cum[-1]
    seg = 0
    while seg < len(cum) - 2 and cum[seg + 1] < target:
        seg += 1
    seg_len = cum[seg + 1] - cum[seg]
    t = (target - cum[seg]) / seg_len if seg_len > 0 else 0
    lat1, lon1 = polyline[seg]
    lat2, lon2 = polyline[seg + 1]
    return {'lat': lat1 + (lat2 - lat1) * t, 'lon': lon1 + (lon2 - lon1) * t,
            'bearingDeg': _bearing(lat1, lon1, lat2, lon2)}


def project_gps_onto_route(polyline, steps, total_miles, gps_lat, gps_lon,
                           off_route_threshold=0.35):
    if not polyline:
        return {'snappedLat': gps_lat, 'snappedLon': gps_lon, 'mileAlongRoute': 0,
                'offRouteMiles': 0, 'segmentBearingDeg': 0, 'currentStepIndex': 0,
                'distanceToNextStepMiles': 0, 'isOffRoute': False, 'hasArrived': False}
    if len(polyline) == 1:
        off = haversine_miles(gps_lat, gps_lon, *polyline[0])
        return {'snappedLat': polyline[0][0], 'snappedLon': polyline[0][1],
                'mileAlongRoute': 0, 'offRouteMiles': round(off, 2),
                'segmentBearingDeg': 0, 'currentStepIndex': 0,
                'distanceToNextStepMiles': 0,
                'isOffRoute': off > off_route_threshold,
                'hasArrived': off <= 0.15}
    cum = [0.0]
    for i in range(1, len(polyline)):
        cum.append(cum[-1] + haversine_miles(*polyline[i - 1], *polyline[i]))
    geom_total = cum[-1]
    scale = total_miles / geom_total if geom_total > 0 and total_miles > 0 else 1
    cos_lat = max(0.1, math.cos(math.radians(gps_lat)))
    best = (math.inf, 0, 0, polyline[0][0], polyline[0][1])
    for i in range(len(polyline) - 1):
        lat1, lon1 = polyline[i]
        lat2, lon2 = polyline[i + 1]
        ax, ay = (lon1 - gps_lon) * cos_lat, lat1 - gps_lat
        bx, by = (lon2 - gps_lon) * cos_lat, lat2 - gps_lat
        dx, dy = bx - ax, by - ay
        len_sq = dx * dx + dy * dy
        t = max(0, min(1, -(ax * dx + ay * dy) / len_sq)) if len_sq > 1e-16 else 0
        dist_sq = (ax + dx * t) ** 2 + (ay + dy * t) ** 2
        if dist_sq < best[0]:
            best = (dist_sq, i, t, lat1 + (lat2 - lat1) * t, lon1 + (lon2 - lon1) * t)
    _, seg_idx, t, best_lat, best_lon = best
    off = haversine_miles(gps_lat, gps_lon, best_lat, best_lon)
    snapped_geom = cum[seg_idx] + (cum[seg_idx + 1] - cum[seg_idx]) * t
    mile = max(0, min(total_miles, snapped_geom * scale))
    step_idx = 0
    for idx, s in enumerate(steps or []):
        if mile >= s['startMile'] and (mile < s['endMile'] or idx == len(steps) - 1):
            step_idx = idx
            break
    active = steps[step_idx] if steps else None
    dist_next = max(0, active['endMile'] - mile) if active else max(0, total_miles - mile)
    is_off = off > off_route_threshold
    return {'snappedLat': round(best_lat, 6), 'snappedLon': round(best_lon, 6),
            'mileAlongRoute': round(mile, 2), 'offRouteMiles': round(off, 2),
            'segmentBearingDeg': round(_bearing(*polyline[seg_idx], *polyline[seg_idx + 1])),
            'currentStepIndex': step_idx,
            'distanceToNextStepMiles': round(dist_next, 2),
            'isOffRoute': is_off,
            'hasArrived': (not is_off) and total_miles - mile <= 0.15}


def find_closest_forecast_hour_index(hourly_times, target_iso):
    if not hourly_times:
        return 0
    target = parse_iso(target_iso).timestamp()
    best_idx, best_diff = 0, math.inf
    for i, raw in enumerate(hourly_times):
        diff = abs(parse_iso(raw).timestamp() - target)
        if diff < best_diff:
            best_idx, best_diff = i, diff
    return best_idx


def detect_osrm_slow_zones(coords_lon_lat, speeds_mps, total_miles, route_index):
    if len(coords_lon_lat) < 2 or not speeds_mps or total_miles <= 0:
        return []
    seg_miles, geom_total = [], 0.0
    for i in range(len(coords_lon_lat) - 1):
        lon1, lat1 = coords_lon_lat[i]
        lon2, lat2 = coords_lon_lat[i + 1]
        d = haversine_miles(lat1, lon1, lat2, lon2)
        seg_miles.append(d)
        geom_total += d
    scale = total_miles / geom_total if geom_total > 0 else 1
    zones = []
    run = {'miles': 0.0, 'sum': 0.0, 'count': 0, 'start': 0.0, 'lat': 0, 'lon': 0}
    cum = 0.0

    def flush():
        if run['miles'] >= 0.35 and run['count'] > 0:
            avg_mph = max(1, round(run['sum'] / run['count'] * 2.23694))
            end = round(run['start'] + run['miles'], 1)
            zones.append({
                'id': f"r{route_index}-slow-{len(zones)}",
                'category': 'slow_traffic',
                'severity': 'High' if avg_mph <= 15 else 'Moderate',
                'title': f'Heavy Traffic Jam (~{avg_mph} mph)' if avg_mph <= 15 else f'Slow Traffic Zone (~{avg_mph} mph)',
                'detail': f"OSRM live speed drops to {avg_mph} mph over {run['miles']:.1f} mi (Mile {run['start']:.1f}–{end:.1f}).",
                'lat': round(run['lat'], 5), 'lon': round(run['lon'], 5),
                'mileMarker': round(run['start'], 1),
                'startMile': round(run['start'], 2), 'endMile': end,
                'speedMph': avg_mph, 'source': 'OSRM',
            })
        run.update(miles=0.0, sum=0.0, count=0)

    for i in range(min(len(seg_miles), len(speeds_mps))):
        seg_mi = seg_miles[i] * scale
        speed = speeds_mps[i]
        interior = 0.35 < cum < total_miles - 0.35
        if interior and isinstance(speed, (int, float)) and 0 < speed < 13.8:
            if run['count'] == 0:
                run['start'] = cum
                run['lon'], run['lat'] = coords_lon_lat[i]
            run['miles'] += seg_mi
            run['sum'] += speed
            run['count'] += 1
        else:
            flush()
        cum += seg_mi
    flush()
    return zones[:6]


def select_rejoin_target_points(geometry, total_miles, snapped_mile):
    if not geometry or total_miles <= 0:
        return []
    seen, targets = set(), []
    for off in (0.65, 2.2, 5.5):
        mile = round(min(total_miles, max(0.1, snapped_mile + off)), 2)
        if mile in seen:
            continue
        seen.add(mile)
        pos = interpolate_route_position_at_mile(geometry, total_miles, mile)
        targets.append({'mile': mile, 'lat': round(pos['lat'], 6),
                        'lon': round(pos['lon'], 6)})
    return targets


def _is_meaningful(step):
    typ = (step.get('maneuverType') or '').lower()
    mod = (step.get('maneuverModifier') or '').lower()
    if typ in ('depart', 'new name', 'continue', 'notification'):
        return False
    return not (typ == 'turn' and mod == 'straight')


def classify_recovery_maneuver(steps, rejoin_mile):
    needs_uturn = any(
        (s.get('maneuverModifier') or '').lower() == 'uturn'
        or 'u-turn' in s['instruction'].lower()
        for s in steps[:3])
    if needs_uturn:
        return {'mode': 'uturn', 'headline': 'Wrong Route — U-Turn Required',
                'detail': 'Aap ghalat raste par chal rahe hain! Aage koi short rasta nahi — safe jagah se U-turn le kar apne sahi track par wapas aayen.',
                'rejoinMile': rejoin_mile}
    first = next((s for s in steps if _is_meaningful(s)), steps[0] if steps else None)
    hint = f" ({first['instruction']})" if first else ''
    return {'mode': 'short_connector',
            'headline': 'Wrong Route — Take Short Road Back to Track',
            'detail': f'Aap ghalat raste par chal rahe hain! Samne short raste se wapas apne sahi track par mur jayen{hint}.',
            'rejoinMile': rejoin_mile}


def _perp_dist(pt, a, b):
    dx, dy = b[1] - a[1], b[0] - a[0]
    if dx == 0 and dy == 0:
        return math.hypot(pt[0] - a[0], pt[1] - a[1])
    t = max(0, min(1, ((pt[1] - a[1]) * dx + (pt[0] - a[0]) * dy) / (dx * dx + dy * dy)))
    return math.hypot(pt[0] - (a[0] + t * dy), pt[1] - (a[1] + t * dx))


def simplify_route_polyline(coords, tolerance=0.00004, max_points=4500):
    if len(coords) <= 2:
        return coords
    if len(coords) <= max_points and tolerance <= 0:
        return coords

    def dp(eps):
        keep = [False] * len(coords)
        keep[0] = keep[-1] = True
        stack = [(0, len(coords) - 1)]
        while stack:
            start, end = stack.pop()
            if end - start <= 1:
                continue
            max_dist, max_idx = -1, -1
            for i in range(start + 1, end):
                d = _perp_dist(coords[i], coords[start], coords[end])
                if d > max_dist:
                    max_dist, max_idx = d, i
            if max_dist > eps and start < max_idx < end:
                keep[max_idx] = True
                stack.append((start, max_idx))
                stack.append((max_idx, end))
        return [c for c, k in zip(coords, keep) if k]

    eps = tolerance
    simplified = dp(eps)
    while len(simplified) > max_points and eps < 0.002:
        eps *= 1.45
        simplified = dp(eps)
    return simplified


def attach_hazards_to_route(polyline, total_miles, hazards, route_id, max_dist=0.65):
    if len(polyline) < 2 or not hazards:
        return []
    matched = []
    for hz in hazards:
        proj = project_gps_onto_route(polyline, [], total_miles,
                                      hz['lat'], hz['lon'], max_dist)
        if proj['offRouteMiles'] <= max_dist:
            matched.append({**hz, 'routeId': route_id,
                            'mileMarker': proj['mileAlongRoute'],
                            'startMile': round(max(0, proj['mileAlongRoute'] - 0.25), 2),
                            'endMile': round(min(total_miles, proj['mileAlongRoute'] + 0.55), 2)})
    return matched
