const fs = require('node:fs');
const path = require('node:path');

const tanstackQuery = require('@tanstack/eslint-plugin-query');
const expoConfig = require('eslint-config-expo/flat');
const { defineConfig } = require('eslint/config');
const i18next = require('eslint-plugin-i18next');

const CODE = '{ts,tsx,js,jsx}';
const FEATURES = fs
  .readdirSync(path.join(__dirname, 'src/features'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

/**
 * Import boundaries (CS-003 plan section 3). ESLint keeps only the last
 * `no-restricted-imports` that matches a file, so every zone below gets its complete list.
 */
const BOUNDARIES = {
  secureStore: {
    regex: '^expo-secure-store',
    message: 'Only src/lib/session/tokens.ts touches secure storage.',
  },
  tokens: {
    regex: '(^|/)session/(tokens|refresh)$',
    message: 'Only src/lib/session and src/api/client.ts read tokens.',
  },
  analytics: {
    regex: '^(@react-native-firebase|firebase)(/|$)',
    message: 'Only src/lib/analytics imports the analytics SDK; call its track() instead.',
  },
  signInSdks: {
    regex: '^(@react-native-google-signin/|expo-apple-authentication$)',
    message: 'Only src/lib/sign-in talks to Google and Apple; their buttons are in @/ui.',
  },
  pushSdk: {
    regex: '^expo-notifications(/|$)',
    message: 'Only src/lib/notifications imports the push SDK: it guards the push token.',
  },
  transport: {
    regex: '(^|/)api/transport$|^\\./transport$|^expo/fetch$',
    message: 'Call the API through src/api/client.ts.',
  },
  position: {
    regex: '^expo-location$',
    message: 'Only src/lib/location asks where the phone is, once and in the foreground.',
  },
  maps: {
    regex: '^react-native-maps(/|$)',
    message: 'Only src/ui draws maps, so that people are always regions and never points.',
  },
  sentry: {
    regex: '^@sentry/',
    message: 'Only src/lib/sentry imports Sentry, so nothing skips the scrubbers.',
  },
  storage: {
    regex: '^@react-native-async-storage/',
    message: 'Device storage goes through src/lib.',
  },
  exportFile: {
    regex: '^expo-(file-system|sharing)(/|$)',
    message: 'Only src/lib/export writes or shares a file: it also deletes it.',
  },
  featureInternals: {
    regex: '(^@/|/)features/[^/]+/.+',
    message: "Import a feature through its index, not its internals ('@/features/<name>').",
  },
  anyFeature: {
    regex: '(^@/|/)features(/|$)',
    message: 'src/api, src/lib, src/ui and src/i18n do not depend on features.',
  },
  routes: { regex: '(^|/)app/', message: 'Routes are entry points; nothing imports them.' },
};

const UI_CODE = ['app/**/*.{ts,tsx}', 'src/features/**/*.{ts,tsx}', 'src/ui/**/*.{ts,tsx}'];

const ban = (message, ...selectors) => selectors.map((selector) => ({ selector, message }));

const GUARDED =
  '/session\\u002F(tokens|refresh)$|^(@sentry|@react-native-firebase|expo-secure-store)/';

/** Holes in `no-restricted-imports`: it does not see `require()`, `import()` or aliases. */
const SOURCE_SYNTAX = [
  ...ban(
    'Use a static import (import boundaries).',
    'ImportExpression',
    "CallExpression[callee.name='require']",
    "CallExpression[callee.property.name='require']",
  ),
  ...ban(
    'Do not re-export a restricted module: it would open the boundary to everyone.',
    `ExportNamedDeclaration[source.value=${GUARDED}]`,
    `ExportAllDeclaration[source.value=${GUARDED}]`,
  ),
];

const GLOBAL_FETCH = ban(
  'Call the API through src/api/client.ts.',
  'MemberExpression[object.name=/^(globalThis|global|window)$/][property.name=/^(fetch|XMLHttpRequest|WebSocket)$/]',
  'MemberExpression[object.name=/^(globalThis|global|window)$/][property.value=/^(fetch|XMLHttpRequest|WebSocket)$/]',
);
SOURCE_SYNTAX.push(...GLOBAL_FETCH);
SOURCE_SYNTAX.push(
  ...ban(
    'Write the event name at the call: only names of the catalogue may be sent.',
    "CallExpression[callee.name='track']:not([arguments.0.type='Literal'])",
    "ImportSpecifier[imported.name='track']:not([local.name='track'])",
  ),
);

const TOKEN_EXPORTS = ban(
  'Tokens stay inside src/lib/session and src/api/client.ts.',
  'ExportNamedDeclaration[source.value=/^\\.\\u002F(tokens|refresh)$/]',
  'ExportAllDeclaration[source.value=/^\\.\\u002F(tokens|refresh)$/]',
  'ExportSpecifier[local.name=/^(getTokens|saveTokens|rotateTokens|refreshAccessToken)$/]',
);

/**
 * `i18next/no-literal-string` sees only literals written inside JSX, and skips upper-case
 * words and UPPER_CASE constants. These also catch text that reaches the screen through a
 * variable, a default or an option, by what it looks like: an accent, a capitalised word, or
 * several words. A single lower-case word outside JSX is the known limit.
 */
const PROSE = '/[À-ÿ]|^\\s*[A-Z][a-z]+\\b|[A-Za-z]\\s+[A-Za-z]/';
const JSX_CHILD = ':matches(JSXElement, JSXFragment) > JSXExpressionContainer';
const LITERAL_TEXT = ban(
  'Use an i18n key for text (CLAUDE.md rule 1).',
  'JSXText[value=/[A-Za-zÀ-ÿ]/]',
  `${JSX_CHILD} > Literal[value=/[A-Za-zÀ-ÿ]/]`,
  `${JSX_CHILD} > TemplateLiteral > TemplateElement[value.raw=/[A-Za-zÀ-ÿ]/]`,
  `Literal[value=${PROSE}]`,
  `TemplateElement[value.raw=${PROSE}]`,
  "Property[key.name='defaultValue'] > Literal",
);

/**
 * Props of the design system and of React Native that take one of a fixed set of words, a seed
 * or a drawing value, never text (CS-014, approved by the owner on 2026-12-21). Exact names
 * only: a prop that can carry text stays checked.
 */
const DESIGN_SYSTEM_PROPS = [
  'variant',
  'side',
  'kind',
  'shape',
  'direction',
  'carve',
  'on',
  'situation',
  'figure',
  'icon',
  'involvement',
  'departure',
  'what',
  'seed',
  'importantForAccessibility',
  'pointerEvents',
  'keyboardShouldPersistTaps',
  'barStyle',
  'fill',
  'fillRule',
  'strokeLinejoin',
].map((name) => `^${name}$`);

const NOT_RUN = '/^(only|skip|todo|failing)$/';
const TEST_SYNTAX = ban(
  'No skipped, focused or empty tests (CLAUDE.md rule 7).',
  `MemberExpression[property.name=${NOT_RUN}]`,
  `MemberExpression[property.value=${NOT_RUN}]`,
  `ObjectPattern > Property[key.name=${NOT_RUN}]`,
  'Identifier[name=/^(fit|fdescribe|xit|xtest|xdescribe)$/]',
);

const ALL_CODE = [
  'secureStore',
  'tokens',
  'transport',
  'analytics',
  'sentry',
  'storage',
  'signInSdks',
  'exportFile',
  'position',
  'maps',
  'pushSdk',
  'routes',
];

function restrict(files, names, extraPatterns = []) {
  const patterns = [...names.map((name) => BOUNDARIES[name]), ...extraPatterns];
  return { files, rules: { 'no-restricted-imports': ['error', { patterns }] } };
}

const without = (...names) => ALL_CODE.filter((name) => !names.includes(name));

module.exports = defineConfig([
  {
    ignores: ['src/api/generated/**', 'android/**', 'ios/**', 'dist/**', 'coverage/**', '.expo/**'],
  },
  expoConfig,
  tanstackQuery.configs['flat/recommended'],
  {
    // An exception to a rule is a reviewed change in this file with its linked reason
    // (CLAUDE.md rule 7), not a comment in the code.
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error' },
    rules: { 'no-console': 'error' },
  },
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { varsIgnorePattern: '^_', argsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-expect-error': { descriptionFormat: '^.*(CS-\\d{3}|ADR \\d{4}|#\\d+)' },
        },
      ],
    },
  },
  {
    files: ['app/**/*.{js,jsx}', 'src/**/*.{js,jsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...ban('Write TypeScript: JS skips tsc and coverage.', 'Program'),
      ],
    },
  },
  { files: ['tests/**/*.{ts,tsx}'], rules: { 'no-restricted-syntax': ['error', ...TEST_SYNTAX] } },
  {
    files: [`app/**/*.${CODE}`, `src/**/*.${CODE}`],
    ignores: ['src/api/transport.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...['fetch', 'XMLHttpRequest', 'WebSocket'].map((name) => ({
          name,
          message: 'Call the API through src/api/client.ts.',
        })),
      ],
    },
  },
  { files: ['src/**/*.{ts,tsx}'], rules: { 'no-restricted-syntax': ['error', ...SOURCE_SYNTAX] } },
  {
    files: ['src/lib/session/**/*.{ts,tsx}', 'src/api/client.ts'],
    rules: { 'no-restricted-syntax': ['error', ...SOURCE_SYNTAX, ...TOKEN_EXPORTS] },
  },
  {
    files: UI_CODE,
    rules: { 'no-restricted-syntax': ['error', ...SOURCE_SYNTAX, ...LITERAL_TEXT] },
  },
  {
    files: UI_CODE,
    plugins: { i18next },
    rules: {
      'i18next/no-literal-string': [
        'error',
        {
          mode: 'jsx-only',
          'jsx-attributes': {
            include: [],
            // Attributes that never reach the user as text.
            exclude: [
              '^(testID|key|id|name|style|href|type|source|size|color|edges|mode)$',
              'accessibilityRole|role',
              ...DESIGN_SYSTEM_PROPS,
            ],
          },
        },
      ],
    },
  },
  restrict(
    [`app/**/*.${CODE}`],
    [...ALL_CODE.filter((n) => n !== 'routes'), 'featureInternals'],
    [{ regex: '^\\.', message: 'Routes import from @/features and @/lib only.' }],
  ),
  // Default for any folder without a zone of its own.
  restrict([`src/**/*.${CODE}`], [...ALL_CODE, 'featureInternals']),
  restrict([`src/{api,lib,ui,i18n}/**/*.${CODE}`], [...ALL_CODE, 'anyFeature']),
  restrict(['src/lib/**/*.ts', 'src/lib/**/*.tsx'], [...without('storage'), 'anyFeature']),
  restrict(
    [`src/lib/session/**/*.${CODE}`],
    [...without('storage', 'tokens', 'transport'), 'anyFeature'],
  ),
  restrict([`src/lib/sign-in/**/*.${CODE}`], [...without('storage', 'signInSdks'), 'anyFeature']),
  restrict(
    [`src/lib/notifications/**/*.${CODE}`],
    [...without('storage', 'pushSdk'), 'anyFeature'],
  ),
  restrict(
    ['src/ui/components/google-button.tsx', 'src/ui/components/apple-button.tsx'],
    [...without('signInSdks'), 'anyFeature'],
  ),
  restrict(['src/lib/session/tokens.ts'], [...without('secureStore', 'tokens'), 'anyFeature']),
  restrict([`src/lib/analytics/**/*.${CODE}`], [...without('storage', 'analytics'), 'anyFeature']),
  restrict([`src/lib/export/**/*.${CODE}`], [...without('exportFile'), 'anyFeature']),
  restrict([`src/lib/sentry/**/*.${CODE}`], [...without('storage', 'sentry'), 'anyFeature']),
  restrict([`src/lib/location/**/*.${CODE}`], [...without('position'), 'anyFeature']),
  restrict(['src/ui/components/map.tsx'], [...without('maps'), 'anyFeature']),
  restrict(['src/api/client.ts'], [...without('tokens', 'transport'), 'anyFeature']),
  ...FEATURES.map((name) => {
    const others = FEATURES.filter((other) => other !== name).join('|');
    return restrict(
      [`src/features/${name}/**/*.${CODE}`],
      [...ALL_CODE, 'featureInternals'],
      [
        {
          regex: `^\\.\\.?/(.*/)?(${others})(/|$)`,
          message: "Import another feature through '@/features/<name>'.",
        },
      ],
    );
  }),
  { files: ['*.config.js'], languageOptions: { globals: { __dirname: 'readonly' } } },
]);
