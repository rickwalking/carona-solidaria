import AsyncStorage from '@react-native-async-storage/async-storage';
import { waitFor } from '@testing-library/react-native';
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
import { saveTokens } from '@/lib/session/tokens';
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
  // With a session, or the missing header would prove nothing.
  await saveTokens({ access: 'a', refresh: 'r' });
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

it('is ready before the API answers', async () => {
  let answer = () => undefined as void;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  server.use(
    http.get(PATH, async () => {
      await held;
      return undefined;
    }),
    configHandler(),
  );
  const running = startConfig();
  await waitFor(() => expect(state().ready).toBe(true));
  expect(state().config).toBeNull();
  answer();
  await running;
  expect(state().config?.church_name).toBe('Igreja Exemplo');
});

it('starts without any configuration', async () => {
  server.use(http.get(PATH, () => problem(500)));
  await startConfig();
  expect(state()).toEqual({ ready: true, gate: null, config: null });
  expect(isUpdateRequired(null)).toBe(false);
  expect(storeUrl(null)).toBeNull();
  expect(devotionalFor(null, 'empty_state')).toBeNull();
});

it.each(['not json', '{}', '{"etag":"\\"1\\"","body":{}}'])(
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
  expect(isUpdateRequired(state().gate)).toBe(true);
  expect(state().config?.devotional).toHaveLength(3);
});

it.each([
  { logo_url: { light: 'a', dark: 'b' } },
  { support_contact: null },
  { accent_color: undefined },
  { church_name: undefined },
  { devotional: 'none' },
  { store_urls: null },
])('learns that it is too old from an answer it cannot read: %j', async (changes) => {
  await startConfig();
  const min_supported_version = { android: '9.0.0', ios: '9.0.0' };
  server.use(configHandler({ ...changes, min_supported_version }, '"2"'));
  await revalidateConfig();
  expect(isUpdateRequired(state().gate)).toBe(true);
  expect(state().config?.church_name).toBe('Igreja Exemplo');
  // Also at the next start, without a connection.
  server.use(http.get(PATH, () => HttpResponse.error()));
  await restart();
  expect(isUpdateRequired(state().gate)).toBe(true);
  expect(state().config?.church_name).toBe('Igreja Exemplo');
});

it('keeps what this version cannot read, for the one after it', async () => {
  const text = { placement: 'new_place', reference: 'R', text: 'T' };
  server.use(configHandler({ devotional: [text], new_field: 1 }));
  await startConfig();
  expect(state().config?.devotional).toEqual([]);
  const stored = JSON.parse((await AsyncStorage.getItem('config.v1')) ?? '') as unknown;
  expect(stored).toEqual({
    etag: '"1"',
    body: expect.objectContaining({ devotional: [text], new_field: 1 }) as unknown,
  });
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
