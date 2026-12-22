/** Everything is shown in the time of the church, whatever the phone says (EC-T1). */
const TIME_ZONE = 'America/Sao_Paulo';

const format = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('pt-BR', { timeZone: TIME_ZONE, ...options });

const weekdayShort = format({ weekday: 'short' });
const weekdayLong = format({ weekday: 'long' });
const dayAndMonthLong = format({ day: 'numeric', month: 'long' });
const monthShort = format({ month: 'short' });
const day = format({ day: 'numeric' });
const clock = format({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const isoWeekday = new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, weekday: 'short' });

const numericDate = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const withDot = (text: string) => (text.endsWith('.') ? text : `${text}.`);

/** On the clock of the church. */
export function hourAndMinute(date: Date): { hour: number; minute: string } {
  const [hour = '0', minute = '00'] = clock.format(date).split(':');
  return { hour: Number(hour), minute };
}

/** "8h15", "9h". */
export function formatTime(date: Date): string {
  const { hour, minute } = hourAndMinute(date);
  return minute === '00' ? `${hour}h` : `${hour}h${minute}`;
}

/** For a screen reader: "8 e 15", "9 horas". */
export function speakTime(date: Date): string {
  const { hour, minute } = hourAndMinute(date);
  if (minute !== '00') return `${hour} e ${Number(minute)}`;
  return hour === 1 ? `${hour} hora` : `${hour} horas`;
}

/** "10" */
export const formatDay = (date: Date): string => day.format(date);

/** "dom." */
export const formatWeekday = (date: Date): string => withDot(weekdayShort.format(date));

/** "10 de jan." */
export const formatDayAndMonth = (date: Date): string =>
  `${formatDay(date)} de ${withDot(monthShort.format(date))}`;

/** "10 de jan. de 2027", for dates that can be years ago. */
export const formatFullDate = (date: Date): string =>
  `${formatDayAndMonth(date)} de ${isoDate(date).slice(0, 4)}`;

/** For a screen reader: "domingo, 10 de janeiro". */
export const speakDate = (date: Date): string =>
  `${weekdayLong.format(date)}, ${dayAndMonthLong.format(date)}`;

/** Monday is 0. */
export const weekdayIndex = (date: Date): number => WEEK.indexOf(isoWeekday.format(date));

/** "Quarta, 6 de jan." */
export function formatDate(date: Date): string {
  const [weekday = ''] = weekdayLong.format(date).split('-');
  const name = weekday.charAt(0).toUpperCase() + weekday.slice(1);
  return `${name}, ${day.format(date)} de ${withDot(monthShort.format(date))}`;
}

/** "4 de jan., 19h46": when something happened. */
export const formatMoment = (date: Date): string =>
  `${day.format(date)} de ${withDot(monthShort.format(date))}, ${formatTime(date)}`;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** Days since 1970 on the calendar of the church. */
function dayNumber(date: Date): number {
  // By part: how a phone joins them is up to its own language data.
  const parts = numericDate.formatToParts(date);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
  return Date.UTC(part('year'), part('month') - 1, part('day')) / DAY_MS;
}

/** "2027-01-10", the calendar date where the church is. */
export const isoDate = (date: Date): string =>
  new Date(dayNumber(date) * DAY_MS).toISOString().slice(0, 10);

/** This time of day on the calendar day of `date`, where the church is. */
export function atTime(date: Date, hour: number, minute: number): Date {
  const wanted = dayNumber(date) * DAY_MS + (hour * 60 + minute) * MINUTE_MS;
  const there = new Date(wanted);
  const shown = hourAndMinute(there);
  const clockThere =
    dayNumber(there) * DAY_MS + (shown.hour * 60 + Number(shown.minute)) * MINUTE_MS;
  return new Date(wanted - (clockThere - wanted));
}

export const isSameDay = (one: Date, other: Date): boolean => dayNumber(one) === dayNumber(other);

/** In how many calendar weeks, from Monday to Sunday: 0 is this week, 1 is the next one. */
export function weeksAhead(date: Date, now: Date): number {
  const monday = (when: Date) => dayNumber(when) - weekdayIndex(when);
  return (monday(date) - monday(now)) / 7;
}
