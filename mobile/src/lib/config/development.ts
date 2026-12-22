import { getEnv } from './env';

/** Tools for developers. Never in a preview or production build, nor in any release bundle. */
export const isDevelopmentBuild = (): boolean => __DEV__ && getEnv().variant === 'development';
