"""Async API views — same paths, payloads and status codes as old
Express server.ts. Django async views (DRF api_view sync-only hai, is
liye async views + JsonResponse, exact same JSON format). Parallel
external calls asyncio.gather se, httpx AsyncClient services main."""
import asyncio
import json
import math
from datetime import datetime, timezone

from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_POST

from .services.geometry import (
    attach_hazards_to_route, classify_recovery_maneuver, detect_osrm_slow_zones,
    find_closest_forecast_hour_index, parse_iso, parse_osrm_steps,
    project_gps_onto_route, sample_checkpoints_along_line,
    select_rejoin_target_points,
)
from .services.risk_engine import (
    ROUTE_PALETTE, decode_wmo_weather_code, evaluate_weather_risk,
    rank_and_recommend_routes, summarize_route_checkpoints,
)
from .services.external_clients import (
    fetch_live_road_and_nws_hazards, fetch_open_meteo_batch,
    fetch_osrm_routes, geocode_query, osrm_route, reverse_geocode_label,
    simplify_for_response,
)


def _body(request):
    try:
        return json.loads(request.body or b'{}')
    except (ValueError, TypeError):
        return {}


def _num(value, default=float('nan')):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _clamp_load(value, default=35000):
    n = _num(value, 0) or 0
    return max(0, min(160000, n if n else default)) if default else max(0, min(160000, n))


def _interval(value):
    n = _num(value)
    return int(n) if n in (10, 25, 50) else 25


def _iso_z(dt):
    dt = dt.astimezone(timezone.utc)
    return dt.strftime('%Y-%m-%dT%H:%M:%S.') + f'{dt.microsecond // 1000:03d}Z'


def _snow_inches(forecast, hour_idx):
    raw = (forecast.get('hourly') or {}).get('snowfall', [0] * (hour_idx + 1))[hour_idx] or 0
    unit = ((forecast.get('hourly_units') or {}).get('snowfall') or 'inch').lower()
    return raw / 2.54 if unit == 'cm' else raw


def _checkpoint_weather(forecast, eta_iso, load, *, missing_reason=False):
    """Returns (weatherAvailable, weather dict, risk dict)."""
    available = False
    wind = gusts = rain = snow = 0
    temp, code, visibility = 0, 0, 10
    hourly = (forecast or {}).get('hourly') or {}
    if forecast and hourly.get('time'):
        h = find_closest_forecast_hour_index(hourly['time'], eta_iso)
        raw_wind = hourly['wind_speed_10m'][h]
        raw_rain = hourly['rain'][h]
        raw_snow = hourly['snowfall'][h]
        if all(isinstance(v, (int, float)) for v in (raw_wind, raw_rain, raw_snow)):
            available = True
            wind = round(raw_wind, 1)
            raw_gusts = (hourly.get('wind_gusts_10m') or [None] * (h + 1))[h]
            gusts = round(raw_gusts, 1) if isinstance(raw_gusts, (int, float)) else wind
            rain = round(raw_rain, 2)
            snow = round(_snow_inches(forecast, h), 2)
            raw_temp = (hourly.get('temperature_2m') or [None] * (h + 1))[h]
            temp = round(raw_temp) if isinstance(raw_temp, (int, float)) else 0
            code = (hourly.get('weather_code') or [0] * (h + 1))[h] or 0
            raw_vis = (hourly.get('visibility') or [None] * (h + 1))[h]
            visibility = round(raw_vis / 1609.344, 1) if isinstance(raw_vis, (int, float)) else 10
    risk = evaluate_weather_risk(wind, rain, snow, load)
    if not available and missing_reason:
        risk['reason'] = 'Open-Meteo hourly forecast unavailable for this checkpoint ETA'
    weather = {'windMph': wind, 'windGustsMph': gusts, 'rainInHr': rain,
               'snowInHr': snow, 'tempF': temp, 'weatherCode': code,
               'visibilityMiles': visibility,
               'conditionLabel': decode_wmo_weather_code(code)}
    return available, weather, risk


@require_GET
async def health(request):
    return JsonResponse({'status': 'ok'})


@require_GET
async def geocode(request):
    q = request.GET.get('q', '')
    if len(q.strip()) < 2:
        return JsonResponse({'results': []})
    try:
        return JsonResponse({'results': await geocode_query(q)})
    except Exception as err:
        return JsonResponse({'error': str(err) or 'Geocoding failed'}, status=502)


@require_GET
async def reverse_geocode(request):
    lat, lon = _num(request.GET.get('lat')), _num(request.GET.get('lon'))
    if not (math.isfinite(lat) and math.isfinite(lon)):
        return JsonResponse({'error': 'Valid lat and lon coordinates are required.'}, status=400)
    try:
        label = await reverse_geocode_label(lat, lon)
        return JsonResponse({'label': label, 'lat': lat, 'lon': lon})
    except Exception as err:
        return JsonResponse({'error': str(err) or 'Reverse geocoding failed'}, status=502)


async def _resolve_location(value, field_name):
    if isinstance(value, dict) and isinstance(value.get('lat'), (int, float)) \
            and isinstance(value.get('lon'), (int, float)):
        return value
    query = value.strip() if isinstance(value, str) else ''
    if not query:
        raise RuntimeError(f'{field_name} cannot be empty.')
    hits = await geocode_query(query)
    if not hits:
        raise RuntimeError(f'Could not locate "{query}". Try a city and state or click Pin on Map.')
    return hits[0]


@csrf_exempt
@require_POST
async def analyze_routes(request):
    try:
        body = _body(request)
        if not body.get('origin') or not body.get('destination'):
            return JsonResponse({'error': 'Both From and To locations are required.'}, status=400)
        raw_stops = []
        for stop in body.get('stops') or []:
            if isinstance(stop, str):
                if stop.strip():
                    raw_stops.append(stop)
            elif isinstance(stop, dict) and ((stop.get('label') or '').strip()
                                             or (isinstance(stop.get('lat'), (int, float))
                                                 and isinstance(stop.get('lon'), (int, float)))):
                raw_stops.append(stop)
        jobs = [(body['origin'], 'From location'), (body['destination'], 'To location')]
        jobs += [(s, f'Stop {i + 1}') for i, s in enumerate(raw_stops)]
        resolved = list(await asyncio.gather(
            *(_resolve_location(value, name) for value, name in jobs)))
        origin_loc, dest_loc, stop_locs = resolved[0], resolved[1], resolved[2:]

        interval = _interval(body.get('checkpointIntervalMiles'))
        load = max(0, min(160000, _num(body.get('loadWeightLbs', 35000), 0) or 0))
        try:
            departure = parse_iso(body['departureTime']) if body.get('departureTime') \
                else datetime.now(timezone.utc)
        except (ValueError, TypeError):
            return JsonResponse({'error': 'Invalid departure date or time.'}, status=400)
        diff_days = (departure - datetime.now(timezone.utc)).total_seconds() / 86400
        if diff_days < -1:
            return JsonResponse({'error': 'Departure time cannot be more than 24 hours in the past for live weather forecasting.'}, status=400)
        if diff_days > 10:
            return JsonResponse({'error': 'Hourly weather forecasts are only available up to 10 days ahead. Choose a nearer departure date.'}, status=400)
        departure_iso = _iso_z(departure)
        forecast_days = min(14, max(3, math.ceil(max(0, diff_days) + 3)))

        osrm_routes = await fetch_osrm_routes([origin_loc, *stop_locs, dest_loc])

        sampled_routes = []
        for idx, route in enumerate(osrm_routes):
            sampled = sample_checkpoints_along_line(
                route['geometry']['coordinates'], route['distance'], route['duration'],
                departure_iso, interval)
            summaries = [leg.get('summary') for leg in route.get('legs') or [] if leg.get('summary')]
            raw_steps = [s for leg in route.get('legs') or [] for s in leg.get('steps') or []]
            raw_speeds = [v for leg in route.get('legs') or []
                          for v in (leg.get('annotation') or {}).get('speed') or []]
            sampled_routes.append({
                'idx': idx,
                'legSummary': ' · '.join(summaries) or f'Corridor {idx + 1}',
                'sampled': sampled,
                'steps': parse_osrm_steps(raw_steps, sampled['totalMiles']),
                'slowZones': detect_osrm_slow_zones(
                    route['geometry']['coordinates'], raw_speeds,
                    sampled['totalMiles'], idx),
            })

        def cell_key(lat, lon):
            return f'{round(lat / 0.2) * 0.2:.2f},{round(lon / 0.2) * 0.2:.2f}'

        cell_map = {}
        min_lat = min_lon = math.inf
        max_lat = max_lon = -math.inf
        for r in sampled_routes:
            for lat, lon in r['sampled']['polylineLatLon']:
                min_lat, max_lat = min(min_lat, lat), max(max_lat, lat)
                min_lon, max_lon = min(min_lon, lon), max(max_lon, lon)
            for pt in r['sampled']['points']:
                cell_map.setdefault(cell_key(pt['lat'], pt['lon']),
                                    {'lat': pt['lat'], 'lon': pt['lon']})

        lat_pad = max(0.45, (max_lat - min_lat) * 0.16)
        lon_pad = max(0.55, (max_lon - min_lon) * 0.16)
        grid_min_lat, grid_max_lat = min_lat - lat_pad, max_lat + lat_pad
        grid_min_lon, grid_max_lon = min_lon - lon_pad, max_lon + lon_pad
        grid_coords = []
        for row in range(4):
            lat = grid_min_lat + (grid_max_lat - grid_min_lat) * row / 3
            for col in range(4):
                lon = grid_min_lon + (grid_max_lon - grid_min_lon) * col / 3
                grid_coords.append({'lat': round(lat, 4), 'lon': round(lon, 4)})

        unique_cp = list(cell_map.items())
        combined = [c for _, c in unique_cp] + grid_coords
        first_points = sampled_routes[0]['sampled']['points'] if sampled_routes else []
        primary_mid = first_points[len(first_points) // 2] if first_points else origin_loc
        combined_weather, live_hazards = await asyncio.gather(
            fetch_open_meteo_batch(combined, forecast_days),
            fetch_live_road_and_nws_hazards(
                [origin_loc, {'lat': primary_mid['lat'], 'lon': primary_mid['lon']}, dest_loc],
                min_lat, min_lon, max_lat, max_lon))
        cp_weather = combined_weather[:len(unique_cp)]
        grid_weather = combined_weather[len(unique_cp):]
        weather_by_cell = {key: cp_weather[i] for i, (key, _) in enumerate(unique_cp)
                           if i < len(cp_weather)}

        analyzed = []
        for r in sampled_routes:
            checkpoints = []
            for pt in r['sampled']['points']:
                forecast = weather_by_cell.get(cell_key(pt['lat'], pt['lon']))
                available, weather, risk = _checkpoint_weather(
                    forecast, pt['etaIso'], load, missing_reason=True)
                checkpoints.append({
                    'id': f"r{r['idx']}-cp{pt['index']}", 'index': pt['index'],
                    'mileMarker': pt['mileMarker'], 'segmentMiles': pt['segmentMiles'],
                    'lat': pt['lat'], 'lon': pt['lon'], 'etaIso': pt['etaIso'],
                    'weatherAvailable': available, 'weather': weather, 'risk': risk})
            summary = summarize_route_checkpoints(
                checkpoints, r['sampled']['totalMiles'], r['sampled']['durationMinutes'])
            geometry = simplify_for_response(r['sampled']['polylineLatLon'])
            road_alerts = attach_hazards_to_route(
                geometry, r['sampled']['totalMiles'], live_hazards['roadHazards'],
                f"route-{r['idx'] + 1}", 0.65)
            summary['blockedHazardCount'] = sum(
                1 for h in road_alerts if h['category'] in ('closure', 'landslide'))
            analyzed.append({
                'id': f"route-{r['idx'] + 1}", 'name': f"Route {r['idx'] + 1}",
                'corridorLabel': r['legSummary'],
                'color': ROUTE_PALETTE[r['idx'] % len(ROUTE_PALETTE)],
                'geometry': geometry, 'checkpoints': checkpoints,
                'steps': r['steps'], 'slowZones': r['slowZones'],
                'roadAlerts': road_alerts, 'summary': summary,
                'isRecommended': False, 'recommendationReason': '',
                'rank': r['idx'] + 1})

        ranked = rank_and_recommend_routes(analyzed)
        now_iso = _iso_z(datetime.now(timezone.utc))
        sample_times = ((grid_weather[0].get('hourly') or {}).get('time')
                        if grid_weather else []) or []
        start_idx = find_closest_forecast_hour_index(sample_times, now_iso)
        slice_count = min(49, max(0, len(sample_times) - start_idx))
        heatmap_times = [t if t.endswith('Z') or '+' in t else f'{t}Z'
                         for t in sample_times[start_idx:start_idx + slice_count]]
        heatmap_grid = []
        for idx, coord in enumerate(grid_coords):
            forecast = grid_weather[idx] if idx < len(grid_weather) else None
            hourly = []
            for offset in range(slice_count):
                h = start_idx + offset
                fh = (forecast or {}).get('hourly') or {}
                def at(field):
                    values = fh.get(field) or []
                    return values[h] if h < len(values) and values[h] is not None else 0
                wind, rain = round(at('wind_speed_10m'), 1), round(at('rain'), 2)
                snow = round(_snow_inches(forecast, h), 2) if forecast else 0
                ev = evaluate_weather_risk(wind, rain, snow, load)
                hourly.append({'time': heatmap_times[offset] if offset < len(heatmap_times) else now_iso,
                               'windMph': wind, 'rainInHr': rain, 'snowInHr': snow,
                               'riskScore': ev['numericScore'], 'riskLevel': ev['level']})
            heatmap_grid.append({'lat': coord['lat'], 'lon': coord['lon'], 'hourly': hourly})

        return JsonResponse({
            'origin': origin_loc, 'stops': stop_locs, 'destination': dest_loc,
            'departureTime': departure_iso, 'loadWeightLbs': load,
            'checkpointIntervalMiles': interval, 'routes': ranked,
            'recommendedRouteId': ranked[0]['id'] if ranked else '',
            'roadHazards': live_hazards['roadHazards'],
            'nwsAlerts': live_hazards['nwsAlerts'],
            'heatmapTimes': heatmap_times, 'heatmapGrid': heatmap_grid,
            'bounds': [[grid_min_lat, grid_min_lon], [grid_max_lat, grid_max_lon]],
            'generatedAt': _iso_z(datetime.now(timezone.utc)),
        })
    except Exception as err:
        return JsonResponse({'error': str(err) or 'Failed to analyze routes.'}, status=400)


CANDIDATE_CORRIDORS = [
    ('wy-i80-rawlins', 'Cheyenne, WY → Rawlins, WY (I-80 Wind Corridor)', 'Cheyenne, WY', 41.14, -104.8202, 'Rawlins, WY', 41.7911, -107.2387),
    ('wy-i80-rocksprings', 'Laramie, WY → Rock Springs, WY (I-80 High Plains)', 'Laramie, WY', 41.3114, -105.5911, 'Rock Springs, WY', 41.5875, -109.2029),
    ('co-i70-rockies', 'Denver, CO → Silverthorne, CO (I-70 Eisenhower Pass)', 'Denver, CO', 39.7392, -104.9903, 'Silverthorne, CO', 39.6333, -106.0708),
    ('mt-i15-pass', 'Great Falls, MT → Bozeman, MT (Montana Mountain)', 'Great Falls, MT', 47.5053, -111.3008, 'Bozeman, MT', 45.677, -111.0429),
    ('nd-i94-plains', 'Fargo, ND → Bismarck, ND (I-94 Northern Plains)', 'Fargo, ND', 46.8772, -96.7898, 'Bismarck, ND', 46.8083, -100.7837),
    ('sd-i90-badlands', 'Rapid City, SD → Pierre, SD (Western Plains)', 'Rapid City, SD', 44.0805, -103.231, 'Pierre, SD', 44.3683, -100.351),
    ('ks-tx-plains', 'Dodge City, KS → Amarillo, TX (Panhandle Wind)', 'Dodge City, KS', 37.7528, -100.0171, 'Amarillo, TX', 35.222, -101.8313),
    ('ny-erie-lake', 'Buffalo, NY → Erie, PA (I-90 Lake Effect)', 'Buffalo, NY', 42.8864, -78.8784, 'Erie, PA', 42.1292, -80.0851),
    ('wa-snoqualmie', 'Ellensburg, WA → North Bend, WA (Snoqualmie Pass)', 'Ellensburg, WA', 46.9965, -120.5478, 'North Bend, WA', 47.4957, -121.7868),
    ('ak-turnagain', 'Anchorage, AK → Seward, AK (Turnagain Arm)', 'Anchorage, AK', 61.2181, -149.9003, 'Seward, AK', 60.1042, -149.4422),
]


@csrf_exempt
@require_POST
async def find_hazardous_corridor(request):
    try:
        body = _body(request)
        load = max(0, min(160000, _num(body.get('loadWeightLbs', 45000), 0) or 45000))
        corridors = [{'id': cid, 'label': label,
                      'origin': {'label': ol, 'lat': olat, 'lon': olon},
                      'destination': {'label': dl, 'lat': dlat, 'lon': dlon}}
                     for cid, label, ol, olat, olon, dl, dlat, dlon in CANDIDATE_CORRIDORS]
        midpoints = [{'lat': round((c['origin']['lat'] + c['destination']['lat']) / 2, 4),
                      'lon': round((c['origin']['lon'] + c['destination']['lon']) / 2, 4)}
                     for c in corridors]
        forecasts = await fetch_open_meteo_batch(midpoints, 3)
        now = datetime.now(timezone.utc)
        evaluated = []
        for idx, corridor in enumerate(corridors):
            forecast = forecasts[idx] if idx < len(forecasts) else None
            hourly = (forecast or {}).get('hourly') or {}
            times = hourly.get('time') or []
            start = find_closest_forecast_hour_index(times, _iso_z(now))
            best = evaluate_weather_risk(0, 0, 0, load)
            best_wind = best_rain = best_snow = 0
            best_iso = _iso_z(datetime.fromtimestamp(now.timestamp() + 3600, timezone.utc))
            best_offset = 0
            for h in range(start, min(len(times), start + 49)):
                def at(field):
                    values = hourly.get(field) or []
                    return values[h] if h < len(values) and values[h] is not None else 0
                wind, rain = round(at('wind_speed_10m'), 1), round(at('rain'), 2)
                snow = round(_snow_inches(forecast, h), 2) if forecast else 0
                ev = evaluate_weather_risk(wind, rain, snow, load)
                severity = ev['numericScore'] * 100 + wind + rain * 30 + snow * 20
                prev = best['numericScore'] * 100 + best_wind + best_rain * 30 + best_snow * 20
                if h == start or severity > prev:
                    best, best_wind, best_rain, best_snow = ev, wind, rain, snow
                    peak = parse_iso(times[h])
                    dep_ts = max(now.timestamp(), peak.timestamp() - 3600)
                    best_iso = _iso_z(datetime.fromtimestamp(dep_ts, timezone.utc))
                    best_offset = max(0, round((peak.timestamp() - now.timestamp()) / 3600))
            evaluated.append({**corridor, 'peakRiskLevel': best['level'],
                              'peakScore': best['numericScore'],
                              'peakWindMph': best_wind, 'peakRainInHr': best_rain,
                              'peakSnowInHr': best_snow, 'reason': best['reason'],
                              'recommendedDepartureIso': best_iso,
                              'peakInHours': best_offset})
        evaluated.sort(key=lambda c: (-c['peakScore'],
                                      -(c['peakWindMph'] + c['peakRainInHr'] * 35
                                        + c['peakSnowInHr'] * 20)))
        return JsonResponse({'scannedCount': len(evaluated), 'loadWeightLbs': load,
                             'bestHazardous': evaluated[0], 'corridors': evaluated})
    except Exception as err:
        return JsonResponse({'error': str(err) or 'Failed to scan hazardous corridors.'}, status=502)


@csrf_exempt
@require_POST
async def off_route_recovery(request):
    try:
        body = _body(request)
        lat, lon = _num(body.get('currentLat')), _num(body.get('currentLon'))
        total = _num(body.get('totalMiles', 0), 0)
        snapped = _num(body.get('snappedMile', 0), 0)
        geometry = body.get('routeGeometry') if isinstance(body.get('routeGeometry'), list) else []
        if not (math.isfinite(lat) and math.isfinite(lon)) or len(geometry) < 2:
            return JsonResponse({'error': 'Valid currentLat, currentLon, and active routeGeometry are required.'}, status=400)
        targets = select_rejoin_target_points(geometry, total, snapped)
        if not targets:
            return JsonResponse({'error': 'No rejoin point available along route.'}, status=400)
        bearing_raw = body.get('bearingDeg')
        bearing = (round(bearing_raw) % 360) if isinstance(bearing_raw, (int, float)) \
            and math.isfinite(bearing_raw) else None

        async def query(target, use_bearing):
            suffix = f'&bearings={bearing},65;' if use_bearing and bearing is not None else ''
            url = (f'https://router.project-osrm.org/route/v1/driving/'
                   f"{lon:.5f},{lat:.5f};{target['lon']:.5f},{target['lat']:.5f}"
                   f'?overview=full&geometries=geojson&steps=true{suffix}')
            try:
                routes = await osrm_route(url, timeout=7)
                if not routes:
                    return None
                raw = routes[0]
                miles = max(0.05, raw['distance'] / 1609.344)
                raw_steps = [s for leg in raw.get('legs') or [] for s in leg.get('steps') or []]
                steps = parse_osrm_steps(raw_steps, miles)
                return {'target': target, 'miles': miles,
                        'minutes': max(1, round(raw['duration'] / 60)),
                        'steps': steps,
                        'geomLatLon': [[y, x] for x, y in raw['geometry']['coordinates']],
                        'hasEarlyUturn': any(
                            (s.get('maneuverModifier') or '').lower() == 'uturn'
                            or 'u-turn' in s['instruction'].lower() for s in steps[:3])}
            except Exception:
                return None

        forward, free = await asyncio.gather(
            asyncio.gather(*(query(t, True) for t in targets[:2]))
            if bearing is not None else asyncio.sleep(0, result=[]),
            asyncio.gather(*(query(t, False) for t in targets[:2])))
        valid_forward = sorted([c for c in forward if c and not c['hasEarlyUturn']],
                               key=lambda c: c['miles'])
        valid_free = sorted([c for c in free if c], key=lambda c: c['miles'])
        best_forward = valid_forward[0] if valid_forward else None
        best_free = valid_free[0] if valid_free else None
        chosen = best_free
        if best_forward and (not best_free or (best_forward['miles'] <= 4.5
                             and best_forward['miles'] <= max(2.2, best_free['miles'] * 1.9))):
            chosen = best_forward
        if not chosen:
            return JsonResponse({'error': 'Unable to calculate OSRM recovery route from current location.'}, status=502)
        classified = classify_recovery_maneuver(chosen['steps'], chosen['target']['mile'])
        return JsonResponse({
            'mode': classified['mode'], 'headline': classified['headline'],
            'detail': classified['detail'],
            'recoveryGeometry': chosen['geomLatLon'],
            'recoveryMiles': round(chosen['miles'], 2),
            'recoveryMinutes': chosen['minutes'],
            'recoverySteps': chosen['steps'],
            'rejoinMile': chosen['target']['mile'],
            'rejoinLat': chosen['target']['lat'],
            'rejoinLon': chosen['target']['lon']})
    except Exception as err:
        return JsonResponse({'error': str(err) or 'Off-route recovery lookup failed.'}, status=502)


@require_GET
async def point_weather(request):
    lat, lon = _num(request.GET.get('lat')), _num(request.GET.get('lon'))
    load = max(0, min(160000, _num(request.GET.get('loadWeightLbs', 35000), 0) or 35000))
    if not (math.isfinite(lat) and math.isfinite(lon)):
        return JsonResponse({'error': 'Valid lat and lon are required.'}, status=400)
    try:
        forecasts = await fetch_open_meteo_batch([{'lat': lat, 'lon': lon}], 1)
        forecast = forecasts[0] if forecasts else None
        hourly = (forecast or {}).get('hourly') or {}
        times = hourly.get('time') or []
        h = find_closest_forecast_hour_index(times, _iso_z(datetime.now(timezone.utc)))

        def at(field, default=0):
            values = hourly.get(field) or []
            value = values[h] if h < len(values) else None
            return default if value is None else value

        wind = round(at('wind_speed_10m'), 1)
        gusts = round(at('wind_gusts_10m', wind), 1)
        rain = round(at('rain'), 2)
        snow = round(_snow_inches(forecast, h), 2) if forecast else 0
        temp = round(at('temperature_2m', 32))
        code = at('weather_code', 0)
        raw_vis = at('visibility', None)
        visibility = round(raw_vis / 1609.344, 1) if isinstance(raw_vis, (int, float)) else 10
        return JsonResponse({
            'lat': lat, 'lon': lon, 'windMph': wind, 'windGustsMph': gusts,
            'rainInHr': rain, 'snowInHr': snow, 'tempF': temp,
            'visibilityMiles': visibility,
            'conditionLabel': decode_wmo_weather_code(code),
            'risk': evaluate_weather_risk(wind, rain, snow, load)})
    except Exception as err:
        return JsonResponse({'error': str(err) or 'Live weather point lookup failed.'}, status=502)


@csrf_exempt
@require_POST
async def avoid_hazard_reroute(request):
    try:
        body = _body(request)
        o_lat, o_lon = _num(body.get('originLat')), _num(body.get('originLon'))
        d_lat, d_lon = _num(body.get('destinationLat')), _num(body.get('destinationLon'))
        h_lat, h_lon = _num(body.get('hazardLat')), _num(body.get('hazardLon'))
        if not all(math.isfinite(v) for v in (o_lat, o_lon, d_lat, d_lon, h_lat, h_lon)):
            return JsonResponse({'error': 'Valid coordinates are required for hazard detour.'}, status=400)
        load = max(0, min(160000, _num(body.get('loadWeightLbs', 35000), 0) or 35000))
        interval = _interval(body.get('checkpointIntervalMiles'))
        v_lat, v_lon = d_lat - o_lat, d_lon - o_lon
        mag = max(0.01, math.hypot(v_lat, v_lon))
        p_lat, p_lon = -v_lon / mag, v_lat / mag

        def direct():
            return osrm_route(f'https://router.project-osrm.org/route/v1/driving/'
                        f'{o_lon:.5f},{o_lat:.5f};{d_lon:.5f},{d_lat:.5f}'
                        '?overview=full&geometries=geojson&steps=true&annotations=speed&alternatives=3', timeout=4.5)

        async def bypass(deg):
            wp_lat, wp_lon = h_lat + p_lat * deg, h_lon + p_lon * deg
            routes = await osrm_route(f'https://router.project-osrm.org/route/v1/driving/'
                          f'{o_lon:.5f},{o_lat:.5f};{wp_lon:.5f},{wp_lat:.5f};'
                          f'{d_lon:.5f},{d_lat:.5f}'
                          '?overview=full&geometries=geojson&steps=true&annotations=speed', timeout=4.5)
            return routes[0] if routes else None

        direct_routes, bypass_results = await asyncio.gather(
            direct(),
            asyncio.gather(*(bypass(d) for d in (0.04, -0.04, 0.10, -0.10))))
        candidates = direct_routes + [r for r in bypass_results if r]

        clear = []
        for raw in candidates:
            geom = [[y, x] for x, y in raw['geometry']['coordinates']]
            proj = project_gps_onto_route(geom, [], max(1, raw['distance'] / 1609.344),
                                          h_lat, h_lon, 0.35)
            if proj['offRouteMiles'] >= 0.35:
                clear.append({'raw': raw, 'clearance': proj['offRouteMiles']})
        if clear:
            pool_routes = sorted(clear, key=lambda e: e['raw']['distance'])[:2]
        else:
            pool_routes = [{'raw': r, 'clearance': 0}
                           for r in sorted(candidates, key=lambda r: r['distance'])[:1]]
        if not pool_routes:
            return JsonResponse({'error': 'No clear detour corridor found around blocked segment.'}, status=502)

        dep_iso = _iso_z(datetime.now(timezone.utc))
        sampled_detours = []
        for idx, entry in enumerate(pool_routes):
            raw = entry['raw']
            sampled = sample_checkpoints_along_line(
                raw['geometry']['coordinates'], raw['distance'], raw['duration'],
                dep_iso, interval)
            raw_steps = [s for leg in raw.get('legs') or [] for s in leg.get('steps') or []]
            raw_speeds = [v for leg in raw.get('legs') or []
                          for v in (leg.get('annotation') or {}).get('speed') or []]
            sampled_detours.append({
                'sampled': sampled,
                'steps': parse_osrm_steps(raw_steps, sampled['totalMiles']),
                'slowZones': detect_osrm_slow_zones(
                    raw['geometry']['coordinates'], raw_speeds,
                    sampled['totalMiles'], idx),
                'clearance': entry['clearance']})

        all_coords = [{'lat': p['lat'], 'lon': p['lon']}
                      for d in sampled_detours for p in d['sampled']['points']]
        forecasts = await fetch_open_meteo_batch(all_coords, 4)
        cursor = 0
        detours = []
        for idx, d in enumerate(sampled_detours):
            checkpoints = []
            for pt in d['sampled']['points']:
                forecast = forecasts[cursor] if cursor < len(forecasts) else None
                cursor += 1
                _, weather, risk = _checkpoint_weather(forecast, pt['etaIso'], load)
                # Node detour path: temp/code/visibility defaults differ when
                # forecast exists but fields null; weather dict already close.
                checkpoints.append({
                    'id': f"detour-{idx}-cp-{pt['index']}", 'index': pt['index'],
                    'mileMarker': pt['mileMarker'], 'segmentMiles': pt['segmentMiles'],
                    'lat': pt['lat'], 'lon': pt['lon'], 'etaIso': pt['etaIso'],
                    'weatherAvailable': bool(forecast),
                    'weather': weather, 'risk': risk})
            summary = summarize_route_checkpoints(
                checkpoints, d['sampled']['totalMiles'], d['sampled']['durationMinutes'])
            summary['blockedHazardCount'] = 0
            detours.append({
                'id': f'detour-route-{idx + 1}', 'name': f'Safe Detour {idx + 1}',
                'corridorLabel': f"Open Bypass ({d['clearance']:.1f} mi clear of closure)",
                'color': '#10B981',
                'geometry': simplify_for_response(d['sampled']['polylineLatLon']),
                'checkpoints': checkpoints, 'steps': d['steps'],
                'slowZones': d['slowZones'], 'roadAlerts': [],
                'summary': summary, 'isRecommended': False,
                'recommendationReason': '', 'rank': idx + 1})
        ranked = rank_and_recommend_routes(detours)
        return JsonResponse({'detourRoute': ranked[0], 'alternatives': ranked})
    except Exception as err:
        return JsonResponse({'error': str(err) or 'Unable to calculate hazard detour.'}, status=502)
