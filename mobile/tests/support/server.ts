import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

import { API } from './env';

export const server = setupServer();

export const url = (path: string) => `${API}${path}`;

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

/** `/me` for a member with this status; 401 unless the token is one of `accepted`. */
export function meHandler(status: string, accepted?: string[], needsOnboarding = false) {
  return http.get(url('/api/v1/me'), ({ request }) =>
    accepted && !accepted.includes(bearer(request) ?? '')
      ? unauthorized()
      : HttpResponse.json({ status, needs_onboarding: needsOnboarding }),
  );
}
