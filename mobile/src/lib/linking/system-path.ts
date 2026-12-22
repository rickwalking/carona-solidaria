import { openLink } from './pending';
import { parseLink } from './targets';

const HAS_SCHEME = /^[a-z][a-z\d+.-]*:/i;

/**
 * Every link that the phone hands to the app comes through here before the router sees it. The
 * router never opens an address from outside: a known target waits for the session gate, and
 * anything else only starts the app.
 */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  // A path of our own, not a link.
  if (!HAS_SCHEME.test(path)) return path;
  const target = parseLink(path);
  if (target !== null) openLink(target);
  return initial ? '/' : null;
}
