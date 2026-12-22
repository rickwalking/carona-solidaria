import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { API } from './env';

export const url = (path: string) => `${API}${path}`;

export const MEMBER_ID = '00000000-0000-4000-8000-000000000001';

export const CONFIG = {
  accent_color: '#BCD1E4',
  approval_time_text: null,
  church_name: 'Igreja Exemplo',
  devotional: [
    { placement: 'empty_state', reference: 'R1', text: 'Texto 1' },
    { placement: 'empty_state', reference: 'R2', text: 'Texto 2' },
    { placement: 'confirmation', reference: 'R3', text: 'Texto 3' },
  ],
  logo_url: 'https://example.org/logo.png',
  min_supported_version: { android: '0.1.0', ios: '0.1.0' },
  store_urls: { android: 'https://example.org/a', ios: 'https://example.org/i' },
  support_contact: 'contato@example.org',
};

export const configHandler = (changes: object = {}, etag = '"1"') =>
  http.get(url('/api/v1/config'), ({ request }) =>
    request.headers.get('If-None-Match') === etag
      ? new HttpResponse(null, { status: 304 })
      : HttpResponse.json({ ...CONFIG, ...changes }, { headers: { ETag: etag } }),
  );

const noItems = () => HttpResponse.json({ items: [], next_cursor: null });

export const server = setupServer(
  configHandler(),
  http.get(url('/api/v1/events'), noItems),
  http.get(url('/api/v1/me/rides'), noItems),
  http.get(url('/api/v1/me/location'), () =>
    HttpResponse.json({ area_point: null, changes_left_today: 3 }),
  ),
  http.get(url('/api/v1/me/inbox'), () =>
    HttpResponse.json({ items: [], next_cursor: null, unread_count: 0 }),
  ),
);

export function problem(status: number, type?: string) {
  return HttpResponse.json(
    { type: type ?? 'about:blank', title: 'x', status },
    { status, headers: { 'Content-Type': 'application/problem+json' } },
  );
}

export const unauthorized = () => problem(401);

export function bearer(request: Request): string | undefined {
  return request.headers.get('Authorization')?.replace('Bearer ', '');
}

const KINDS = ['terms', 'privacy', 'location', 'church_membership', 'analytics'] as const;

/** The consents of a member who agreed to `active`, all texts in version `version`. */
export const consents = (active: readonly string[] = [], version = '1') =>
  KINDS.map((kind) => ({
    kind,
    required: kind !== 'analytics',
    current_version: version,
    active: active.includes(kind),
  }));

/** `GET /me`, as the API answers for a member who has not told anything yet. */
export const memberBody = (changes: object = {}) => ({
  id: MEMBER_ID,
  name: null,
  email: 'maria.silva@example.org',
  phone: null,
  birth_date: null,
  role: 'member',
  status: 'approved',
  suspension_reason: null,
  needs_onboarding: false,
  deletion_requested_at: null,
  purge_due_at: null,
  consents: consents(),
  ...changes,
});

/** `/me` for a member with this status; 401 unless the token is one of `accepted`. */
export function meHandler(status: string, accepted?: string[], changes: object = {}) {
  return http.get(url('/api/v1/me'), ({ request }) =>
    accepted && !accepted.includes(bearer(request) ?? '')
      ? unauthorized()
      : HttpResponse.json(memberBody({ status, ...changes })),
  );
}
