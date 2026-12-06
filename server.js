// Fantasy Football Assistant — zero-dependency Node server.
// The request handling itself lives in src/app.js.
//   - On your computer, `npm start` runs this file and it listens on PORT (default 3000).
//   - On Vercel, this file can be picked up as the app's server: Vercel imports it and calls the
//     exported handler, so it must not start its own server there. (api/index.js covers the
//     case where Vercel uses the api/ folder instead.)
import http from 'node:http';
import path from 'node:path';
import { ROOT } from './src/util.js';

// Load .env (Supabase settings, PORT) if present. On Vercel these come from the project settings.
try {
  process.loadEnvFile?.(path.join(ROOT, '.env'));
} catch {
  /* no .env file — fine */
}

const { handleRequest } = await import('./src/app.js');

export default handleRequest;

if (!process.env.VERCEL) {
  const { loadPlayers } = await import('./src/players.js');
  const PORT = Number(process.env.PORT) || 3000;
  http.createServer(handleRequest).listen(PORT, () => {
    console.log(`Fantasy Football Assistant running at http://localhost:${PORT}`);
    loadPlayers().catch((err) => console.error('[players] failed to load:', err.message));
  });
}
