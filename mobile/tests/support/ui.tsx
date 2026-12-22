import { act, render, type RenderResult } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { Dimensions, StyleSheet, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ThemeProvider, type ColorScheme } from '@/ui';

const PHONE = { width: 390, height: 844, scale: 3 };
const METRICS = {
  frame: { x: 0, y: 0, ...PHONE },
  insets: { top: 47, right: 0, bottom: 34, left: 0 },
};

export function setFontScale(fontScale: number, width = PHONE.width): void {
  const size = { ...PHONE, width, fontScale };
  Dimensions.set({ window: size, screen: size });
}

/**
 * React Native loads its components at their first use. With an empty cache (CI) that compiles
 * hundreds of files, which must not count as the time of whichever test comes first.
 */
export function loadUiFirst(ui: () => Promise<RenderResult>): void {
  beforeAll(async () => {
    const { unmount } = await ui();
    await unmount();
  }, 120_000);
}

interface UiOptions {
  fontScale?: number;
  width?: number;
  scheme?: ColorScheme;
}

export function wrapUi(ui: ReactElement, scheme: ColorScheme = 'light') {
  return (
    <SafeAreaProvider initialMetrics={METRICS}>
      <ThemeProvider scheme={scheme}>{ui}</ThemeProvider>
    </SafeAreaProvider>
  );
}

export async function renderUi(
  ui: ReactElement,
  { fontScale = 1, width, scheme }: UiOptions = {},
): Promise<RenderResult> {
  setFontScale(fontScale, width);
  return render(wrapUi(ui, scheme));
}

export interface Node {
  type: string;
  props: Record<string, unknown>;
  children: (Node | string)[] | null;
}

const styleOf = (node: Node) =>
  (StyleSheet.flatten(node.props.style as ViewStyle) ?? {}) as ViewStyle;

export function nodesOf(tree: ReturnType<RenderResult['toJSON']>): Node[] {
  const visit = (node: Node | string | null): Node[] =>
    node === null || typeof node === 'string'
      ? []
      : [node, ...(node.children ?? []).flatMap(visit)];
  return (Array.isArray(tree) ? tree : [tree]).flatMap((node) => visit(node as Node | null));
}

/**
 * The scrolling part that is on top. The navigator around it has the fixed size of the screen,
 * which would look like text in a box.
 */
export function topScreen(tree: ReturnType<RenderResult['toJSON']>): typeof tree {
  const found = nodesOf(tree).filter(({ type }) => type === 'RCTScrollView');
  if (found.length === 0) throw new Error('nothing scrolls');
  return found.at(-1) as unknown as typeof tree;
}

/** What the labels of the tab bar can always grow to, on every phone. */
export const TAB_LABEL_SCALE = 1.2;

const inside = (node: Node) => nodesOf(node as unknown as ReturnType<RenderResult['toJSON']>);

/**
 * Text that can be cut: a limit on its lines, a scale limit below the token's, or a parent with
 * a height that does not grow. On the narrowest phones the labels of the tab bar stop growing
 * earlier than icons, because a longer word would be broken (`tests/ui/fit.test.tsx`). Only the count inside a tag has a box, which grows with it.
 */
export function cutTexts(tree: ReturnType<RenderResult['toJSON']>, iconMaxScale: number): string[] {
  const problems: string[] = [];
  const visit = (node: Node | string, fixed: boolean, least: number) => {
    if (typeof node === 'string') return;
    const { height, maxHeight, overflow } = styleOf(node);
    if (node.type === 'Text') {
      const { numberOfLines, ellipsizeMode, allowFontScaling, maxFontSizeMultiplier } = node.props;
      const limit = Number(maxFontSizeMultiplier);
      const text = JSON.stringify(node.children);
      if (numberOfLines !== undefined || ellipsizeMode !== undefined)
        problems.push(`lines ${text}`);
      if (allowFontScaling === false || !(limit >= least)) problems.push(`scale ${text}`);
      if (fixed && limit > iconMaxScale) problems.push(`height ${text}`);
    }
    const isFixed =
      fixed || typeof height === 'number' || maxHeight !== undefined || overflow === 'hidden';
    const inTab = node.props.accessibilityRole === 'tab' ? TAB_LABEL_SCALE : least;
    (node.children ?? []).forEach((child) => visit(child, isFixed, inTab));
  };
  nodesOf(tree)
    .slice(0, 1)
    .forEach((node) => visit(node, false, iconMaxScale));
  return problems;
}

const TOUCH_ROLES = new Set(['button', 'link', 'tab', 'radio', 'checkbox']);

/** Controls that may be smaller than 48 dp: in height, or in width when they hug their text. */
export function smallTargets(tree: ReturnType<RenderResult['toJSON']>): unknown[] {
  return nodesOf(tree)
    .filter((node) => TOUCH_ROLES.has(String(node.props.accessibilityRole ?? node.props.role)))
    .filter((node) => {
      const { alignSelf, minWidth, width, paddingLeft, paddingRight } = styleOf(node);
      const padding = Number(paddingLeft ?? 0) + Number(paddingRight ?? 0);
      const narrow =
        alignSelf === 'flex-start' && Math.max(Number(minWidth ?? width ?? 0), padding) < 48;
      const low = !inside(node).some((part) => Number(styleOf(part).minHeight ?? 0) >= 48);
      return low || narrow;
    })
    .map((node) => node.props.accessibilityLabel);
}

/** Gives every shape a size, which the test renderer never does, so it is drawn. */
export async function layOut({ container }: RenderResult, width = 320, height = 56): Promise<void> {
  const event = { nativeEvent: { layout: { x: 0, y: 0, width, height } } };
  const waiting = container.queryAll(({ props }) => typeof props.onLayout === 'function');
  await act(async () => {
    for (const { props } of waiting) (props.onLayout as (e: typeof event) => void)(event);
  });
}
