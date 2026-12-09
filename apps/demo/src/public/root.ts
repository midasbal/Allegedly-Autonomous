import { Hono } from 'hono';
import { proxyGuard, type GuardVariables } from './guard.js';

/**
 * The public service's one application: a health check that says nothing but "ok" and the version, then the shared secret
 * guard, then the routes (the sponsor, then the seller with its gate). The health check is registered before the guard and is
 * the only route outside it. The order matters, and a test fixes it: a route added anywhere else would be behind the guard
 * because the guard is a wildcard registered before every route but the health check.
 */
export function createPublicRoot(options: {
  secret: string;
  version: string;
  /** The applications whose routes are served, in order. Each is merged at the root, so the guard's client address reaches them. */
  apps: readonly Hono[];
}): Hono<{ Variables: GuardVariables }> {
  const root = new Hono<{ Variables: GuardVariables }>();
  root.get('/health', (c) =>
    c.json({ ok: true, version: options.version }, 200, { 'Cache-Control': 'no-store' }),
  );
  root.use('*', proxyGuard({ secret: options.secret, exempt: ['/health'] }));
  for (const app of options.apps) root.route('/', app);
  root.notFound((c) => c.json({ error: 'not_found' }, 404));
  return root;
}
