import { useIsFocused, useRoute } from 'expo-router';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { AccessibilityInfo } from 'react-native';

import { Message, ScreenMessage, useScrollToTop } from '@/ui';

interface Landing {
  text: string;
  /** The page that shows it. Null: the member has not arrived yet. */
  page: string | null;
}

interface Landings {
  landing: Landing | null;
  arrive: (page: string) => void;
  clear: () => void;
}

const Tell = createContext<(text: string) => void>(() => undefined);
const Current = createContext<Landings | null>(null);

/**
 * Says something once on the page where the member lands, whichever it is, after an action whose
 * own page closes. In memory: nothing of it is in a route.
 */
export const useTellAtLanding = () => use(Tell);

/** Around the pages of a member. A page that must not take the message sets `ScreenMessage` to null. */
export function LandingMessages({ children }: { children: ReactNode }) {
  const [landing, setLanding] = useState<Landing | null>(null);
  const tell = useCallback((text: string) => setLanding({ text, page: null }), []);
  const arrive = useCallback(
    (page: string) => setLanding((old) => (old?.page === null ? { ...old, page } : old)),
    [],
  );
  const clear = useCallback(() => setLanding(null), []);
  const landings = useMemo(() => ({ landing, arrive, clear }), [landing, arrive, clear]);
  // Here and not in the message: a page can be drawn anew while it shows it.
  useEffect(() => {
    if (landing && landing.page !== null) AccessibilityInfo.announceForAccessibility(landing.text);
  }, [landing]);
  return (
    <Tell value={tell}>
      <Current value={landings}>
        <ScreenMessage value={AT_LANDING}>{children}</ScreenMessage>
      </Current>
    </Tell>
  );
}

function AtLanding() {
  const toTop = useScrollToTop();
  const { landing, arrive, clear } = use(Current) ?? {};
  const { key } = useRoute();
  const isFocused = useIsFocused();
  const isArriving = isFocused && landing?.page === null;
  const isShown = landing?.page === key;
  useEffect(() => {
    if (isArriving) arrive?.(key);
  }, [isArriving, arrive, key]);
  // The page stays open below the next one, and must not say it again at the return.
  const isLeft = isShown && !isFocused;
  useEffect(() => {
    if (isLeft) clear?.();
  }, [isLeft, clear]);
  useEffect(() => {
    if (isShown) toTop();
  }, [isShown, toTop]);
  if (!isShown) return null;
  return (
    <Message kind="success" announced onDismiss={() => clear?.()}>
      {landing.text}
    </Message>
  );
}

const AT_LANDING = <AtLanding />;
