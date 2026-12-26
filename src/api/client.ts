import axios from 'axios';
import { auth } from '@/lib/firebase';

// Single source of truth for the API base URL. Production builds must set
// REACT_APP_API_URL (vite.config.ts fails the build otherwise); without it we
// only ever talk to a local server.
const baseURL = (process.env.REACT_APP_API_URL || 'http://localhost:5000').replace(/\/*$/, '/');

// Absolute URLs are refused so the ID token below can only go to our own server.
const api = axios.create({ baseURL, allowAbsoluteUrls: false });

// Attach the Firebase ID token, which is how the server knows who is calling.
// Requests proceed unauthenticated when no user is signed in.
api.interceptors.request.use(async (config) => {
  // On a page load Firebase takes a moment to restore the session. Without this
  // wait, the first requests after a refresh would go out signed out and fail.
  await auth?.authStateReady();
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
