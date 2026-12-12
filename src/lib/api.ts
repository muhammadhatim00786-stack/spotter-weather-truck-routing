/**
 * Backend API base. Dev main Vite proxy /api ko Django (127.0.0.1:8000) par
 * bhejta hai, production main Django khud frontend serve karta hai — dono
 * surat main relative /api theek hai. Frontend alag deploy ho to build time
 * par VITE_API_URL=https://django-backend-url set kar do.
 */
const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? 'https://spotter-backend-green.vercel.app';

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}
