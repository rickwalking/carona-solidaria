import { useEffect, useState } from 'react';

const MINUTE = 60_000;

/** The time, to the minute: a screen that stays open notices that an event is over. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), MINUTE);
    return () => clearInterval(timer);
  }, []);
  return now;
}
