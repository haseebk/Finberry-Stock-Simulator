import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// CRA compatibility: the app reads Firebase config and the API-base flag from
// `process.env.REACT_APP_*`. Vite normally only exposes `import.meta.env`, so we
// load the REACT_APP_-prefixed vars and define `process.env` for the client bundle.
// This keeps all existing `process.env.REACT_APP_*` reads working unchanged.
//
// Everything listed here is PUBLIC: it ends up in the JavaScript sent to browsers.
// Never add server secrets (REACT_APP_DB, REACT_APP_FINBERRY_TWELVEDATA_API_KEY).
const CLIENT_ENV_VARS = [
  'REACT_APP_API_URL',
  'REACT_APP_FINBERRY_API_KEY',
  'REACT_APP_FINBERRY_AUTH_DOM',
  'REACT_APP_FINBERRY_PROJECT_ID',
  'REACT_APP_FINBERRY_STORAGE_BUCKET',
  'REACT_APP_FINBERRY_MESSAGE_SENDER_ID',
  'REACT_APP_FINBERRY_APP_ID',
];

export default defineConfig(({ mode }) => {
  const allEnv = loadEnv(mode, process.cwd(), 'REACT_APP_');
  const env = Object.fromEntries(
    CLIENT_ENV_VARS.filter((name) => allEnv[name]).map((name) => [name, allEnv[name]])
  );

  // Fail a Vercel build rather than ship a site that can't reach its API or log in.
  const missing = CLIENT_ENV_VARS.filter((name) => !env[name]);
  if (process.env.VERCEL && missing.length > 0) {
    throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  }

  return {
    plugins: [react()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      port: 3000,
    },
    build: {
      // Match CRA's output directory so existing deploy config keeps working.
      outDir: 'build',
    },
    define: {
      'process.env': JSON.stringify({ ...env, NODE_ENV: mode }),
    },
  };
});
