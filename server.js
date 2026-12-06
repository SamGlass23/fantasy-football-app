// Fantasy Football Assistant — zero-dependency Node server for running the app on your computer.
// The request handling itself lives in src/app.js (Vercel uses it through api/index.js).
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
const { loadPlayers } = await import('./src/players.js');

const PORT = Number(process.env.PORT) || 3000;

http.createServer(handleRequest).listen(PORT, () => {
  console.log(`Fantasy Football Assistant running at http://localhost:${PORT}`);
  loadPlayers().catch((err) => console.error('[players] failed to load:', err.message));
});
