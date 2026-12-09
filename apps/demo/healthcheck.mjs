// The container's health check: asks the service's own /health on loopback and succeeds only for { ok: true }.
// The route needs no secret and says nothing but "ok" and the version.
const port = process.env.PORT || '8080';

try {
  const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(4000) });
  const body = await response.json();
  process.exit(response.ok && body.ok === true ? 0 : 1);
} catch {
  process.exit(1);
}
