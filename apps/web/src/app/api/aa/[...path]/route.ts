import { forward } from '@/lib/forward';

// The forwarding to the Railway service (see lib/forward.ts). It must run on the server, on every call, with the time a settlement
// can take. Only GET and POST are defined: any other method is answered by Next with a 405 before this code runs.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type Context = { params: Promise<{ path: string[] }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  const { path } = await context.params;
  return forward(request, path, { env: process.env });
}

export async function POST(request: Request, context: Context): Promise<Response> {
  const { path } = await context.params;
  return forward(request, path, { env: process.env });
}
