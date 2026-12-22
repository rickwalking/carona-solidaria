import {
  ApiProblem,
  isExpectedProblem,
  KNOWN_PROBLEM_TYPES,
  NetworkError,
  parseProblem,
  problemMessageKey,
} from '@/api/problem';
import { i18n } from '@/i18n';

it.each([
  'offer-full',
  'https://x.test/problems/offer-full',
  'urn:problem:offer-full',
  '/p/offer-full?a=1',
])('recognises %s', (type) => {
  expect(parseProblem(409, JSON.stringify({ type })).type).toBe('offer-full');
});

it.each(['', '<html>', 'null', '[]', '{"type": 3, "errors": "x"}'])(
  'survives the body %j',
  (body) => {
    expect(parseProblem(500, body)).toMatchObject({ status: 500, type: 'unknown', errors: [] });
  },
);

it('keeps field errors but never puts server text in the message', () => {
  const problem = parseProblem(
    422,
    '{"type":"validation","title":"Maria","errors":[{"loc":"phone"}]}',
  );
  expect(problem).toMatchObject({ rawType: 'validation', errors: [{ loc: 'phone' }] });
  expect(problem.message).not.toContain('Maria');
});

it('maps every failure to a translated message', () => {
  const failures = [
    ...KNOWN_PROBLEM_TYPES.map((type) => new ApiProblem(409, type, type, undefined, [])),
    parseProblem(429, ''),
    parseProblem(500, ''),
    new NetworkError('timeout'),
    new Error('other'),
  ];
  const keys = failures.map((failure) => problemMessageKey(failure));
  expect(new Set(keys).size).toBe(KNOWN_PROBLEM_TYPES.length + 3);
  for (const key of keys) expect(i18n.exists(key)).toBe(true);
});

it('reports a refused sign-in, which can mean that our setup is broken', () => {
  const expected = (type: string) => isExpectedProblem(parseProblem(401, JSON.stringify({ type })));
  expect(expected('invalid-id-token')).toBe(false);
  expect(expected('invalid-authorization-code')).toBe(false);
  for (const type of ['consent-required', 'not-onboarded', 'restore-window-closed', 'new-type']) {
    expect(expected(type)).toBe(type !== 'new-type');
  }
});

it.each([
  [404, 'not-found', 'ride', 'Esta carona não está mais disponível.'],
  [
    409,
    'offer-full',
    'driver',
    'Sua carona já está cheia. Para aceitar, cancele outra reserva antes.',
  ],
  [409, 'already-booked', 'driver', 'Essa pessoa já conseguiu outra carona para este trajeto.'],
] as const)('says %i %s in the words of the %s screens', (status, type, context, text) => {
  const problem = parseProblem(status, JSON.stringify({ type }));
  expect(i18n.t(problemMessageKey(problem, context))).toBe(text);
  expect(i18n.t(problemMessageKey(problem))).not.toBe(text);
});

it('tells a used-up day of searches from too many calls in a minute', () => {
  const text = (type: string) =>
    i18n.t(problemMessageKey(parseProblem(429, JSON.stringify({ type }))));
  expect(text('nearby-limit')).toBe(
    'Você fez muitas buscas hoje. A lista volta a atualizar amanhã.',
  );
  expect(text('rate-limited')).toBe(
    'Muitas tentativas seguidas. Espere um minuto e tente de novo.',
  );
});

it.each([
  'nearby-limit',
  'search-too-far',
  'offer-required',
  'already-requested',
  'direction-in-use',
  'event-already-started',
  'invalid-booking-transition',
  'invalid-departure',
  'offer-closed',
  'offer-departed',
  'own-offer',
  'pickup-too-far',
  'request-closed',
  'rides-busy',
  'seats-below-accepted',
  'no-show-too-early',
  'report-limit',
])('has a text of its own for %s of the rides API', (type) => {
  const problem = parseProblem(409, JSON.stringify({ type }));
  expect(problem.type).toBe(type);
  expect(i18n.exists(problemMessageKey(problem))).toBe(true);
});
