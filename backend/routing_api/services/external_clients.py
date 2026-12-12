"""Async external API clients: Nominatim/Photon geocoding, OSRM routing,
Open-Meteo weather, NWS alerts, Overpass road hazards.

Async Django standard (Imran plan): httpx.AsyncClient + asyncio.gather
parallel calls, tight 4-8s timeouts, graceful fallbacks (empty list),
Django cache (LocMem) for geocode / weather / hazards. No `requests`.
Logic and payloads are the faithful port of the old Node server.ts.
"""
import asyncio
import hashlib
import os
import ssl
import re

import httpx
from django.core.cache import cache

from .geometry import haversine_miles, simplify_route_polyline

USER_AGENT = 'SafeHaul-WeatherTruckRouter/1.0 (dispatch@safehaul.local)'

# One shared client per event loop: connection pooling for parallel calls.
_client = None


def _get_client():
    global _client
    if _client is None or _client.is_closed:
        # trust_env=False: kuch environments main NO_PROXY main [::1]
        # hota hai jo httpx URL parser ko crash karta hai. Proxy wazeh
        # tor par https_proxy/http_proxy se lo (external hosts ke liye).
        proxy = os.environ.get('https_proxy') or os.environ.get('http_proxy')
        _client = httpx.AsyncClient(
            proxy=proxy or None, trust_env=False,
            # System CA bundle (SSL_CERT_FILE) — proxy environments main
            # zaroori, aam deploy par default context hi banta hai.
            verify=ssl.create_default_context(
                cafile=os.environ.get('SSL_CERT_FILE') or None),
            timeout=httpx.Timeout(8.0, connect=4.0),
            limits=httpx.Limits(max_connections=40, max_keepalive_connections=20),
            headers={'Accept': 'application/json'},
        )
    return _client


CURATED_PLACE_ALIASES = [
    (['nyc', 'new york', 'new york city'], {'label': 'New York, NY', 'lat': 40.7128, 'lon': -74.006}),
    (['la', 'los angeles'], {'label': 'Los Angeles, CA', 'lat': 34.0522, 'lon': -118.2437}),
    (['chi', 'chicago'], {'label': 'Chicago, Illinois', 'lat': 41.8781, 'lon': -87.6298}),
    (['dfw', 'dallas'], {'label': 'Dallas, Texas', 'lat': 32.7767, 'lon': -96.797}),
    (['yyz', 'toronto'], {'label': 'Toronto, Ontario', 'lat': 43.6532, 'lon': -79.3832}),
    (['lhr', 'lahore'], {'label': 'Lahore, Punjab, Pakistan', 'lat': 31.5204, 'lon': 74.3587}),
    (['khi', 'karachi'], {'label': 'Karachi, Sindh, Pakistan', 'lat': 24.8607, 'lon': 67.0011}),
    (['isb', 'islamabad'], {'label': 'Islamabad, Pakistan', 'lat': 33.6844, 'lon': 73.0479}),
    (['rwp', 'rawalpindi'], {'label': 'Rawalpindi, Punjab, Pakistan', 'lat': 33.5651, 'lon': 73.0169}),
    (['fsd', 'faisalabad'], {'label': 'Faisalabad, Punjab, Pakistan', 'lat': 31.4504, 'lon': 73.135}),
    (['mux', 'multan'], {'label': 'Multan, Punjab, Pakistan', 'lat': 30.1575, 'lon': 71.5249}),
    (['pew', 'peshawar'], {'label': 'Peshawar, Khyber Pakhtunkhwa, Pakistan', 'lat': 34.0151, 'lon': 71.5249}),
    (['uet', 'quetta'], {'label': 'Quetta, Balochistan, Pakistan', 'lat': 30.1798, 'lon': 66.975}),
    (['skt', 'sialkot'], {'label': 'Sialkot, Punjab, Pakistan', 'lat': 32.4945, 'lon': 74.5229}),
    (['guj', 'gujranwala'], {'label': 'Gujranwala, Punjab, Pakistan', 'lat': 32.1877, 'lon': 74.1945}),
    (['hdd', 'hyderabad'], {'label': 'Hyderabad, Sindh, Pakistan', 'lat': 25.396, 'lon': 68.3578}),
    (['dxb', 'dubai'], {'label': 'Dubai, United Arab Emirates', 'lat': 25.2048, 'lon': 55.2708}),
]

GEOCODE_CACHE_TTL = 60 * 60
WEATHER_CACHE_TTL = 10 * 60
HAZARD_CACHE_TTL = 10 * 60


def _cache_key(prefix, raw):
    return prefix + ':' + hashlib.sha1(raw.encode()).hexdigest()


async def _nominatim_search(query):
    try:
        resp = await _get_client().get(
            'https://nominatim.openstreetmap.org/search',
            params={'q': query, 'format': 'json', 'limit': '6',
                    'addressdetails': '1', 'accept-language': 'en'},
            headers={'User-Agent': USER_AGENT}, timeout=5.5)
        if not resp.is_success:
            return []
        out = []
        for item in resp.json():
            addr = item.get('address') or {}
            city = addr.get('city') or addr.get('town') or addr.get('village') or ''
            state = addr.get('state') or addr.get('country') or ''
            compact = (f'{city}, {state}' if city and state
                       else ', '.join(item['display_name'].split(',')[:3]).strip())
            out.append({'label': compact or item['display_name'],
                        'lat': float(item['lat']), 'lon': float(item['lon'])})
        return out
    except Exception:
        return []


async def _photon_search(query):
    try:
        resp = await _get_client().get('https://photon.komoot.io/api/',
                                       params={'q': query, 'limit': '6'},
                                       timeout=5.5)
        if not resp.is_success:
            return []
        out = []
        for feat in resp.json().get('features') or []:
            coords = (feat.get('geometry') or {}).get('coordinates')
            if not coords or len(coords) < 2:
                continue
            props = feat.get('properties') or {}
            primary = props.get('name') or props.get('city') or ''
            region_parts = [props.get('city') if props.get('city') != primary else '',
                            props.get('state'), props.get('country')]
            region = ', '.join([p for p in region_parts if p][:2])
            label = ', '.join([p for p in (primary, region) if p])
            if label:
                out.append({'label': label, 'lat': float(coords[1]), 'lon': float(coords[0])})
        return out
    except Exception:
        return []


async def geocode_query(q):
    raw = q.strip()
    key = raw.lower()
    if not key:
        return []
    cached = await cache.aget(_cache_key('geocode', key))
    if cached is not None:
        return cached
    m = re.match(r'^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$', raw)
    if m:
        lat, lon = float(m.group(1)), float(m.group(2))
        if -90 <= lat <= 90 and -180 <= lon <= 180:
            return [{'label': f'{lat:.4f}, {lon:.4f}', 'lat': lat, 'lon': lon}]
    curated = [loc for keys, loc in CURATED_PLACE_ALIASES
               if any(k == key or (len(key) >= 3 and key in loc['label'].lower())
                      for k in keys)]
    photon_hits, nominatim_hits = await asyncio.gather(
        _photon_search(raw), _nominatim_search(raw))
    combined = curated + photon_hits + nominatim_hits
    unique = []
    for hit in combined:
        if not (isinstance(hit['lat'], (int, float)) and isinstance(hit['lon'], (int, float))):
            continue
        if any(abs(u['lat'] - hit['lat']) < 0.02 and abs(u['lon'] - hit['lon']) < 0.02
               for u in unique):
            continue
        unique.append(hit)
        if len(unique) >= 6:
            break
    if unique:
        await cache.aset(_cache_key('geocode', key), unique, GEOCODE_CACHE_TTL)
    return unique


async def reverse_geocode_label(lat, lon):
    """Returns label or raises RuntimeError with upstream status."""
    resp = await _get_client().get(
        'https://nominatim.openstreetmap.org/reverse',
        params={'lat': f'{lat:.5f}', 'lon': f'{lon:.5f}', 'format': 'json',
                'addressdetails': '1', 'accept-language': 'en'},
        headers={'User-Agent': USER_AGENT}, timeout=6)
    if not resp.is_success:
        raise RuntimeError(f'Reverse geocoding responded with status {resp.status_code}')
    raw = resp.json()
    addr = raw.get('address') or {}
    city = addr.get('city') or addr.get('town') or addr.get('village') or ''
    state = addr.get('state') or ''
    if city and state:
        return f'{city}, {state}'
    if addr.get('road') and city:
        return f"{addr['road']}, {city}"
    return (', '.join((raw.get('display_name') or '').split(',')[:3]).strip()
            or f'{lat:.4f}, {lon:.4f}')


def _route_midpoint(coords):
    return coords[len(coords) // 2] if coords else [0, 0]


def _is_duplicate_route(candidate, existing):
    cand_mid = _route_midpoint(candidate['geometry']['coordinates'])
    for route in existing:
        ratio = abs(candidate['distance'] - route['distance']) / max(1, route['distance'])
        r_mid = _route_midpoint(route['geometry']['coordinates'])
        sep = haversine_miles(cand_mid[1], cand_mid[0], r_mid[1], r_mid[0])
        if ratio < 0.025 and sep < 14:
            return True
    return False


async def osrm_route(url, timeout=8):
    """GET an OSRM route URL; returns routes list or [] (graceful fallback)."""
    try:
        resp = await _get_client().get(url, timeout=timeout)
        if resp.is_success:
            data = resp.json()
            if data.get('code') == 'Ok':
                return data.get('routes') or []
    except Exception:
        pass
    return []


async def fetch_osrm_routes(waypoints):
    if len(waypoints) < 2:
        raise RuntimeError('At least From and To locations are required.')
    coord_str = ';'.join(f"{w['lon']},{w['lat']}" for w in waypoints)
    alternatives = '&alternatives=3' if len(waypoints) == 2 else ''
    url = (f'https://router.project-osrm.org/route/v1/driving/{coord_str}'
           f'?overview=full&geometries=geojson&steps=true&annotations=speed{alternatives}')
    resp = await _get_client().get(url, timeout=8)
    if not resp.is_success:
        raise RuntimeError(f'Routing service responded with status {resp.status_code}')
    data = resp.json()
    if data.get('code') != 'Ok' or not data.get('routes'):
        raise RuntimeError(data.get('message') or 'No drivable truck route found between these stops.')
    collected = []
    for route in data['routes']:
        if not _is_duplicate_route(route, collected):
            collected.append(route)
        if len(collected) >= 3:
            break
    if len(collected) < 3:
        best_idx, best_dist = 0, -1
        for i in range(len(waypoints) - 1):
            d = haversine_miles(waypoints[i]['lat'], waypoints[i]['lon'],
                                waypoints[i + 1]['lat'], waypoints[i + 1]['lon'])
            if d > best_dist:
                best_idx, best_dist = i, d
        a, b = waypoints[best_idx], waypoints[best_idx + 1]
        mid_lat, mid_lon = (a['lat'] + b['lat']) / 2, (a['lon'] + b['lon']) / 2
        d_lat, d_lon = b['lat'] - a['lat'], b['lon'] - a['lon']

        async def detour(factor):
            augmented = (waypoints[:best_idx + 1]
                         + [{'label': 'Detour', 'lat': mid_lat - d_lon * factor,
                             'lon': mid_lon + d_lat * factor}]
                         + waypoints[best_idx + 1:])
            coords = ';'.join(f"{w['lon']:.4f},{w['lat']:.4f}" for w in augmented)
            routes = await osrm_route(
                f'https://router.project-osrm.org/route/v1/driving/{coords}'
                '?overview=full&geometries=geojson&steps=true', timeout=8)
            return routes[0] if routes else None

        results = await asyncio.gather(*(detour(f) for f in (0.2, -0.2, 0.34, -0.34)))
        for candidate in results:
            if candidate and not _is_duplicate_route(candidate, collected):
                collected.append(candidate)
            if len(collected) >= 3:
                break
    return collected[:3]


def _weather_key(lat, lon):
    return f"{round(lat / 0.18) * 0.18:.2f},{round(lon / 0.18) * 0.18:.2f}"


async def _fetch_weather_chunk(chunk, forecast_days):
    """chunk: list of (key, entry). Returns list of forecast items."""
    lats = ','.join(f"{e['coord']['lat']:.4f}" for _, e in chunk)
    lons = ','.join(f"{e['coord']['lon']:.4f}" for _, e in chunk)
    url = ('https://api.open-meteo.com/v1/forecast'
           f'?latitude={lats}&longitude={lons}'
           '&hourly=wind_speed_10m,wind_gusts_10m,rain,snowfall,temperature_2m,weather_code,visibility'
           f'&wind_speed_unit=mph&precipitation_unit=inch&temperature_unit=fahrenheit'
           f'&timezone=GMT&forecast_days={forecast_days}')
    last_status = 0
    for delay in (0, 1.2, 2.6):
        if delay:
            await asyncio.sleep(delay)
        resp = await _get_client().get(url, timeout=8)
        last_status = resp.status_code
        if resp.is_success:
            data = resp.json()
            return data if isinstance(data, list) else [data]
        if resp.status_code not in (429, 503):
            raise RuntimeError(f'Weather API responded with status {resp.status_code}')
    if last_status == 429:
        raise RuntimeError('Open-Meteo weather rate limit reached (HTTP 429). '
                           'Please wait 10–15 seconds and click Analyze Routes again.')
    raise RuntimeError(f'Weather API responded with status {last_status}')


async def fetch_open_meteo_batch(coords, forecast_days=4):
    if not coords:
        return []
    output = [None] * len(coords)
    uncached = {}
    keys = [_weather_key(c['lat'], c['lon']) for c in coords]
    cached_map = await cache.aget_many(
        [_cache_key('weather', f'{k}:{forecast_days}') for k in set(keys)])
    for idx, coord in enumerate(coords):
        key = keys[idx]
        cached = cached_map.get(_cache_key('weather', f'{key}:{forecast_days}'))
        if cached is not None:
            output[idx] = cached
        elif key in uncached:
            uncached[key]['indices'].append(idx)
        else:
            uncached[key] = {'coord': coord, 'indices': [idx]}
    entries = list(uncached.items())
    chunks = [entries[i:i + 50] for i in range(0, len(entries), 50)]
    if chunks:
        # Chunks parallel (asyncio.gather), har chunk ke andar 429 retry.
        chunk_items = await asyncio.gather(
            *(_fetch_weather_chunk(chunk, forecast_days) for chunk in chunks))
        to_cache = {}
        for chunk, items in zip(chunks, chunk_items):
            for (key, entry), item in zip(chunk, items):
                if not item:
                    continue
                to_cache[_cache_key('weather', f'{key}:{forecast_days}')] = item
                for target in entry['indices']:
                    output[target] = item
        if to_cache:
            await cache.aset_many(to_cache, WEATHER_CACHE_TTL)
    return [x for x in output if x]


def simplify_for_response(coords):
    return simplify_route_polyline(coords, 0.000008, 12000)


async def fetch_live_road_and_nws_hazards(points, min_lat, min_lon, max_lat, max_lon):
    cache_key = _cache_key(
        'hazards', f'{min_lat:.2f},{min_lon:.2f},{max_lat:.2f},{max_lon:.2f}')
    cached = await cache.aget(cache_key)
    if cached is not None:
        return cached
    nws_map, road_hazards = {}, []

    async def nws_for_point(pt):
        found = []
        try:
            resp = await _get_client().get(
                'https://api.weather.gov/alerts/active',
                params={'point': f"{pt['lat']:.4f},{pt['lon']:.4f}"},
                headers={'User-Agent': 'SafeHaul-TruckSafety/1.0 (dispatch@safehaul.local)',
                         'Accept': 'application/geo+json'}, timeout=4)
            if not resp.is_success:
                return found
            for feat in resp.json().get('features') or []:
                props = feat.get('properties') or {}
                if not props.get('event'):
                    continue
                alert_id = feat.get('id') or f"{props['event']}-{props.get('areaDesc')}"
                found.append((alert_id, props, pt))
        except Exception:
            pass
        return found

    async def overpass():
        found = []
        if max_lat - min_lat > 6 or max_lon - min_lon > 8:
            return found
        bbox = f'{min_lat:.3f},{min_lon:.3f},{max_lat:.3f},{max_lon:.3f}'
        query = (f'[out:json][timeout:4];(way["highway"="construction"]({bbox});'
                 f'way["access"="no"]["highway"~"motorway|trunk|primary"]({bbox});'
                 f'way["motor_vehicle"="no"]["highway"~"motorway|trunk|primary"]({bbox});'
                 f'way["hazard"~"landslide|rockfall|flooding"]({bbox});'
                 f'node["natural"="landslide"]({bbox});'
                 f'way["smoothness"~"very_bad|horrible"]({bbox}););out center 22;')
        try:
            resp = await _get_client().post('https://overpass-api.de/api/interpreter',
                                            data={'data': query}, timeout=4)
            if not resp.is_success:
                return found
            for el in resp.json().get('elements') or []:
                center = el.get('center') or {}
                pt_lat = center.get('lat', el.get('lat'))
                pt_lon = center.get('lon', el.get('lon'))
                if pt_lat is None or pt_lon is None:
                    continue
                tags = el.get('tags') or {}
                label = tags.get('name') or tags.get('ref') or 'Highway Segment'
                if tags.get('hazard') in ('landslide', 'rockfall') or tags.get('natural') == 'landslide':
                    found.append({'id': f"osm-slide-{el['id']}", 'category': 'landslide',
                                  'severity': 'No Travel',
                                  'title': f'Landslide / Rockfall Zone · {label}',
                                  'detail': 'OpenStreetMap flags an active landslide or rockfall hazard along this roadway.',
                                  'lat': pt_lat, 'lon': pt_lon, 'source': 'OpenStreetMap'})
                elif tags.get('access') == 'no' or tags.get('motor_vehicle') == 'no':
                    found.append({'id': f"osm-close-{el['id']}", 'category': 'closure',
                                  'severity': 'No Travel',
                                  'title': f'Road Closure · {label}',
                                  'detail': 'OpenStreetMap reports restricted/no vehicle access on this roadway.',
                                  'lat': pt_lat, 'lon': pt_lon, 'source': 'OpenStreetMap'})
                elif tags.get('highway') == 'construction':
                    found.append({'id': f"osm-const-{el['id']}", 'category': 'construction',
                                  'severity': 'Moderate',
                                  'title': f'Road Construction · {label}',
                                  'detail': 'Active highway construction / roadwork reported in OpenStreetMap.',
                                  'lat': pt_lat, 'lon': pt_lon, 'source': 'OpenStreetMap'})
                elif tags.get('smoothness'):
                    found.append({'id': f"osm-rough-{el['id']}", 'category': 'rough_road',
                                  'severity': 'Moderate',
                                  'title': f'Damaged / Rough Road · {label}',
                                  'detail': f"OSM road surface condition: {tags['smoothness'].replace('_', ' ')}.",
                                  'lat': pt_lat, 'lon': pt_lon, 'source': 'OpenStreetMap'})
        except Exception:
            pass
        return found

    # NWS points + Overpass sab parallel; slow ho to fallback empty list.
    results = await asyncio.gather(
        *(nws_for_point(pt) for pt in points[:3]), overpass())
    overpass_hazards = results[-1]
    for found in results[:-1]:
        for alert_id, props, pt in found:
            if alert_id in nws_map:
                continue
            nws_map[alert_id] = {'id': alert_id, 'event': props['event'],
                                 'severity': props.get('severity') or 'Moderate',
                                 'headline': props.get('headline') or props['event'],
                                 'areaDesc': props.get('areaDesc') or ''}
            evt = props['event'].lower()
            blocking = any(w in evt for w in ('landslide', 'debris', 'flash flood',
                                              'blizzard', 'ice storm'))
            road_hazards.append({
                'id': f'nws-{len(road_hazards)}',
                'category': ('landslide' if ('landslide' in evt or 'debris' in evt)
                             else 'closure' if blocking and props.get('severity') == 'Extreme'
                             else 'weather_warning'),
                'severity': ('No Travel' if props.get('severity') == 'Extreme'
                             else 'Severe' if props.get('severity') == 'Severe' else 'High'),
                'title': f"NWS {props['event']}",
                'detail': props.get('headline') or props.get('areaDesc') or props['event'],
                'lat': pt['lat'], 'lon': pt['lon'], 'source': 'NWS'})
    road_hazards.extend(overpass_hazards)

    result = {'nwsAlerts': list(nws_map.values()), 'roadHazards': road_hazards[:20]}
    await cache.aset(cache_key, result, HAZARD_CACHE_TTL)
    return result
