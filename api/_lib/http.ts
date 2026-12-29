export function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

export function problem(code: string, message: string, status: number, headers: Record<string, string> = {}) {
  return json({ error: { code, message } }, status, headers);
}

// Best-effort, per-instance limiter. It stops a single visitor from draining the
// provider quota; it is not a substitute for a provider-side spending cap.
const hits = new Map<string, number[]>();

export function rateLimit(request: Request, limit = 30, windowMs = 60_000) {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || request.headers.get('x-real-ip') || 'local';
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) {
    const retryAfter = Math.ceil((windowMs - (now - recent[0])) / 1000);
    return problem('rate-limited', 'Too many requests. Try again in a minute.', 429, { 'retry-after': String(retryAfter) });
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return null;
}

/** Turn an upstream provider failure into a stable error for the browser. */
export async function upstreamProblem(response: Response) {
  const detail = await response.text().catch(() => '');
  if (response.status === 429) return problem('rate-limited', 'The speech provider is rate limiting requests. Try again shortly.', 429);
  if (response.status === 401 || response.status === 403)
    return problem('provider-auth', 'The server’s provider key was rejected. Check the API key in the deployment settings.', 502);
  if (response.status === 413) return problem('file-too-large', 'The provider rejected the file as too large.', 413);
  console.error('upstream error', response.status, detail.slice(0, 500));
  return problem('provider-error', `The provider returned an error (${response.status}).`, 502);
}
