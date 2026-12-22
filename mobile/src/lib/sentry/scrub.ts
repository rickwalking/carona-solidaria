import type { Breadcrumb, ErrorEvent, Event, TransactionEvent } from '@sentry/react-native';

const REDACTED = '[redacted]';
const MAX_DEPTH = 12;
const MAX_TEXT = 8_000;

/** Values under these names are dropped whatever they look like. */
const SENSITIVE_KEY =
  /^((?:.*_)?(?:lat|lng|lon)|.*latitude|.*longitude|coords?|coordinates?|.*_?point|phone.*|.*phone|tel|whatsapp|e?mail|.*_email|name|first_?name|last_?name|full_?name|display_?name|birth.*|address|.*token.*|jwt|authorization|authorization_?code|cookies?|set-cookie|password|.*secret|nonce|query(_?string)?|http\.query|search|body|details|http\.fragment)$/i;

const CAMEL_COORDINATE_KEY = /[a-z](Lat|Lng|Lon)$/;

const isSensitiveKey = (key: string) => SENSITIVE_KEY.test(key) || CAMEL_COORDINATE_KEY.test(key);

/** `name: value` or `name=value` inside text, for example serialised JSON or a form body. */
const VALUE = String.raw`\\?["']?\s*[:=]\s*(?:\\?"[^"]*"|'[^']*'|(?:\[redacted\]|[^\s,;&}\]])+)`;

/** Parts of an event that are identifiers of the build or of the event, never of a person. */
const STRUCTURAL_KEYS = new Set([
  'event_id',
  'timestamp',
  'start_timestamp',
  'release',
  'dist',
  'environment',
  'platform',
  'level',
  'sdk',
  'debug_meta',
]);

const TEXT_RULES: readonly (readonly [RegExp, string])[] = [
  // Tokens: JWTs, then anything after "Bearer".
  [/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g, REDACTED],
  [/\bBearer\s+[^\s"',]+/gi, `Bearer ${REDACTED}`],
  // Push tokens address one phone.
  [/\bExpo(?:nent)?PushToken(?:\[|%5B)[^\]%\s]*(?:\]|%5D)?/gi, REDACTED],
  // Emails (also percent-encoded), before URLs so mailto: is covered.
  [/[\w.!#$&'*+=^`{|}~-]+(?:@|%40)[\w-]+(?:\.[\w-]+)+/gi, REDACTED],
  // Query strings and fragments, on absolute URLs and on bare paths.
  [/([a-z][a-z\d+.-]*:\/\/[^\s?#"'<>]*)[?#][^\s"'<>]*/gi, '$1'],
  [/((?:^|[\s"'(=])[\w.-]*\/[^\s?#"'<>]*)[?#][^\s"'<>]*/g, '$1'],
  // Coordinates: a pair, or one number precise enough to be a position (3+ decimals ≈ 100 m).
  [/[-+]?\d{1,3}\.\d+\s*[,;\s]\s*[-+]?\d{1,3}\.\d+/g, REDACTED],
  [/(?<![\w.])[-+]?\d{1,3}\.\d{3,}(?![\w.])/g, REDACTED],
  // Phones: international with "+"; Brazilian with area code, with or without 55; mobile alone.
  [/\+\d[\d\s().-]{6,}\d/g, REDACTED],
  [/(?<![\w])(?:55[\s.-]?)?\(?\d{2}\)?[\s.-]?(?:9[\s.-]?)?\d{4}[\s.-]?\d{4}(?![\w])/g, REDACTED],
  [/(?<![\w])9[\s.-]?\d{4}[\s.-]\d{4}(?![\w])/g, REDACTED],
  // A phone spoken digit by digit, as a screen reader gets it.
  [/(?<!\w)\d(?:\s\d){7,}(?!\w)/g, REDACTED],
  // Named values last: the rules above need the text around a value to be intact.
  [
    new RegExp(
      String.raw`\b((?:\w*_)?(?:lat|lng|lon)|\w*(?:latitude|longitude|token|password|secret|phone|email|authorization_?code|nonce))${VALUE}`,
      'gi',
    ),
    `$1=${REDACTED}`,
  ],
  [new RegExp(String.raw`\b(\w*[a-z](?:Lat|Lng|Lon))${VALUE}`, 'g'), `$1=${REDACTED}`],
];

export function scrubText(text: string): string {
  // Bounds the work. The cut drops the last word and any digits before it: they could be
  // half of a phone.
  const bounded =
    text.length > MAX_TEXT
      ? `${text
          .slice(0, MAX_TEXT)
          .replace(/\S*$/, '')
          .replace(/[\d\s().+-]*$/, ' ')}[cut]`
      : text;
  return TEXT_RULES.reduce((result, [pattern, by]) => result.replace(pattern, by), bounded);
}

function scrubValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  keepNumbers: boolean,
): unknown {
  if (typeof value === 'string') return scrubText(value);
  // A position or a phone can also travel as a bare number.
  if (typeof value === 'number' && !keepNumbers) {
    return scrubText(String(value)) === String(value) ? value : REDACTED;
  }
  if (typeof value !== 'object' || value === null) return value;
  // Too deep or circular: dropped, never passed through unchecked.
  if (depth >= MAX_DEPTH || seen.has(value)) return REDACTED;
  seen.add(value);
  const scrubbed = Array.isArray(value)
    ? value.map((item) => scrubValue(item, depth + 1, seen, keepNumbers))
    : Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          scrubText(key),
          isSensitiveKey(key) && item != null
            ? REDACTED
            : scrubValue(item, depth + 1, seen, keepNumbers),
        ]),
      );
  seen.delete(value);
  return scrubbed;
}

export function scrubData<T>(value: T, options: { keepNumbers?: boolean } = {}): T {
  return scrubValue(value, 0, new WeakSet(), options.keepNumbers ?? false) as T;
}

/** Route names only: `/event/123?x=1` becomes `/event/[id]`. */
export function routeName(route: string): string {
  return (route.split(/[?#]/)[0] ?? '')
    .split('/')
    .map((segment) => (/\d/.test(segment) ? '[id]' : segment))
    .join('/');
}

const UUID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi;
/** The address of a request, without the ids of members and bookings. */
const scrubUrl = (url: string) => scrubText(url).replace(UUID, '[id]');

/** That there was a report, a block or a no-show is nobody's business, whatever the ids say. */
const SAFETY_PATH = /\/(?:reports|block|blocks|no-show)\/?(?:[?#]|$)/i;

const HTTP_CATEGORIES = new Set(['fetch', 'xhr', 'http']);

/** `beforeBreadcrumb`: null drops the breadcrumb. */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  const { category, data } = breadcrumb;
  // Console output is free text from any library.
  if (category === 'console') return null;
  // The SDK writes down the words that were touched: a name, a phone, anything on screen.
  if (category === 'touch' || category === 'ui.multiClick') return null;
  const base: Breadcrumb = { ...breadcrumb };
  if (breadcrumb.message !== undefined) base.message = scrubText(breadcrumb.message);
  if (data === undefined) return base;

  if (category === 'navigation') {
    base.data = Object.fromEntries(
      ['from', 'to'].flatMap((key) => {
        const route: unknown = data[key];
        return typeof route === 'string' ? [[key, routeName(route)]] : [];
      }),
    );
  } else if (category !== undefined && HTTP_CATEGORIES.has(category)) {
    const { method, status_code: status, url } = data as Record<string, unknown>;
    if (typeof url === 'string' && SAFETY_PATH.test(url)) return null;
    base.data = {
      method,
      status_code: status,
      ...(typeof url === 'string' && { url: scrubUrl(url) }),
    };
  } else {
    base.data = scrubData(data);
  }
  return base;
}

const SDK_CONTEXTS = new Set(['device', 'app', 'os']);

function scrubEvent<T extends Event>(event: T): T {
  const { user: _user, server_name: _host, request, breadcrumbs, contexts, ...rest } = event;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (key === 'exception') result[key] = scrubException(event.exception);
    else result[key] = STRUCTURAL_KEYS.has(key) ? value : scrubData(value);
  }
  if (request?.url !== undefined) result.request = { url: scrubUrl(request.url) };
  if (breadcrumbs) {
    // Breadcrumbs of the native SDKs never went through `beforeBreadcrumb`.
    result.breadcrumbs = breadcrumbs.map(scrubBreadcrumb).filter((crumb) => crumb !== null);
  }
  if (contexts) {
    const { trace, ...others } = contexts;
    // `device.name` ("Fulano's iPhone") goes with the sensitive keys; OS and app names stay.
    const scrubbed = Object.fromEntries(
      Object.entries(others).map(([key, value]) => [
        key,
        // Memory, battery and screen numbers come from the SDK and look like phones.
        scrubData(value, { keepNumbers: SDK_CONTEXTS.has(key) }),
      ]),
    ) as Record<string, Record<string, unknown> | undefined>;
    for (const key of ['os', 'app', 'runtime', 'browser', 'culture']) {
      const name = (others as Record<string, Record<string, unknown> | undefined>)[key]?.name;
      if (typeof name === 'string' && scrubbed[key]) scrubbed[key].name = scrubText(name);
    }
    result.contexts = { ...scrubbed, ...(trace && { trace }) };
  }
  return result as T;
}

/** Keeps the stack frames readable and scrubs what the error says. */
function scrubException(exception: Event['exception']): Event['exception'] {
  if (!exception?.values) return undefined;
  return {
    values: exception.values.map((item) => ({
      ...item,
      ...(item.type !== undefined && { type: scrubText(item.type) }),
      ...(item.value !== undefined && { value: scrubText(item.value) }),
      ...(item.mechanism && { mechanism: scrubData(item.mechanism) }),
      ...(item.stacktrace?.frames && {
        stacktrace: {
          ...item.stacktrace,
          frames: item.stacktrace.frames.map(({ vars: _vars, ...frame }) => ({
            ...frame,
            ...(frame.filename !== undefined && { filename: scrubText(frame.filename) }),
            ...(frame.abs_path !== undefined && { abs_path: scrubText(frame.abs_path) }),
          })),
        },
      }),
    })),
  };
}

/** `beforeSend`. If scrubbing itself fails, the event is dropped instead of sent raw. */
export function scrubErrorEvent(event: ErrorEvent): ErrorEvent | null {
  try {
    return scrubEvent(event);
  } catch {
    return null;
  }
}

/** `beforeSendTransaction`. */
export function scrubTransactionEvent(event: TransactionEvent): TransactionEvent | null {
  try {
    return scrubEvent(event);
  } catch {
    return null;
  }
}
