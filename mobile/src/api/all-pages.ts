interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

/** The largest page the API gives. */
const PAGE_SIZE = 100;
/** Ends the loop should the API never do so. Beyond 1000 items `next_cursor` stays set. */
const MAX_PAGES = 10;

/** Every page of a short list as one, so a screen has no "load more". */
export async function allPages<T>(
  load: (page: { cursor?: string; limit: number }) => Promise<Page<T>>,
): Promise<Page<T>> {
  let { items, next_cursor } = await load({ limit: PAGE_SIZE });
  for (let page = 1; next_cursor !== null && page < MAX_PAGES; page += 1) {
    const next = await load({ cursor: next_cursor, limit: PAGE_SIZE });
    items = [...items, ...next.items];
    next_cursor = next.next_cursor;
  }
  return { items, next_cursor };
}
