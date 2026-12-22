import * as Sentry from '@sentry/react-native';
import { http } from 'msw';

import { apiFetch } from '@/api/client';

import { problem, server, url } from '../support/server';

const answer = async (status: number, type?: string) => {
  server.use(http.get(url('/api/v1/x'), () => problem(status, type)));
  await apiFetch('/api/v1/x?lat=-23.5505').catch(() => undefined);
};

it('reports a problem type it does not know, once, and nothing but the type', async () => {
  await answer(409, 'https://api.example.org/problems/brand-new');
  await answer(409, 'brand-new');
  expect(jest.mocked(Sentry.captureMessage).mock.calls).toEqual([
    ['unknown-problem-type', { level: 'warning', tags: { problem_type: 'brand-new' } }],
  ]);
});

it('does not repeat a type that is not a plain name', async () => {
  await answer(400, 'Maria 11987654321');
  expect(jest.mocked(Sentry.captureMessage).mock.calls).toEqual([
    ['unknown-problem-type', { level: 'warning', tags: { problem_type: 'malformed' } }],
  ]);
});

it.each([
  [409, 'offer-full'],
  [429, 'rate-limited'],
  [404, 'event-not-found'],
  [422, 'validation-error'],
  [500, undefined],
])('does not report %i %s', async (status, type) => {
  await answer(status, type);
  expect(Sentry.captureMessage).not.toHaveBeenCalled();
});
