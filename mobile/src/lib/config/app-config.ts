import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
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
 * Read on its own, before the rest: an app that is too old for the other fields is the one
 * that has to learn about the minimum version.
 */
const gateSchema = GetConfigResponse.pick({ min_supported_version: true }).extend({
  store_urls: GetConfigResponse.shape.store_urls.catch({ android: null, ios: null }),
});
export type VersionGate = z.infer<typeof gateSchema>;

/** A kind of text this version does not know must not cost it the rest. */
const configSchema = GetConfigResponse.extend({
  devotional: z
    .array(devotionalSchema.nullable().catch(null))
    .transform((texts) => texts.filter((text) => text !== null)),
});

/**
 * The answer as it came. The ETag stands for all of it, so an updated app must find here what
 * the version before it could not read.
 */
const storedSchema = z.object({
  etag: z.string().nullable(),
  body: z.unknown(),
  /** The last answer this app could read, while `body` is one that it cannot. */
  readable: z.unknown().optional(),
});

interface ConfigState {
  /** The device cache was read, so the first screen can be drawn. */
  ready: boolean;
  /** Null until the API answered once. */
  gate: VersionGate | null;
  /** What the church configured. Null until there was an answer this version can read. */
  config: AppConfigRead | null;
}

export const initialConfigState: ConfigState = { ready: false, gate: null, config: null };

export const useConfigStore = create<ConfigState>()(() => initialConfigState);

let etag: string | null = null;
let checkedAt = 0;
let running: Promise<void> | null = null;

/** Throws when not even the minimum version can be read. */
function take(body: unknown): void {
  const gate = gateSchema.parse(body);
  const config = configSchema.safeParse(body);
  useConfigStore.setState({ gate, ...(config.success && { config: config.data }) });
}

/** Shows what the device knows, then asks the API. Resolves after both. */
export async function startConfig(): Promise<void> {
  await readStored();
  await revalidateConfig();
}

async function readStored(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_NAME);
    const stored = raw === null ? null : storedSchema.parse(JSON.parse(raw));
    if (stored !== null && useConfigStore.getState().gate === null) {
      take(stored.readable ?? stored.body);
      take(stored.body);
      etag = stored.etag;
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
    take(answer.body);
    checkedAt = Date.now();
    etag = answer.etag;
    // Without it the church's name and colour would be gone at the next start.
    const readable = configSchema.safeParse(answer.body).success
      ? undefined
      : useConfigStore.getState().config;
    await AsyncStorage.setItem(STORAGE_NAME, JSON.stringify({ etag, body: answer.body, readable }));
  } catch {
    // Offline or a bad answer: `checkedAt` stays old, so the next start, return or connection retries.
  }
}

/** Mounted once: reads the configuration at start, and again when it is older than an hour. */
export function useConfigLifecycle(): void {
  useEffect(() => {
    void startConfig();
    const refresh = () => {
      if (Date.now() - checkedAt > FRESH_MS) void revalidateConfig();
    };
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') refresh();
    });
    const unsubscribe = onlineManager.subscribe((online) => {
      if (online) refresh();
    });
    return () => {
      subscription.remove();
      unsubscribe();
    };
  }, []);
}

const platform = () => (Platform.OS === 'ios' ? 'ios' : 'android');

/** The installed version is older than the oldest one the API still supports. */
export function isUpdateRequired(gate: VersionGate | null): boolean {
  if (gate === null) return false;
  return isOlderThan(Application.nativeApplicationVersion, gate.min_supported_version[platform()]);
}

/** Null until the app is published in the store of this phone. */
export const storeUrl = (gate: VersionGate | null): string | null =>
  gate?.store_urls[platform()] ?? null;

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
