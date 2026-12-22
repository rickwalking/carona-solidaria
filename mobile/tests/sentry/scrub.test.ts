import * as Sentry from '@sentry/react-native';
import type { ErrorEvent, TransactionEvent } from '@sentry/react-native';

import { getEnv } from '@/lib/config/env';
import { initSentry } from '@/lib/sentry/init';
import {
  routeName,
  scrubBreadcrumb,
  scrubErrorEvent,
  scrubText,
  scrubTransactionEvent,
} from '@/lib/sentry/scrub';

const JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxIn0', 'c2lnbmF0dXJl'].join('.');

describe('scrubText', () => {
  it.each([
    '+55 11 91234-5678',
    '+5511912345678',
    '5511912345678',
    '(11) 91234-5678',
    '11912345678',
    '11 3123-4567',
    '+351 912 345 678',
    '(11) 9 1234-5678',
    '11 9 1234 5678',
    '91234-5678',
  ])('removes the phone %s', (phone) => {
    expect(scrubText(`ligar para ${phone} agora`)).toBe('ligar para [redacted] agora');
    expect(scrubText(`phone: ${phone}, x`)).toBe('phone=[redacted], x');
  });

  it('removes a push token, also from an address', () => {
    const token = `${'Expo'}nentPushToken[abc-123_X]`;
    expect(scrubText(`device ${token}, ok`)).toBe('device [redacted], ok');
    expect(scrubText(`device ${encodeURIComponent(token)}, ok`)).toBe('device [redacted], ok');
  });

  it.each(['maria.silva+x@igreja.org.br', 'maria%40igreja.org'])(
    'removes the email %s',
    (email) => {
      expect(scrubText(`to ${email}, ok`)).toBe('to [redacted], ok');
    },
  );

  it.each(['-23.55052, -46.633308', '-23.5 -46.6', '-23.55,-46.63', '-23.550'])(
    'removes the coordinates %s',
    (coordinates) => {
      expect(scrubText(`at (${coordinates})`)).toBe('at ([redacted])');
    },
  );

  it.each([
    '{"refresh_token":"opaque-abc"}',
    '{"id_token":"opaque-abc","provider":"apple"}',
    '{"authorization_code":"opaque-abc"}',
    'authorizationCode=opaque-abc',
    'nonce: opaque-abc',
    'refresh_token=opaque-abc',
    'refresh_token=opaque 11912345678-opaque'.replace(' ', '-'),
    'access_token: Bearer opaque-abc',
    String.raw`{\"refresh_token\":\"opaque-abc\"}`,
    '{"lat":-23.55,"lng":-46.63}',
    'lat=-23.55 lng=-46.63',
    'homeLng: -46.63',
    'api/v1/nearby?lat=-23.55&lng=-46.63',
  ])('removes named values from %s', (text) => {
    expect(scrubText(text)).not.toMatch(/opaque|23\.55|46\.63/);
  });

  it('removes tokens', () => {
    expect(scrubText(`token ${JWT} end`)).toBe('token [redacted] end');
    expect(scrubText('Authorization: Bearer abc.def-123')).toBe('Authorization: Bearer [redacted]');
  });

  it.each([
    [
      'GET https://api.test/v1/nearby?lat=-23.5&lng=1#x failed',
      'GET https://api.test/v1/nearby failed',
    ],
    ['GET /api/v1/nearby?lat=1 failed', 'GET /api/v1/nearby failed'],
    ['caronasolidaria://event/1?token=abc', 'caronasolidaria://event/1'],
  ])('strips the query string of %s', (text, expected) => {
    expect(scrubText(text)).toBe(expected);
  });

  it.each([
    'HTTP 503 after 15000 ms',
    'version 0.1.0 (12)',
    'Carona 3f2b8c1e-9a7d-4c2b-8e5f-1a2b3c4d5e6f',
  ])('keeps %s', (text) => expect(scrubText(text)).toBe(text));
});

it('bounds long text without leaving half a phone at the cut', () => {
  for (const phone of ['11912345678', '11 91234 5678', '(11) 91234-5678']) {
    for (let before = 3_990; before <= 4_000; before += 1) {
      const scrubbed = scrubText(`${'a '.repeat(before)}${phone} ${'b'.repeat(200_000)}`);
      expect(scrubbed.length).toBeLessThan(8_100);
      expect(scrubbed).not.toMatch(/\d/);
    }
  }
});

describe('events', () => {
  const personal = {
    message: `phone 11912345678 ${JWT}`,
    user: { id: '1', email: 'a@b.co', ip_address: '1.2.3.4' },
    server_name: 'host',
    request: { url: 'https://api.test/x?lat=-23.55052', headers: { Authorization: 'Bearer z' } },
    extra: {
      pickup_point: { lat: -23.55052, lng: -46.633308 },
      nested: [
        { latitude: -23.55052 },
        { access_token: 'plain', clientSecret: 'plain' },
        { note: 'a@b.co' },
      ],
      phone: 11912345678,
      center: [-23.55052, -46.633308],
      origin_lat: -23.5,
      homeLng: -46.6,
      args: [11912345678, 42],
    },
    tags: { route: '/event/[id]' },
    contexts: {
      device: {
        name: 'iPhone de Maria',
        model: 'iPhone16,1',
        memory_size: 5905514496,
        density: 2.625,
      },
      os: { name: 'iOS', version: '18.1' },
      trace: { trace_id: '12345678901234567890123456789012', span_id: '1234567890123456' },
    },
    breadcrumbs: [
      {
        category: 'http',
        data: { url: 'https://api.test/n?lat=-23.55052', 'http.query': 'lat=1' },
      },
      { category: 'console', message: 'Maria' },
    ],
  };
  const forbidden =
    /11912345678|eyJ|a@b\.co|1\.2\.3\.4|-23\.5|-46\.6|plain|Maria|Bearer z|"host"|lat=/;

  it('removes every kind of personal data and keeps what debugging needs', () => {
    const event: ErrorEvent = {
      ...personal,
      type: undefined,
      event_id: '11987654321011987654321011987654',
      release: 'app@0.1.0+1',
      exception: {
        values: [
          {
            type: 'Error',
            value: 'no seat for a@b.co',
            stacktrace: {
              frames: [
                { filename: 'app:///main.jsbundle', lineno: 12, vars: { email: 'a@b.co' } },
                { function: 'book' },
              ],
            },
          },
          { type: 'Error a@b.co' },
        ],
      },
    };
    const scrubbed = scrubErrorEvent(event);
    expect(JSON.stringify(scrubbed)).not.toMatch(forbidden);
    expect(scrubbed).toMatchObject({
      event_id: event.event_id,
      release: 'app@0.1.0+1',
      tags: { route: '/event/[id]' },
      extra: { args: ['[redacted]', 42] },
      request: { url: 'https://api.test/x' },
      contexts: {
        os: { name: 'iOS' },
        device: { model: 'iPhone16,1', memory_size: 5905514496, density: 2.625 },
        trace: personal.contexts.trace,
      },
      exception: {
        values: [{ stacktrace: { frames: [{ lineno: 12 }, { function: 'book' }] } }, {}],
      },
      breadcrumbs: [{ category: 'http', data: { url: 'https://api.test/n' } }],
    });
    expect(event.user).toBeDefined();
  });

  it('scrubs transactions the same way', () => {
    const event = { ...personal, type: 'transaction' } as TransactionEvent;
    expect(JSON.stringify(scrubTransactionEvent(event))).not.toMatch(forbidden);
  });

  it('drops circular values, and the whole event if scrubbing fails', () => {
    const loop: Record<string, unknown> = { ok: 1 };
    loop.self = loop;
    expect(scrubErrorEvent({ type: undefined, extra: { loop } })?.extra).toEqual({
      loop: { ok: 1, self: '[redacted]' },
    });
    const hostile = Object.defineProperty({}, 'x', {
      enumerable: true,
      get: () => {
        throw new Error('getter');
      },
    });
    expect(scrubErrorEvent({ type: undefined, extra: { hostile } })).toBeNull();
    const transaction = { type: 'transaction', extra: { hostile } } as TransactionEvent;
    expect(scrubTransactionEvent(transaction)).toBeNull();
  });
});

describe('breadcrumbs', () => {
  it('drops console output', () => {
    expect(scrubBreadcrumb({ category: 'console', message: 'x' })).toBeNull();
  });

  it('keeps only method, status and a bare URL for requests', () => {
    const data = { method: 'GET', status_code: 200, url: '/n?lat=1', request_body: 'Maria' };
    expect(scrubBreadcrumb({ category: 'fetch', data })?.data).toEqual({
      method: 'GET',
      status_code: 200,
      url: '/n',
    });
  });

  it('keeps route names only for navigation', () => {
    const data = { from: '/(app)/event/[id]', to: '/event/42?x=1', params: { name: 'Maria' } };
    expect(scrubBreadcrumb({ category: 'navigation', data })?.data).toEqual({
      from: '/(app)/event/[id]',
      to: '/event/[id]',
    });
    expect(routeName('/booking/3f2b8c1e-9a7d-4c2b-8e5f-1a2b3c4d5e6f/reveal')).toBe(
      '/booking/[id]/reveal',
    );
  });

  it.each(['touch', 'ui.multiClick'])('drops %s: it holds the words on screen', (category) => {
    const message = 'Touch event within element: Marcos Andrade';
    expect(scrubBreadcrumb({ category, message, data: { path: [{ label: 'x' }] } })).toBeNull();
  });

  it('knows a phone that is read digit by digit', () => {
    expect(scrubText('call 1 1 9 8 7 6 5 4 3 2 1 now')).toBe('call [redacted] now');
  });

  it('scrubs any other breadcrumb', () => {
    expect(
      scrubBreadcrumb({ category: 'ui', message: 'to a@b.co', data: { phone: '1', a: 1 } }),
    ).toEqual({ category: 'ui', message: 'to [redacted]', data: { phone: '[redacted]', a: 1 } });
    expect(scrubBreadcrumb({ category: 'ui' })).toEqual({ category: 'ui' });
  });
});

describe('initSentry', () => {
  it('does nothing without a DSN', () => {
    initSentry();
    expect(Sentry.init).not.toHaveBeenCalled();
  });

  it('starts without personal data and with every scrubber', () => {
    Object.assign(getEnv(), { sentryDsn: 'https://k@o1.ingest.de.sentry.io/1' });
    initSentry();
    Object.assign(getEnv(), { sentryDsn: undefined });
    const options = jest.mocked(Sentry.init).mock.calls[0]?.[0];
    expect(options).toMatchObject({
      environment: 'development',
      sendDefaultPii: false,
      enableNetworkBreadcrumbs: false,
      attachScreenshot: false,
      attachViewHierarchy: false,
      enableCaptureFailedRequests: false,
    });
    expect(options).not.toHaveProperty('tracesSampleRate');
    const event: ErrorEvent = { type: undefined, message: 'a@b.co' };
    expect(options?.beforeSend?.(event, {})).toEqual({ type: undefined, message: '[redacted]' });
    const transaction: TransactionEvent = { type: 'transaction', transaction: '/e/a@b.co' };
    expect(options?.beforeSendTransaction?.(transaction, {})).not.toEqual(transaction);
    expect(options?.beforeBreadcrumb?.({ category: 'console' })).toBeNull();
  });
});

describe('a request in the breadcrumbs', () => {
  const ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  const crumb = (path: string, category = 'fetch') =>
    scrubBreadcrumb({
      category,
      data: { method: 'POST', status_code: 204, url: `https://api.example.org/api/v1${path}` },
    });

  it('has no id of a member or a booking', () => {
    expect(crumb(`/bookings/${ID}/cancel`)?.data).toEqual({
      method: 'POST',
      status_code: 204,
      url: 'https://api.example.org/api/v1/bookings/[id]/cancel',
    });
  });

  it.each([
    `/bookings/${ID}/reports`,
    `/bookings/${ID}/block`,
    `/bookings/${ID}/no-show`,
    `/members/${ID}/block`,
    '/me/blocks?limit=100',
  ])('does not say that there was %s', (path) => {
    for (const category of ['fetch', 'xhr', 'http']) expect(crumb(path, category)).toBeNull();
  });
});
