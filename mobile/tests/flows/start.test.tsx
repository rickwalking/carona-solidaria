import { renderRouter } from 'expo-router/testing-library';

import { files, fileSystem } from '../support/files';
import { loadUiFirst } from '../support/ui';

jest.setTimeout(30_000);

const folder = new fileSystem.Directory(fileSystem.Paths.cache, 'account-export');
const LEFT_BEHIND = `${folder.uri}/meus-dados-2026-12-01.json`;
folder.create();
files.set(LEFT_BEHIND, '{}');
loadUiFirst(() => renderRouter('./app', { initialUrl: '/' }));

it('starts the app without the export that a closed app left behind', () => {
  expect(files.has(LEFT_BEHIND)).toBe(false);
});
