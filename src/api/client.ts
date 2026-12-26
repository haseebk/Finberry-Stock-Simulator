import axios from 'axios';
import { auth } from '@/lib/firebase';

// Single source of truth for the API base URL. Production builds must set
// REACT_APP_API_URL (vite.config.ts fails the build otherwise); without it we
// only ever talk to a local server.
const baseURL = (process.env.REACT_APP_API_URL || 'http://localhost:5000').replace(/\/*$/, '/');

const api = axios.create({ baseURL });

// Attach the Firebase ID token so the server can verify the caller's identity
// instead of trusting an email in the URL. Server-side verification lands in
// Phase 3; until then this header is harmless. Requests proceed unauthenticated
// when no user is signed in.
api.interceptors.request.use(async (config) => {
  const current = auth?.currentUser;
  if (current) {
    try {
      const token = await current.getIdToken();
      if (config.headers) {
        config.headers.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Token retrieval failed; send the request without an auth header.
    }
  }
  return config;
});

export default api;
