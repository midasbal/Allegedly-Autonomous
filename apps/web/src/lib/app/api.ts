import { API_BASE } from './config';
import { AppError } from './errors';

export interface ApiAnswer<T> {
  status: number;
  body: T;
  headers: Headers;
}

/**
 * One call to the service through the site's forwarding. A refusal (the service's {error:"refused", reason}) becomes an AppError
 * carrying the reason code; a network failure becomes backend_unreachable. 202 is an answer, not an error (a report not yet final).
 */
export async function callApi<T = Record<string, unknown>>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<ApiAnswer<T>> {
  let response: Response;
  try {
    response = await fetchImpl(`${API_BASE}/${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch {
    throw new AppError('backend_unreachable');
  }
  let parsed: unknown = null;
  const text = await response.text();
  try {
    parsed = text === '' ? null : JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (!response.ok && response.status !== 202) {
    const reason =
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as { reason?: unknown }).reason === 'string'
        ? (parsed as { reason: string }).reason
        : typeof parsed === 'object' &&
            parsed !== null &&
            typeof (parsed as { error?: unknown }).error === 'string'
          ? (parsed as { error: string }).error
          : 'backend_unreachable';
    throw new AppError(reason, undefined, response.status);
  }
  return { status: response.status, body: parsed as T, headers: response.headers };
}

export interface SponsorInfo {
  sponsor: string;
  registries: {
    keyRegistry: { index: string; subindex: string };
    agentRegistry: { index: string; subindex: string };
  };
  calls: Record<string, { registry: 'keyRegistry' | 'agentRegistry'; maxExecutionEnergy: number }>;
  revoke: { entrypoint: string; reason: string };
  challengeTtlSeconds: number;
  budget: { remainingCount: number; exhausted: boolean };
}
