import { getEnv } from './env';

export type PublicPage = 'privacy' | 'terms';

/** The public web pages of the church's own server (CS-011). */
export const publicPageUrl = (page: PublicPage): string => `${getEnv().apiBaseUrl}/${page}`;
