import AsyncStorage from '@react-native-async-storage/async-storage';
import { http, HttpResponse } from 'msw';
import { Platform } from 'react-native';

import {
  devotionalFor,
  isUpdateRequired,
  resetConfigMemory,
  revalidateConfig,
  startConfig,
  storeUrl,
  useConfigStore,
} from '@/lib/config/app-config';
import { isOlderThan } from '@/lib/config/version';

import { CONFIG, configHandler, problem, server, url } from '../support/server';

const PATH = url('/api/v1/config');
const state = () => useConfigStore.getState();
const restart = async () => {
  resetConfigMemory();
  await startConfig();
};

it('loads, keeps and shows the configuration again without a connection', async () => {
  await startConfig();
  expect(state()).toMatchObject({ ready: true, config: { church_name: 'Igreja Exemplo' } });
  server.use(http.get(PATH, () => HttpResponse.error()));
  await restart();
  expect(state().config?.church_name).toBe('Igreja Exemplo');
});

it('asks with the ETag, and takes a changed answer', async () => {
  const seen: (string | null)[] = [];
  server.use(
    http.get(PATH, ({ request }) => {
      seen.push(request.headers.get('If-None-Match'));
      expect(request.headers.get('Authorization')).toBeNull();
      return undefined;
    }),
    configHandler({ church_name: 'Antes' }, '"a"'),
  );
  await startConfig();
  await restart();
  expect(state().config?.church_name).toBe('Antes');
  server.use(configHandler({ church_name: 'Depois' }, '"b"'));
  await revalidateConfig();
  expect(seen).toEqual([null, '"a"']);
  expect(state().config?.church_name).toBe('Depois');
  await restart();
  expect(state().config?.church_name).toBe('Depois');
});

it('is ready before the API answers, and starts without any configuration', async () => {
  server.use(http.get(PATH, () => problem(500)));
  const running = startConfig();
  await AsyncStorage.getAllKeys();
  await running;
  expect(state()).toEqual({ ready: true, config: null });
  expect(isUpdateRequired(null)).toBe(false);
  expect(storeUrl(null)).toBeNull();
  expect(devotionalFor(null, 'empty_state')).toBeNull();
});

it.each(['not json', '{}', '{"etag":null,"config":{}}'])(
  'ignores an unreadable copy: %s',
  async (stored) => {
    await AsyncStorage.setItem('config.v1', stored);
    await startConfig();
    expect(state().config?.church_name).toBe('Igreja Exemplo');
  },
);

it('still reads the minimum version when it does not know a kind of text', async () => {
  server.use(
    configHandler({
      devotional: [{ placement: 'new_place', reference: 'R', text: 'T' }, ...CONFIG.devotional],
      min_supported_version: { android: '9.0.0', ios: '9.0.0' },
    }),
  );
  await startConfig();
  expect(isUpdateRequired(state().config)).toBe(true);
  expect(state().config?.devotional).toHaveLength(3);
});

it('compares the version of this platform only', async () => {
  const config = {
    ...CONFIG,
    devotional: [],
    min_supported_version: { android: '1.4.0', ios: '0.1.0' },
  };
  expect(isUpdateRequired(config)).toBe(false);
  const os = jest.replaceProperty(Platform, 'OS', 'android');
  expect(isUpdateRequired(config)).toBe(true);
  expect(storeUrl(config)).toBe('https://example.org/a');
  os.restore();
});

it.each([
  ['1.3.2', '1.4.0', true],
  ['1.4.0', '1.4.0', false],
  ['1.10.0', '1.9.9', false],
  ['1.9.9', '1.10.0', true],
  ['2.0.0', '1.9.9', false],
  ['1.4', '1.4.1', true],
  ['1.4.0-beta.1', '1.4.0', false],
  // A mistake in the settings never locks everybody out.
  ['1.0.0', 'soon', false],
  [null, '1.0.0', false],
])('version %s with minimum %s is too old: %s', (version, minimum, expected) => {
  expect(isOlderThan(version, minimum)).toBe(expected);
});

it('shows one text per day and kind, each in turn', async () => {
  await startConfig();
  const day = 24 * 60 * 60_000;
  const texts = [0, 1, 2].map((n) => devotionalFor(state().config, 'empty_state', n * day)?.text);
  expect(texts).toEqual(['Texto 1', 'Texto 2', 'Texto 1']);
  expect(devotionalFor(state().config, 'empty_state', day - 1)?.text).toBe('Texto 1');
  expect(devotionalFor(state().config, 'confirmation', day)?.text).toBe('Texto 3');
});
