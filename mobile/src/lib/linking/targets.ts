import type { Href } from 'expo-router';
import { z } from 'zod';

const target = z.discriminatedUnion('ref_type', [
  z.object({ ref_type: z.enum(['event', 'offer', 'request', 'booking']), ref_id: z.uuid() }),
  // Their id is not used: the first goes where the session says, the second to a fixed address.
  z.object({ ref_type: z.enum(['member_status', 'admin']) }),
]);

/** What a push, a notice or a link may open (ux-spec section 2.4). Kinds and opaque ids only. */
export const linkTargetSchema = target;
export type LinkTarget = z.infer<typeof target>;

const WEB_LINK = /^https?:$/;

/**
 * The target of a push or notice (`{ref_type, ref_id}`), or of a link such as
 * `<scheme>://event/<id>`. Both come from outside: null unless the kind is known and the id is
 * valid, and everything else they carry is dropped.
 */
export function parseLink(link: unknown): LinkTarget | null {
  return target.safeParse(typeof link === 'string' ? refOf(link) : link).data ?? null;
}

function refOf(link: string): unknown {
  const [, protocol = '', rest = ''] = /^([a-z][a-z\d+.-]*:)\/\/([^?#]*)/i.exec(link) ?? [];
  const parts = rest.split('/').filter(Boolean);
  // A web address starts with its host.
  const [ref_type, ref_id, ...more] = WEB_LINK.test(protocol) ? parts.slice(1) : parts;
  return more.length > 0 ? null : { ref_type, ref_id };
}

const EVENTS = '/events' satisfies Href;
export const INBOX = '/inbox' satisfies Href;

/**
 * The screen of a target. My own offer gets its screen with CS-018; until then "Minhas caronas" says
 * that the ride is not available.
 */
export function hrefFor(to: LinkTarget | null): Href {
  switch (to?.ref_type) {
    case 'event':
      return { pathname: '/event/[id]', params: { id: to.ref_id } };
    case 'request':
      return { pathname: '/request/[id]', params: { id: to.ref_id } };
    case 'booking':
      return { pathname: '/booking/[id]', params: { id: to.ref_id } };
    case 'offer':
      return { pathname: '/my-rides', params: { gone: 'ride' } };
    case 'admin':
      return INBOX;
    default:
      return EVENTS;
  }
}
