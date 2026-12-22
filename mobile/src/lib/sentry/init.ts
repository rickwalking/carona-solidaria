import * as Sentry from '@sentry/react-native';

import { getEnv } from '@/lib/config/env';

import { scrubBreadcrumb, scrubErrorEvent, scrubTransactionEvent } from './scrub';

/** Errors only: no tracing, replay, screenshots or logs. Without a DSN nothing starts. */
export function initSentry(): void {
  const { sentryDsn, variant } = getEnv();
  if (sentryDsn === undefined) return;
  Sentry.init({
    dsn: sentryDsn,
    environment: variant,
    sendDefaultPii: false,
    attachScreenshot: false,
    attachViewHierarchy: false,
    enableCaptureFailedRequests: false,
    // The `before*` hooks run in JS only. This iOS option records request URLs natively,
    // query string included, and a native crash would send them unscrubbed.
    enableNetworkBreadcrumbs: false,
    beforeSend: (event) => scrubErrorEvent(event),
    beforeSendTransaction: (event) => scrubTransactionEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb),
  });
}

/** `route` is the pattern (`/(app)/event/[id]`), never the resolved path. */
export function recordNavigation(route: string): void {
  Sentry.addBreadcrumb({ category: 'navigation', type: 'navigation', data: { to: route } });
}

export const withErrorReporting = Sentry.wrap;
