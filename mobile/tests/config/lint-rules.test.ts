/** @jest-environment node */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');

interface LintCase {
  file: string;
  code: string;
}

/** Lints snippets as if they were the given files, in one plain Node process. */
function lint(cases: LintCase[]): (string | null)[][] {
  const script = `
    const { ESLint } = require('eslint');
    const eslint = new ESLint({ cwd: process.cwd() });
    Promise.all(JSON.parse(process.argv[1]).map(async ({ file, code }) => {
      const [result] = await eslint.lintText(code, { filePath: file });
      return result.messages.map((message) => message.ruleId);
    })).then((rules) => process.stdout.write(JSON.stringify(rules)));`;
  const output = execFileSync(process.execPath, ['-e', script, JSON.stringify(cases)], {
    cwd: root,
    encoding: 'utf8',
  });
  return JSON.parse(output) as (string | null)[][];
}

const IMPORTS = 'no-restricted-imports';
const LITERAL = 'i18next/no-literal-string';
const jsx = (body: string) =>
  `import { Text } from 'react-native';\nexport const Screen = () => ${body};\n`;
const imports = (source: string) => `import * as x from '${source}';\nexport const y = x;\n`;

const constant = "import { Text } from 'react-native';\nexport const BANNER = <Text>OLÁ</Text>;\n";

const VIOLATIONS: [file: string, code: string, rule: string][] = [
  ['app/x.tsx', jsx('<Text>Olá</Text>'), LITERAL],
  ['src/features/events/x.tsx', jsx('<Text>Olá</Text>'), LITERAL],
  ['src/features/events/x.tsx', jsx("<Text>{'Olá'}</Text>"), LITERAL],
  ['src/features/events/x.tsx', jsx('<Text accessibilityLabel="Abrir" />'), LITERAL],
  ['src/features/events/x.tsx', constant, 'no-restricted-syntax'],
  ['src/features/events/x.ts', imports('@/features/rides/my-rides-screen'), IMPORTS],
  ['src/features/events/x.ts', imports('../rides/my-rides-screen'), IMPORTS],
  ['src/features/events/x.ts', imports('../rides'), IMPORTS],
  ['app/x.ts', imports('@/features/events/events-screen'), IMPORTS],
  ['app/x.ts', imports('../src/features/events'), IMPORTS],
  ['src/lib/query/x.ts', imports('@/features/events'), IMPORTS],
  ['src/ui/x.ts', imports('../features/events'), IMPORTS],
  ['src/features/events/x.ts', imports('@react-native-firebase/analytics'), IMPORTS],
  ['src/lib/query/x.ts', imports('@react-native-firebase/app'), IMPORTS],
  ['src/features/events/x.ts', imports('expo-secure-store'), IMPORTS],
  ['src/lib/session/x.ts', imports('expo-secure-store'), IMPORTS],
  ['src/features/events/x.ts', imports('@/lib/session/tokens'), IMPORTS],
  ['src/api/problem.ts', imports('../lib/session/tokens'), IMPORTS],
  ['src/features/events/x.ts', imports('@sentry/react-native'), IMPORTS],
  [
    'src/features/events/x.ts',
    "export const x = () => import('expo-secure-store');",
    'no-restricted-syntax',
  ],
  [
    'src/features/events/x.ts',
    "export const x = require('expo-secure-store');",
    'no-restricted-syntax',
  ],
  ['src/lib/query/x.ts', "console.log('x');", 'no-console'],
  ['src/lib/query/x.ts', "// eslint-disable-next-line no-console\nconsole.log('x');", 'no-console'],
  [
    'src/lib/query/x.ts',
    '// @ts-expect-error because\nexport const x: number = 1;',
    '@typescript-eslint/ban-ts-comment',
  ],
];

const SYNTAX = 'no-restricted-syntax';
const FEATURE = 'src/features/events/x.tsx';
const RESTRICTED = [
  'expo-secure-store',
  '@/lib/session/tokens',
  '@/lib/session/refresh',
  '@/api/transport',
  'expo/fetch',
  '@sentry/react-native',
  '@react-native-firebase/analytics',
  '@react-native-async-storage/async-storage',
  '@react-native-google-signin/google-signin',
  'expo-apple-authentication',
  'expo-file-system',
  'expo-file-system/legacy',
  'expo-sharing',
  'expo-location',
  'react-native-maps',
  'expo-notifications',
];

VIOLATIONS.push(
  // Every restricted module, from every kind of place that must not have it.
  ...['app/x.ts', 'src/x.ts', 'src/components/x.ts', 'src/features/x.ts', FEATURE].flatMap((file) =>
    RESTRICTED.map((source): [string, string, string] => [file, imports(source), IMPORTS]),
  ),
  [FEATURE, imports('../../../app/index'), IMPORTS],
  ['src/lib/session/index.ts', "export { getTokens } from './tokens';", SYNTAX],
  ['src/api/client.ts', "export * from '@/lib/session/tokens';", SYNTAX],
  ['src/lib/sentry/x.ts', "export * from '@sentry/react-native';", SYNTAX],
  // Text that reaches the screen some other way than a literal in JSX.
  [FEATURE, jsx('<Text>{`olá`}</Text>'), SYNTAX],
  [FEATURE, jsx('<Text accessibilityLabel={`Abrir`} />'), SYNTAX],
  [FEATURE, "export const title = 'Olá mundo';", SYNTAX],
  [FEATURE, "export const label = (text = 'Abrir') => text;", SYNTAX],
  [FEATURE, "export const options = { title: 'Eventos' };", SYNTAX],
  [FEATURE, "export const x = (t: any) => t('a:b', { defaultValue: 'oi' });", SYNTAX],
  ['src/ui/x.tsx', jsx('<Text>Olá</Text>'), SYNTAX],
  [FEATURE, "export const x = () => fetch('/x');", 'no-restricted-globals'],
  ['src/lib/query/x.ts', 'export const x: any = 1;', '@typescript-eslint/no-explicit-any'],
  ['src/lib/query/x.js', 'export const x = 1;', SYNTAX],
  ['tests/x.test.ts', "it.only('x', () => undefined);", SYNTAX],
  ['tests/x.test.ts', "it.skip.each([1])('x', () => undefined);", SYNTAX],
  ['tests/x.test.ts', "xit('x', () => undefined);", SYNTAX],
  ['tests/x.test.ts', "it.todo('x');", SYNTAX],
  ['tests/x.test.ts', "it.concurrent.only('x', async () => undefined);", SYNTAX],
  ['tests/x.test.ts', "describe['skip']('x', () => undefined);", SYNTAX],
  ['tests/x.test.ts', 'const { only } = it;\nonly();', SYNTAX],
  [FEATURE, "export const x = () => globalThis.fetch('/x');", SYNTAX],
  [FEATURE, "export const x = () => globalThis['fetch']('/x');", SYNTAX],
  ['src/api/x.ts', imports('./transport'), IMPORTS],
  [FEATURE, "export const x = module.require('expo-secure-store');", SYNTAX],
  ['src/lib/session/x.ts', "import { getTokens } from './tokens';\nexport { getTokens };", SYNTAX],
);

VIOLATIONS.push(
  // Only events of the catalogue, by name (CS-003 plan section 10.1).
  [
    FEATURE,
    "import { track } from '@/lib/analytics';\nexport const x = (n: any) => track(n, {});",
    SYNTAX,
  ],
  [FEATURE, "import { track as t } from '@/lib/analytics';\nexport const x = t;", SYNTAX],
  // The props of our components that a member reads or hears.
  ...['label', 'title', 'help', 'reason', 'error', 'accessibilityLabel', 'accessibilityHint'].map(
    (prop): [string, string, string] => [FEATURE, jsx(`<Text ${prop}="abrir" />`), LITERAL],
  ),
  // The allowed props are exact names, and generic ones are not among them.
  ...['value', 'kindLabel', 'subfigure', 'seeds', 'onLabel', 'whatText'].map(
    (prop): [string, string, string] => [FEATURE, jsx(`<Text ${prop}="abrir" />`), LITERAL],
  ),
  // Prose is refused in an allowed prop too.
  [FEATURE, jsx('<Text variant="Abrir a porta" />'), SYNTAX],
);

const ALLOWED: [file: string, code: string][] = [
  ['src/features/events/x.tsx', jsx('<Text testID="a" accessibilityRole="header" />')],
  ['src/ui/x.tsx', jsx('<Text variant="strong" kind="error" seed="tabs" on="you" />')],
  ['src/features/events/x.ts', imports('@/features/rides')],
  ['src/features/events/x.ts', imports('./events-screen')],
  [
    FEATURE,
    "import { track } from '@/lib/analytics';\nexport const x = () => track('map_toggled', {});",
  ],
  ['src/lib/analytics/x.ts', imports('@react-native-firebase/analytics')],
  ['src/lib/session/x.ts', imports('./tokens')],
  ['src/lib/location/x.ts', imports('expo-location')],
  ['src/ui/components/map.tsx', imports('react-native-maps')],
  ['src/api/client.ts', imports('@/lib/session/tokens')],
  ['src/lib/export/x.ts', imports('expo-sharing')],
];

const toCase = ([file, code]: readonly [string, string, ...string[]]) => ({ file, code });
let found: (string | null)[][] = [];
beforeAll(() => {
  found = lint([...VIOLATIONS, ...ALLOWED].map(toCase));
}, 60_000);

it.each(VIOLATIONS.map((violation, index) => [...violation, index] as const))(
  'fails %s: %s',
  (_file, _code, rule, index) => expect(found[index]).toContain(rule),
);

it.each(ALLOWED.map((allowed, index) => [...allowed, index] as const))(
  'accepts %s: %s',
  (_file, _code, index) => expect(found[VIOLATIONS.length + index]).toEqual([]),
);
