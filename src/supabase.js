// Minimal Supabase client using fetch (no npm packages needed).
// Talks to two Supabase services: Auth (/auth/v1) for accounts and the REST API (/rest/v1)
// for the teams table. Settings come from .env — see .env.example and README.

export function supabaseConfig() {
  const url = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  // New projects call this the "publishable" key; older ones call it the "anon" key. Either works.
  const key = (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
  return { url, key, configured: Boolean(url && key) };
}

export function notConfiguredError() {
  return Object.assign(new Error('Supabase is not set up yet. Add SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY to the .env file (see README), then restart the app.'), { status: 503 });
}

/** Turn Supabase's various error shapes into one readable message. */
export function supabaseErrorMessage(body, status) {
  const msg = body?.msg || body?.error_description || body?.message || body?.error || '';
  const code = body?.error_code || body?.code || '';
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(msg)) return 'Wrong email or password.';
  if (code === 'email_not_confirmed' || /email not confirmed/i.test(msg)) return 'Confirm your email first: open the link Supabase emailed you, then log in.';
  if (code === 'user_already_exists' || /already registered/i.test(msg)) return 'An account with that email already exists. Try logging in.';
  if (code === 'weak_password') return msg || 'That password is too weak.';
  if (code === 'over_email_send_rate_limit' || /rate limit/i.test(msg)) return 'Too many attempts. Wait a few minutes and try again.';
  if (code === 'otp_expired') return 'That email link has expired. Request a new one.';
  return msg || `Supabase request failed (${status})`;
}

/**
 * Call Supabase. `token` is the logged-in user's access token; with it, Row Level Security
 * limits the REST API to that user's own rows.
 */
export async function supabaseFetch(path, { method = 'GET', token, body, headers = {} } = {}) {
  const { url, key, configured } = supabaseConfig();
  if (!configured) throw notConfiguredError();
  let res;
  try {
    res = await fetch(url + path, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${token || key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw Object.assign(new Error(`Could not reach Supabase at ${url} (${err.cause?.code || err.message}). Check SUPABASE_URL in .env.`), { status: 502 });
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text.slice(0, 200) };
  }
  if (!res.ok) {
    // 401/403 from Supabase mean "this login is no longer valid"; other 4xx are shown to the user.
    const status = res.status === 401 || res.status === 403 ? 401 : res.status < 500 ? (res.status === 422 ? 400 : res.status) : 502;
    throw Object.assign(new Error(supabaseErrorMessage(data, res.status)), { status, supabase: data });
  }
  return data;
}
