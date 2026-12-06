// Fantasy Football Assistant — zero-dependency Node server.
// The request handling itself lives in src/app.js.
//   - On your computer, `npm start` runs this file and it listens on PORT (default 3000).
//   - On Vercel (Framework Preset "Node"), Vercel loads this file and calls the exported handler
//     for each request, so it must not start its own server there. Vercel loads it with
//     require(), which is why this file uses plain imports and no top-level `await`.
import http from 'node:http';
import path from 'node:path';
import { ROOT } from './src/util.js';
import { handleRequest } from './src/app.js';
import { loadPlayers } from './src/players.js';

export default handleRequest;

if (!process.env.VERCEL) {
  // Load .env (Supabase settings, PORT). On Vercel these come from the project's Environment
  // Variables. Settings are read when a request comes in, so loading them here is early enough.
  try {
    process.loadEnvFile?.(path.join(ROOT, '.env'));
  } catch {
    /* no .env file — fine */
  }
  const PORT = Number(process.env.PORT) || 3000;
  http.createServer(handleRequest).listen(PORT, () => {
    console.log(`Fantasy Football Assistant running at http://localhost:${PORT}`);
    loadPlayers().catch((err) => console.error('[players] failed to load:', err.message));
  });
}
