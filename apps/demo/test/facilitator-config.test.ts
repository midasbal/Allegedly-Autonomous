import { describe, expect, it } from 'vitest';
import { readFacilitatorConfig } from '../src/config.js';
import { createFacilitatorApp, type FacilitatorLike } from '../src/facilitator.js';

const SELLER = '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f';
const OTHER = '0x000000000000000000000000000000000000dEaD';
const base = { AA_FACILITATOR_KEY_FILE: '/not/read/in/this/test' };

describe('the facilitator recipient allow-list is on by default', () => {
  it('defaults to the seller pay-to address', () => {
    expect(readFacilitatorConfig({ ...base, AA_SELLER_PAY_TO: SELLER }).payToAllow).toEqual([SELLER]);
  });

  it('an explicit list replaces the default', () => {
    const config = readFacilitatorConfig({
      ...base,
      AA_SELLER_PAY_TO: SELLER,
      AA_FACILITATOR_PAYTO_ALLOW: `${OTHER}, ${SELLER}`,
    });
    expect(config.payToAllow).toEqual([OTHER, SELLER]);
  });

  it('will not start with no recipient list at all', () => {
    expect(() => readFacilitatorConfig(base)).toThrow('AA_SELLER_PAY_TO or AA_FACILITATOR_PAYTO_ALLOW');
  });

  it('serves any recipient only when asked to, in so many words', () => {
    expect(readFacilitatorConfig({ ...base, AA_FACILITATOR_PAYTO_ALLOW: 'any' }).payToAllow).toBeUndefined();
    expect(() => readFacilitatorConfig({ ...base, AA_FACILITATOR_PAYTO_ALLOW: 'anyone' })).toThrow();
  });

  it.each([['not-an-address'], [`${SELLER},nope`]])('rejects %s', (list) => {
    expect(() => readFacilitatorConfig({ ...base, AA_FACILITATOR_PAYTO_ALLOW: list })).toThrow(
      'EVM addresses',
    );
  });
});

describe('a payment to any other recipient is refused at the facilitator', () => {
  // The official facilitator is replaced by a recording stand-in (test code only): what matters here is that the
  // service refuses before the facilitator is asked, using the allow-list that the default config produces.
  const stand = () => {
    const calls: string[] = [];
    const facilitator: FacilitatorLike = {
      getSupported: () => ({ kinds: [] }),
      verify: async () => (calls.push('verify'), { isValid: true }),
      settle: async () => (calls.push('settle'), { success: true }),
    };
    return { facilitator, calls };
  };
  const body = (payTo: string) =>
    JSON.stringify({
      x402Version: 2,
      paymentPayload: { x402Version: 2, payload: {} },
      paymentRequirements: { scheme: 'exact', network: 'eip155:84532', asset: SELLER, amount: '1000', payTo },
    });
  const post = (app: ReturnType<typeof createFacilitatorApp>, path: string, text: string) =>
    app.request(path, { method: 'POST', body: text, headers: { 'content-type': 'application/json' } });

  it('serves the seller and refuses everyone else, for verify and for settle', async () => {
    const { facilitator, calls } = stand();
    const config = readFacilitatorConfig({ ...base, AA_SELLER_PAY_TO: SELLER });
    const app = createFacilitatorApp({
      facilitator,
      log: () => undefined,
      ...(config.payToAllow ? { payToAllow: config.payToAllow } : {}),
    });
    expect((await post(app, '/verify', body(SELLER))).status).toBe(200);
    expect((await post(app, '/settle', body(SELLER))).status).toBe(200);
    for (const path of ['/verify', '/settle']) {
      const refused = await post(app, path, body(OTHER));
      expect(refused.status).toBe(403);
      expect(await refused.json()).toEqual({ error: 'recipient_not_served' });
    }
    expect(calls).toEqual(['verify', 'settle']);
  });
});
