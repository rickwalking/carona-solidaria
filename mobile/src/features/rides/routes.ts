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

export const toNewOffer = (event: string): Href => ({
  pathname: '/offer/new',
  params: { event },
});
export const toEditOffer = (id: string): Href => ({
  pathname: '/offer/[id]/edit',
  params: { id },
});
export const toRepeatOffer = (id: string): Href => ({
  pathname: '/offer/[id]/repeat',
  params: { id },
});
export const toInvite = (id: string, event: string): Href => ({
  pathname: '/request/[id]/invite',
  params: { id, event },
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
/** Where the way to S-70 or S-71 began: my offer. Otherwise the page of the booking. */
export type SafetyOrigin = 'offer';
export const toReport = (id: string, from?: SafetyOrigin): Href => ({
  pathname: '/booking/[id]/report',
  params: { id, ...(from && { from }) },
});
export const toBlock = (id: string, from?: SafetyOrigin): Href => ({
  pathname: '/booking/[id]/block',
  params: { id, ...(from && { from }) },
});
/** What the page of my offer says once: it was published, changed, or somebody was invited. */
export type OfferNews = 'sent' | 'saved' | 'invited';
export const toManage = (id: string, sent?: OfferNews): Href => ({
  pathname: '/offer/[id]/manage',
  params: { id, ...(sent && { sent }) },
});
export const HOME_AREA: Href = '/home-area';
export const EVENTS: Href = '/events';
