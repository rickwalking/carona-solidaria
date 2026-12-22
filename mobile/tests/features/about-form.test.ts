import {
  aboutSchema,
  ageOf,
  maskPhone,
  refusedFields,
  toApiPhone,
  toIsoDate,
} from '@/features/auth/about-form';

const VALID = { name: 'Maria Silva', phone: '(11) 98765-4321', day: '3', month: '7', year: '1970' };
const invalid = (changes: object) =>
  aboutSchema.safeParse({ ...VALID, ...changes }).error?.issues.map(({ path }) => path[0]) ?? [];

it.each([
  ['', ''],
  ['1', '1'],
  ['119', '(11) 9'],
  ['1198765', '(11) 98765'],
  ['11987654321', '(11) 98765-4321'],
  ['119876543219', '(11) 98765-4321'],
  ['+55 11 98765-4321', '(11) 98765-4321'],
  // 55 is also an area code.
  ['55987654321', '(55) 98765-4321'],
])('writes %j as %j', (typed, shown) => {
  expect(maskPhone(typed)).toBe(shown);
});

it('sends the phone and the date as the API takes them', () => {
  expect(toApiPhone('(11) 98765-4321')).toBe('+5511987654321');
  expect(toIsoDate(VALID)).toBe('1970-07-03');
  expect(toIsoDate({ day: '31', month: '2', year: '2000' })).toBeNull();
});

it('accepts a complete form and trims the name', () => {
  expect(invalid({})).toEqual([]);
  expect(aboutSchema.parse({ ...VALID, name: '  Maria Silva ' }).name).toBe('Maria Silva');
});

it.each([
  [{ name: ' M ' }, 'name'],
  [{ phone: '(11) 3333-4444' }, 'phone'],
  [{ phone: '(11) 98765-432' }, 'phone'],
  [{ phone: '(10) 98765-4321' }, 'phone'],
  [{ phone: '' }, 'phone'],
  [{ day: '' }, 'day'],
  [{ day: '32' }, 'day'],
  [{ month: '13' }, 'month'],
  [{ year: '70' }, 'year'],
  [{ year: '1899' }, 'year'],
  [{ day: '31', month: '2' }, 'day'],
])('refuses %j at %s', (changes, field) => {
  expect(invalid(changes)).toContain(field);
});

it('refuses a day that has not come yet', () => {
  jest.useFakeTimers({ now: new Date('2026-06-15T12:00:00Z') });
  expect(invalid({ day: '16', month: '6', year: '2026' })).toEqual(['day']);
  expect(invalid({ day: '15', month: '6', year: '2026' })).toEqual([]);
  jest.useRealTimers();
});

it.each([
  ['2008-12-21', '2026-12-21T12:00:00Z', 18],
  ['2008-12-22', '2026-12-21T12:00:00Z', 17],
  // Still the 21st in São Paulo.
  ['2008-12-22', '2026-12-22T02:00:00Z', 17],
  ['2008-12-22', '2026-12-22T03:00:00Z', 18],
  ['2008-02-29', '2026-02-28T12:00:00Z', 17],
  ['2008-02-29', '2026-03-01T12:00:00Z', 18],
])('somebody born on %s is, at %s, %i', (birth, now, age) => {
  expect(ageOf(birth, new Date(now))).toBe(age);
});

it('finds the fields that the API refused', () => {
  const errors = [
    { location: ['body', 'phone'], code: 'string_pattern_mismatch' },
    { location: ['body', 'birth_date'], code: 'date_type' },
    { location: ['body', 'phone'], code: 'again' },
    { location: ['body', 'consents', 0, 'version'], code: 'x' },
    { location: ['body'] },
    'nonsense',
  ];
  expect(refusedFields(errors)).toEqual(['phone', 'day']);
});
