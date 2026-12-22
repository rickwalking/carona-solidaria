import * as Sharing from 'expo-sharing';
import { AppState, type AppStateStatus } from 'react-native';

import { deleteExports, shareExport } from '@/lib/export';

import { files, fileSystem } from '../support/files';

const share = jest.mocked(Sharing.shareAsync);
const { signal } = new AbortController();
const run = () => shareExport('meus-dados.json', '{"name":"Maria"}', signal);

afterEach(() => {
  jest.restoreAllMocks();
  deleteExports();
});

it('shares the file from the cache directory, and deletes it', async () => {
  share.mockImplementationOnce(async (uri) => {
    expect(uri).toMatch(/^file:\/\/\/cache\/.*\.json$/);
    expect(files.get(uri)).toBe('{"name":"Maria"}');
  });
  await run();
  expect(share).toHaveBeenCalledTimes(1);
  expect(files.size).toBe(0);
});

it('deletes the file when sharing fails', async () => {
  share.mockRejectedValueOnce(new Error('no app'));
  await expect(run()).rejects.toThrow('no app');
  expect(files.size).toBe(0);
});

it('deletes a file that could be written only in part', async () => {
  jest.spyOn(fileSystem.File.prototype, 'write').mockImplementationOnce(async function (
    this: { uri: string },
  ) {
    files.set(this.uri, '{"na');
    throw new Error('disk full');
  });
  await expect(run()).rejects.toThrow('disk full');
  expect(share).not.toHaveBeenCalled();
  expect(files.size).toBe(0);
});

it('shares nothing once the member has left', async () => {
  const left = new AbortController();
  left.abort();
  await shareExport('meus-dados.json', '{}', left.signal);
  expect(share).not.toHaveBeenCalled();
  expect(files.size).toBe(0);
});

it('keeps the file while the other app is open, which may still read it', async () => {
  const listeners: ((state: AppStateStatus) => void)[] = [];
  const remove = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    listeners.push(listener as (state: AppStateStatus) => void);
    return { remove } as unknown as ReturnType<typeof AppState.addEventListener>;
  });
  const before = AppState.currentState;
  AppState.currentState = 'background';
  const sharing = run();
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  expect(files.size).toBe(1);
  listeners.forEach((listener) => listener('inactive'));
  expect(remove).not.toHaveBeenCalled();
  listeners.forEach((listener) => listener('active'));
  await sharing;
  AppState.currentState = before;
  expect(files.size).toBe(0);
  expect(remove).toHaveBeenCalledTimes(1);
});

it('deletes at the next start what a closed app left behind', async () => {
  share.mockImplementationOnce(() => new Promise<never>(() => undefined));
  void run();
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  expect(files.size).toBe(1);
  deleteExports();
  expect(files.size).toBe(0);
});

it('does not stop the start of the app when storage fails', () => {
  jest.spyOn(fileSystem.Directory.prototype, 'exists', 'get').mockImplementation(() => {
    throw new Error('locked');
  });
  expect(deleteExports).not.toThrow();
});
