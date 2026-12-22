import type { Href } from 'expo-router';

/** The pages of rides. Ids only: a place, a name or a contact never goes into a route. */
export const toOffer = (id: string, event: string): Href => ({
  pathname: '/offer/[id]',
  params: { id, event },
});
export const toBook = (id: string, event: string): Href => ({
  pathname: '/offer/[id]/book',
  params: { id, event },
});
export const toNewRequest = (event: string): Href => ({
  pathname: '/request/new',
  params: { event },
});

/** `SENT` makes the page say once that something was sent. */
export const SENT = { sent: '1' };
export const toRequest = (id: string, message: Partial<typeof SENT> = {}): Href => ({
  pathname: '/request/[id]',
  params: { id, ...message },
});
export const toBooking = (id: string, message: Partial<typeof SENT> = {}): Href => ({
  pathname: '/booking/[id]',
  params: { id, ...message },
});
export const HOME_AREA: Href = '/home-area';
