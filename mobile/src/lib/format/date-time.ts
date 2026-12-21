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

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const withDot = (text: string) => (text.endsWith('.') ? text : `${text}.`);

function hourAndMinute(date: Date): { hour: number; minute: string } {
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

/** "dom., 10 de jan." */
export const formatDate = (date: Date): string =>
  `${formatWeekday(date)}, ${formatDay(date)} de ${withDot(monthShort.format(date))}`;

/** For a screen reader: "domingo, 10 de janeiro". */
export const speakDate = (date: Date): string =>
  `${weekdayLong.format(date)}, ${dayAndMonthLong.format(date)}`;

/** Monday is 0. */
export const weekdayIndex = (date: Date): number => WEEK.indexOf(isoWeekday.format(date));
