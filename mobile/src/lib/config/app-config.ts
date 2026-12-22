import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Application from 'expo-application';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { z } from 'zod';
import { create } from 'zustand';

import { fetchPublic } from '@/api/client';
import type { AppConfigRead } from '@/api/generated/model';
import { GetConfigResponse } from '@/api/generated/zod/system/system.zod';

import { isOlderThan } from './version';

const CONFIG_PATH = '/api/v1/config';
const STORAGE_NAME = 'config.v1';
const FRESH_MS = 60 * 60_000;

const devotionalSchema = GetConfigResponse.shape.devotional.element;

/**
 * A kind of text this version does not know must not cost it the rest: an old app has to
 * read the minimum version above all.
 */
const configSchema = GetConfigResponse.extend({
  devotional: z
    .array(devotionalSchema.nullable().catch(null))
    .transform((texts) => texts.filter((text) => text !== null)),
});

const storedSchema = z.object({ etag: z.string().nullable(), config: configSchema });

interface ConfigState {
  /** The device cache was read, so the first screen can be drawn. */
  ready: boolean;
  /** What the church configured. Null until the API answered once. */
  config: AppConfigRead | null;
}

export const initialConfigState: ConfigState = { ready: false, config: null };

export const useConfigStore = create<ConfigState>()(() => initialConfigState);

let etag: string | null = null;
let checkedAt = 0;
let running: Promise<void> | null = null;

/** Shows what the device knows, then asks the API. Resolves after both. */
export async function startConfig(): Promise<void> {
  await readStored();
  await revalidateConfig();
}

async function readStored(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_NAME);
    const stored = raw === null ? null : storedSchema.parse(JSON.parse(raw));
    if (stored !== null && useConfigStore.getState().config === null) {
      etag = stored.etag;
      useConfigStore.setState({ config: stored.config });
    }
  } catch {
    // Written by another version, or storage failed: the API has the answer.
  }
  useConfigStore.setState({ ready: true });
}

/** Never fails: without an answer the app goes on with what it has. */
export function revalidateConfig(): Promise<void> {
  running ??= fetchConfig().finally(() => {
    running = null;
  });
  return running;
}

async function fetchConfig(): Promise<void> {
  try {
    const answer = await fetchPublic<unknown>(CONFIG_PATH, etag);
    if (!answer.changed) {
      checkedAt = Date.now();
      return;
    }
    const config = configSchema.parse(answer.body);
    checkedAt = Date.now();
    etag = answer.etag;
    useConfigStore.setState({ config });
    await AsyncStorage.setItem(STORAGE_NAME, JSON.stringify({ etag, config }));
  } catch {
    // Offline or a bad answer: `checkedAt` stays old, so the next start or return retries.
  }
}

/** Mounted once: reads the configuration at start and when the app returns after an hour. */
export function useConfigLifecycle(): void {
  useEffect(() => {
    void startConfig();
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && Date.now() - checkedAt > FRESH_MS) void revalidateConfig();
    });
    return () => subscription.remove();
  }, []);
}

const platform = () => (Platform.OS === 'ios' ? 'ios' : 'android');

/** The installed version is older than the oldest one the API still supports. */
export function isUpdateRequired(config: AppConfigRead | null): boolean {
  if (config === null) return false;
  return isOlderThan(
    Application.nativeApplicationVersion,
    config.min_supported_version[platform()],
  );
}

/** Null until the app is published in the store of this phone. */
export const storeUrl = (config: AppConfigRead | null): string | null =>
  config?.store_urls[platform()] ?? null;

const DAY_MS = 24 * 60 * 60_000;

/** One of the church's texts for this kind of screen: the same one all day, then the next. */
export function devotionalFor(
  config: AppConfigRead | null,
  placement: AppConfigRead['devotional'][number]['placement'],
  now = Date.now(),
) {
  const texts = (config?.devotional ?? []).filter((text) => text.placement === placement);
  return texts[Math.floor(now / DAY_MS) % texts.length] ?? null;
}

/** Test helper: forgets everything, as if the app had been restarted. */
export function resetConfigMemory(): void {
  etag = null;
  checkedAt = 0;
  running = null;
  useConfigStore.setState(initialConfigState, true);
}
