import { z } from 'zod';

import { CompleteOnboardingBody } from '@/api/generated/zod/auth/auth.zod';
import { isoDate } from '@/lib/format';

export const MINIMUM_AGE = 18;
const OLDEST_YEAR = 1900;

const digits = (text: string) => text.replace(/\D/g, '');

/** "(11) 98765-4321", as far as it was typed. A pasted "+55" goes away. */
export function maskPhone(text: string): string {
  const all = digits(text);
  const local = (all.length > 11 && all.startsWith('55') ? all.slice(2) : all).slice(0, 11);
  if (local.length <= 2) return local;
  const [area, first, last] = [local.slice(0, 2), local.slice(2, 7), local.slice(7)];
  return `(${area}) ${first}${last && `-${last}`}`;
}

/** The form the API takes: "+5511987654321". */
export const toApiPhone = (masked: string): string => `+55${digits(masked)}`;

const isMobile = (masked: string) =>
  /^\d{2}9\d{8}$/.test(digits(masked)) &&
  CompleteOnboardingBody.shape.phone.safeParse(toApiPhone(masked)).success;

interface DateParts {
  day: string;
  month: string;
  year: string;
}

const inRange = (min: number, max: number) => (text: string) =>
  /^\d+$/.test(text) && Number(text) >= min && Number(text) <= max;

/** "2001-02-28", or null when there is no such day. */
export function toIsoDate({ day, month, year }: DateParts): string | null {
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return z.iso.date().safeParse(iso).success ? iso : null;
}

/** Whole years on the calendar of the church. The API decides; this only spares a request. */
export function ageOf(birthDate: string, now = new Date()): number {
  const today = isoDate(now);
  const hadBirthday = today.slice(5) >= birthDate.slice(5);
  return Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4)) - (hadBirthday ? 0 : 1);
}

/** What a member can change later too (S-64). */
export const contactFields = {
  name: z.string().trim().pipe(CompleteOnboardingBody.shape.name),
  phone: z.string().refine(isMobile),
};

export const aboutSchema = z
  .object({
    ...contactFields,
    day: z.string().refine(inRange(1, 31)),
    month: z.string().refine(inRange(1, 12)),
    year: z.string().refine((text) => inRange(OLDEST_YEAR, new Date().getFullYear())(text)),
  })
  .superRefine((form, context) => {
    const birthDate = toIsoDate(form);
    // 31 February, or later this year.
    if (birthDate === null || birthDate > isoDate(new Date())) {
      context.addIssue({ code: 'custom', path: ['day'] });
    }
  });

export type AboutForm = z.infer<typeof aboutSchema>;

/** Which field of the form an error of the API is about. */
const FIELD_OF: Record<string, keyof AboutForm> = {
  name: 'name',
  phone: 'phone',
  birth_date: 'day',
};

const invalidParam = z.object({ location: z.array(z.union([z.string(), z.number()])) });

/** The fields of step 1 that a 422 names. */
export function refusedFields(errors: readonly unknown[]): (keyof AboutForm)[] {
  const fields = errors.flatMap((error) => {
    const name = invalidParam.safeParse(error).data?.location[1];
    const field = typeof name === 'string' ? FIELD_OF[name] : undefined;
    return field === undefined ? [] : [field];
  });
  return [...new Set(fields)];
}
