import * as Sentry from '@sentry/react-native';

const SLUG = /^[a-z][a-z-]{0,60}$/;
const reported = new Set<string>();

/** The API used a problem type this version does not know. Only the type, once per start. */
export function reportUnknownProblem(slug: string): void {
  const type = SLUG.test(slug) ? slug : 'malformed';
  if (reported.has(type)) return;
  reported.add(type);
  Sentry.captureMessage('unknown-problem-type', {
    level: 'warning',
    tags: { problem_type: type },
  });
}

/** The church colour cannot be used and the default one shows instead (DESIGN.md section 10). */
export function recordAccentRejected(): void {
  Sentry.addBreadcrumb({
    category: 'config',
    level: 'warning',
    message: 'config-accent-rejected',
  });
}
