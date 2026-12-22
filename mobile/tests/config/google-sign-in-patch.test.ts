import fs from 'node:fs';
import path from 'node:path';

import packageJson from '../../package.json';

const NAME = '@react-native-google-signin/google-signin';
const VERSION = '17.0.0';
const root = path.join(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

/**
 * The API refuses Google tokens of iPhones without a nonce, and the free module cannot send one
 * without our patch (ADR 0004). An update has to bring its own patch, or drop it on purpose.
 */
it('pins the module to the version the patch was made for', () => {
  expect(packageJson.dependencies[NAME]).toBe(VERSION);
  const installed = JSON.parse(read(`node_modules/${NAME}/package.json`)) as { version: string };
  expect(installed.version).toBe(VERSION);
  expect(fs.readdirSync(path.join(root, 'patches'))).toEqual([
    `${NAME.replace('/', '+')}+${VERSION}.patch`,
  ]);
});

it('applies the patch on every install, and fails the install when it cannot', () => {
  expect(packageJson.scripts.postinstall).toBe('patch-package --error-on-fail --error-on-warn');
});

it("passes the nonce on to Google's SDK in the installed code", () => {
  const native = read(`node_modules/${NAME}/ios/RNGoogleSignin.mm`);
  expect(native).toContain('NSString* nonce = options[@"nonce"];');
  expect(native).toMatch(
    /signInWithPresentingViewController:\w+ hint:hint .* nonce:nonce completion:/,
  );
});
