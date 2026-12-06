// Vercel serverless function: every /api/... request is routed here by vercel.json.
// Vercel serves the pages in public/ itself, and Supabase settings come from the Vercel
// project's Environment Variables (the .env file is never uploaded).
import { handleApi } from '../src/app.js';

// The first request after the function has been idle downloads player data and projections.
export const config = { maxDuration: 60 };

export default function handler(req, res) {
  return handleApi(req, res);
}
