# SafeHaul / Spotter — Weather-Aware Truck Routing

React frontend + Django backend. Map aur frontend design bilkul original hai;
backend pehle Node.js/Express (TypeScript) tha, ab same APIs Django par hain.

## Run Locally

**Prerequisites:** Node.js, Python 3.10+

1. Backend (Django, port 8000):
   ```
   cd backend
   python3 -m venv .venv
   .venv/bin/pip install -r requirements.txt
   .venv/bin/python manage.py runserver 0.0.0.0:8000
   ```
2. Frontend (alag terminal, app root se):
   ```
   npm install --legacy-peer-deps
   npm run dev
   ```
   Vite `/api` calls Django backend par proxy karta hai.

## Production (aik hi server)
```
npm install --legacy-peer-deps && npm run build
cd backend && .venv/bin/gunicorn config.wsgi:application --bind 0.0.0.0:8000
```
Django built React app (`dist/`) bhi serve karta hai.
Frontend alag deploy ho to build time par `VITE_API_URL=https://django-backend-url` set karo.

Backend details: [backend/README.md](backend/README.md)
