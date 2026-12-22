import { createContext, use, type ReactNode } from 'react';

/** Something that any screen may have to say first. Whoever knows what it is sets it. */
export const ScreenMessage = createContext<ReactNode>(null);

export const ToTop = createContext<() => void>(() => undefined);

/** For what a screen shows at its top while the member may have scrolled down. */
export const useScrollToTop = () => use(ToTop);
