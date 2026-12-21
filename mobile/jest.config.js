const preset = require('jest-expo/jest-preset');

const [firstIgnore, ...otherIgnores] = preset.transformIgnorePatterns;

/** @type {import('jest').Config} Coverage scope and thresholds live in scripts/ci/gates.sh. */
module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'],
  testMatch: ['<rootDir>/tests/**/*.test.{ts,tsx}'],
  moduleNameMapper: { '^@/(.*)$': '<rootDir>/src/$1' },
  // MSW, its dependencies and faker ship untranspiled ES modules.
  transform: { '\\.mjs$': preset.transform['\\.[jt]sx?$'] },
  transformIgnorePatterns: [
    firstIgnore.replace('(.pnpm|', '(.pnpm|rettime|until-async|@open-draft|@faker-js|'),
    ...otherIgnores,
  ],
};
