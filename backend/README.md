# Spotter / SafeHaul — Async Django Backend

Node.js + Express (TypeScript) `server.ts` ki 8 APIs ab Async Django par
hain, exact wahi JSON request/response format. React + Leaflet frontend
(3D Drive Mode, navigation, alarms, speedometer, map) 100% same hai,
zero UI change.

## Stack (performance plan)
- Django async views + djangorestframework (installed/configured; DRF
  `api_view` sync-only hai, is liye async views + JsonResponse, same JSON)
- django-cors-headers (alag frontend domain ke liye)
- httpx.AsyncClient + asyncio.gather — saari external calls parallel
  (OSRM, Open-Meteo, NWS, Overpass, Photon, Nominatim). `requests` nahi.
- uvicorn ASGI server (production: gunicorn + UvicornWorker bhi chalega)
- Django cache LocMemCache: geocode 1h, Open-Meteo grid 10 min,
  Overpass/NWS hazards 10 min
- Tight timeouts 4–8s, graceful fallbacks (NWS/Overpass slow ho to
  empty list, route analysis fail nahi hota; Open-Meteo 429 retry)

## Structure
- `routing_api/services/risk_engine.py` — wind/rain/snow thresholds,
  load weight rules, route ranking
- `routing_api/services/geometry.py` — haversine, Douglas-Peucker
  (0.000008), checkpoint sampling 10/25/50 mi, OSRM steps, slow zones
- `routing_api/services/external_clients.py` — httpx async clients
- `routing_api/views.py`, `config/urls.py` — 8 APIs

## APIs
- GET  /api/health
- GET  /api/geocode?q=Chicago
- GET  /api/reverse-geocode?lat=..&lon=..
- POST /api/analyze-routes
- POST /api/find-hazardous-corridor
- POST /api/off-route-recovery
- GET  /api/point-weather?lat=..&lon=..&loadWeightLbs=..
- POST /api/avoid-hazard-reroute

## Run (development)
Backend:
    cd backend
    python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
    .venv/bin/uvicorn config.asgi:application --port 8000

Frontend (alag terminal, app root se):
    npm install --legacy-peer-deps
    npm run dev
Vite proxy `/api` → http://127.0.0.1:8000 (vite.config.ts main hai),
frontend fetch('/api/...') bina code change Django par jati hain.

## Run (production, aik hi server)
    npm run build
    cd backend && .venv/bin/uvicorn config.asgi:application --host 0.0.0.0 --port 8000
WhiteNoise built React `dist/` serve karta hai, SPA fallback Django
urls main hai, `/api/*` Django handle karta hai.
Alag frontend deploy ho to build time par `VITE_API_URL=https://backend-url`.

Env: DJANGO_SECRET_KEY, DJANGO_DEBUG=false, DJANGO_ALLOWED_HOSTS=domain
