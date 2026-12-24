import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ERROR_MESSAGE, OUTAGE_MESSAGE, PRIMARY_RETRY_DELAYS_MS, classifyPrimaryResult, submitForm,
} from './form-transport';

const sent = { status: 200, body: { sent: true } };
const invalid = (message?: string) => ({
  status: 400, body: { error: 'invalid_form_payload', ...(message && { message }) },
});

describe('classifyPrimaryResult', () => {
  it('treats only a 2xx with sent true as a success', () => {
    expect(classifyPrimaryResult(sent)).toEqual({ kind: 'success' });
    expect(classifyPrimaryResult({ status: 200, body: { ok: true } })).toEqual({ kind: 'outage' });
    expect(classifyPrimaryResult({ status: 200, body: null })).toEqual({ kind: 'outage' });
  });

  it("treats a structured 4xx as the visitor's problem and a 404 as an outage", () => {
    expect(classifyPrimaryResult(invalid('Fix it'))).toEqual({ kind: 'user-error', message: 'Fix it' });
    expect(classifyPrimaryResult(invalid())).toEqual({ kind: 'user-error', message: DEFAULT_ERROR_MESSAGE });
    expect(classifyPrimaryResult({ status: 404, body: { error: 'not_found' } })).toEqual({ kind: 'outage' });
    expect(classifyPrimaryResult({ status: 500, body: { error: 'chat_delivery_failed' } })).toEqual({ kind: 'outage' });
    expect(classifyPrimaryResult({ networkError: true })).toEqual({ kind: 'outage' });
  });
});

describe('submitForm', () => {
  const success = { outcome: 'success' };
  const outage = { outcome: 'outage', message: OUTAGE_MESSAGE };
  const message = 'Please fill in your name, email and message.';
  const spent = { status: 400, body: { error: 'missing_turnstile_token', message: 'Turnstile token is required' } };

  const cases = [
    { name: 'reports a success once and does not retry it',
      replies: [sent], expected: success, count: 1, delays: [] },
    { name: 'retries an outage twice and then reports the outage message',
      replies: [{ status: 500, body: 'upstream exploded' }], expected: outage, count: 3, delays: PRIMARY_RETRY_DELAYS_MS },
    { name: 'recovers when a retry succeeds',
      replies: [{ status: 502, body: { error: 'chat_delivery_failed' } }, sent], expected: success, count: 2 },
    { name: 'surfaces a validation error from the first attempt without retrying',
      replies: [invalid(message)], expected: { outcome: 'error', message }, count: 1 },
    { name: 'does not trust a 4xx that follows an outage, because the token is spent',
      replies: [{ status: 503, body: 'gateway' }, spent], expected: outage, count: 2 },
  ];
  for (const { name, replies, expected, count, delays } of cases) it(name, async () => {
    const calls: Array<{ url: string; payload: unknown }> = [];
    const slept: number[] = [];
    const result = submitForm({
      endpoint: 'https://api.example/api/classics_forms',
      payload: { formId: 'classics_contact', message: 'Hello' },
      deps: {
        async fetch(input, init) {
          const { status, body } = replies[Math.min(calls.length, replies.length - 1)];
          calls.push({ url: String(input), payload: JSON.parse(String(init?.body ?? '{}')) });
          return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
            status, headers: { 'content-type': 'application/json' },
          });
        },
        async sleep(ms) { slept.push(ms); },
      },
    });
    await expect(result).resolves.toEqual(expected);
    expect(calls).toHaveLength(count);
    if (delays) expect(slept).toEqual(delays);
  });

  it('reports an outage when there is nothing to post to', async () => {
    await expect(submitForm({ endpoint: '', payload: {}, deps: { fetch: null } })).resolves.toEqual(outage);
  });
});
