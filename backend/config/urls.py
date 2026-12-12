import mimetypes
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, Http404
from django.urls import path, re_path

from routing_api import views


async def serve_frontend(request, resource=''):
    """Production: Django serves the built React app (../dist), SPA fallback.
    In dev the Vite server serves the frontend and proxies /api here."""
    dist = Path(settings.FRONTEND_DIST)
    if not dist.is_dir():
        raise Http404('Frontend build not found. Run npm run build, or use Vite dev server.')
    candidate = (dist / resource).resolve()
    if resource and candidate.is_file() and str(candidate).startswith(str(dist.resolve())):
        content_type = mimetypes.guess_type(candidate.name)[0] or 'application/octet-stream'
        return FileResponse(open(candidate, 'rb'), content_type=content_type)
    index = dist / 'index.html'
    if index.is_file():
        return FileResponse(open(index, 'rb'), content_type='text/html')
    raise Http404('Frontend build not found.')


urlpatterns = [
    path('api/health', views.health),
    path('api/geocode', views.geocode),
    path('api/reverse-geocode', views.reverse_geocode),
    path('api/analyze-routes', views.analyze_routes),
    path('api/find-hazardous-corridor', views.find_hazardous_corridor),
    path('api/off-route-recovery', views.off_route_recovery),
    path('api/point-weather', views.point_weather),
    path('api/avoid-hazard-reroute', views.avoid_hazard_reroute),
    re_path(r'^(?P<resource>.*)$', serve_frontend),
]
