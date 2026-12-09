import { relay, sharedLimiter } from '@/lib/node-relay';

// The same-origin relay to the Concordium node (see lib/node-relay.ts). The first segment is "node-relay:<port>" because the SDK
// builds its URL as "<base>:<port>/<service>/<method>"; anything that is not exactly that, or not on the allow-list, is a 404.
// It must run on the server, on every call. Only POST is defined: any other method is answered by Next with a 405.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

type Context = { params: Promise<{ node: string; service: string; method: string }> };

export async function POST(request: Request, context: Context): Promise<Response> {
  return relay(request, await context.params, { env: process.env, limiter: sharedLimiter });
}
