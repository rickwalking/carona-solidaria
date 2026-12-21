import {
  ApiProblem,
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
  const keys = failures.map(problemMessageKey);
  expect(new Set(keys).size).toBe(KNOWN_PROBLEM_TYPES.length + 3);
  for (const key of keys) expect(i18n.exists(key)).toBe(true);
});
