import AsyncStorage from '@react-native-async-storage/async-storage';
import { waitFor } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';

import { getEnv } from '@/lib/config/env';
import {
  hrefFor,
  openAdminConsole,
  openLink,
  parseLink,
  redirectSystemPath,
  restorePendingLink,
  takePendingLink,
  usePendingLink,
} from '@/lib/linking';
import { signOut } from '@/lib/session/sign-out';
import { useSessionStore } from '@/lib/session/store';

const ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const STORE = 'pending-link.v1';
const event = { ref_type: 'event', ref_id: ID } as const;
const waiting = () => usePendingLink.getState().link;
/** As after a restart: only what the device kept is left. */
const restart = () => usePendingLink.setState({ link: null });
const settled = () => new Promise((resolve) => setImmediate(resolve));

describe('parseLink', () => {
  it.each([
    [event, { pathname: '/event/[id]', params: { id: ID } }],
    [
      { ref_type: 'offer', ref_id: ID },
      { pathname: '/my-rides', params: { gone: 'ride' } },
    ],
    [
      { ref_type: 'request', ref_id: ID },
      { pathname: '/my-rides', params: { gone: 'ride' } },
    ],
    [
      { ref_type: 'booking', ref_id: ID },
      { pathname: '/my-rides', params: { gone: 'ride' } },
    ],
    [{ ref_type: 'member_status', ref_id: ID }, '/events'],
    [{ ref_type: 'admin', ref_id: ID }, '/inbox'],
  ])('knows %j', (ref, href) => {
    const target = parseLink(ref);
    expect(target).not.toBeNull();
    expect(hrefFor(target)).toEqual(href);
  });

  it.each([
    [`caronasolidaria://event/${ID}`, event],
    [`caronasolidaria-dev://booking/${ID}/?x=1#y`, { ref_type: 'booking', ref_id: ID }],
    [`https://caronas.example.org/request/${ID}`, { ref_type: 'request', ref_id: ID }],
    ['caronasolidaria://member_status', { ref_type: 'member_status' }],
  ])('reads the link %s', (link, target) => expect(parseLink(link)).toEqual(target));

  it.each([
    [null],
    [undefined],
    [7],
    [{}],
    [{ ref_type: 'event' }],
    [{ ref_type: 'event', ref_id: '../settings' }],
    [{ ref_type: 'event', ref_id: [ID] }],
    [{ ref_type: 'reveal', ref_id: ID }],
    [{ ref_type: '__proto__', ref_id: ID }],
    ['caronasolidaria://'],
    ['caronasolidaria://event'],
    [`caronasolidaria://event/${ID}/settings`],
    [`caronasolidaria://settings/delete-account`],
    [`https://event/${ID}`],
    [`/event/${ID}`],
    [ID],
  ])('refuses %j, which then means the events', (link) => {
    expect(parseLink(link)).toBeNull();
    expect(hrefFor(parseLink(link))).toBe('/events');
  });

  it('keeps nothing but the kind and the id', () => {
    const extra = { url: 'https://evil.example', name: 'Maria' };
    expect(parseLink({ ...event, ...extra })).toEqual(event);
    expect(parseLink({ ref_type: 'admin', ref_id: ID, ...extra })).toEqual({ ref_type: 'admin' });
  });
});

describe('a link that waits', () => {
  it.each(['anonymous', 'pending', 'booting'] as const)(
    'survives a restart while %s, and is given out once',
    async (status) => {
      useSessionStore.setState({ status });
      openLink(parseLink(event), ID);
      await settled();
      restart();
      await restorePendingLink();
      expect(takePendingLink()).toEqual({ target: event, noticeId: ID });
      expect(takePendingLink()).toBeNull();
      await settled();
      await restorePendingLink();
      expect(waiting()).toBeNull();
      await expect(AsyncStorage.getItem(STORE)).resolves.toBeNull();
    },
  );

  it('writes nothing for a member who can open it now', async () => {
    useSessionStore.setState({ status: 'approved' });
    openLink(event);
    await settled();
    expect(waiting()).toEqual({ target: event, noticeId: null });
    await expect(AsyncStorage.getItem(STORE)).resolves.toBeNull();
  });

  it.each(['user', 'expired', 'deleted'] as const)(
    'is dropped when the session ends (%s), also while it is being written',
    async (reason) => {
      useSessionStore.setState({ status: 'pending' });
      openLink(event);
      await signOut(reason);
      expect(waiting()).toBeNull();
      await restorePendingLink();
      expect(waiting()).toBeNull();
      await expect(AsyncStorage.getAllKeys()).resolves.toEqual([]);
    },
  );

  it('is not brought back by a read that ends after the sign-out', async () => {
    await AsyncStorage.setItem(STORE, JSON.stringify({ target: event, noticeId: null }));
    const reading = restorePendingLink();
    await signOut('user');
    await reading;
    expect(waiting()).toBeNull();
  });

  it.each(['{', '{"target":{"ref_type":"event","ref_id":"x"},"noticeId":null}'])(
    'is forgotten when the device kept nonsense: %s',
    async (stored) => {
      await AsyncStorage.setItem(STORE, stored);
      await restorePendingLink();
      expect(waiting()).toBeNull();
      await expect(AsyncStorage.getItem(STORE)).resolves.toBeNull();
    },
  );

  it('keeps a change of the account at a cold start, with its notice', async () => {
    useSessionStore.setState({ status: 'booting' });
    openLink({ ref_type: 'member_status' }, ID);
    await waitFor(() =>
      expect(waiting()).toEqual({ target: { ref_type: 'member_status' }, noticeId: ID }),
    );
  });

  it('does not lose the link that waits to a change of the account at a cold start', async () => {
    useSessionStore.setState({ status: 'pending' });
    openLink({ ref_type: 'event', ref_id: ID });
    await restorePendingLink();
    usePendingLink.setState({ link: null });
    useSessionStore.setState({ status: 'booting' });
    openLink({ ref_type: 'member_status' }, ID);
    await restorePendingLink();
    expect(waiting()?.target).toEqual({ ref_type: 'event', ref_id: ID });
  });

  it('lets the session decide about a change of the account', () => {
    const before = useSessionStore.getState().revalidations;
    useSessionStore.setState({ status: 'pending' });
    openLink({ ref_type: 'member_status' });
    expect(waiting()).toBeNull();
    useSessionStore.setState({ status: 'approved' });
    openLink({ ref_type: 'member_status' });
    expect(waiting()).not.toBeNull();
    expect(useSessionStore.getState().revalidations).toBe(before + 2);
  });
});

describe('redirectSystemPath', () => {
  it('never lets the router open an address from outside', () => {
    const link = `caronasolidaria://event/${ID}`;
    expect(redirectSystemPath({ path: link, initial: true })).toBe('/');
    expect(takePendingLink()?.target).toEqual(event);
    expect(redirectSystemPath({ path: link, initial: false })).toBeNull();
    expect(takePendingLink()?.target).toEqual(event);
    for (const path of ['caronasolidaria://settings/licenses', 'com.google.x:/oauth2redirect']) {
      expect(redirectSystemPath({ path, initial: true })).toBe('/');
      expect(redirectSystemPath({ path, initial: false })).toBeNull();
      expect(waiting()).toBeNull();
    }
  });

  it('leaves the paths of the app alone', () => {
    expect(redirectSystemPath({ path: '/events', initial: true })).toBe('/events');
  });
});

describe('openAdminConsole', () => {
  const CONSOLE = 'https://caronas.example.org/admin';
  afterEach(() => void delete getEnv().adminBaseUrl);

  it('opens the configured address', async () => {
    Object.assign(getEnv(), { adminBaseUrl: CONSOLE });
    await expect(openAdminConsole()).resolves.toBe(true);
    expect(jest.mocked(WebBrowser.openBrowserAsync).mock.calls).toEqual([[CONSOLE]]);
  });

  it('says so when there is no address, or no browser', async () => {
    await expect(openAdminConsole()).resolves.toBe(false);
    Object.assign(getEnv(), { adminBaseUrl: CONSOLE });
    jest.mocked(WebBrowser.openBrowserAsync).mockRejectedValueOnce(new Error('none'));
    await expect(openAdminConsole()).resolves.toBe(false);
  });
});
