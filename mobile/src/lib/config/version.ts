const VERSION = /^(\d+)\.(\d+)(?:\.(\d+))?/;

function parse(version: string): [number, number, number] | null {
  const match = VERSION.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

/**
 * True when `version` is older than `minimum`. A value that cannot be read never blocks
 * anybody: a typing mistake in the server settings must not lock everyone out.
 */
export function isOlderThan(version: string | null, minimum: string): boolean {
  const [mine, needed] = [parse(version ?? ''), parse(minimum)];
  if (!mine || !needed) return false;
  for (const i of [0, 1, 2] as const) {
    if (mine[i] !== needed[i]) return mine[i] < needed[i];
  }
  return false;
}
