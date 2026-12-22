import { useGetMe } from '@/api/generated/endpoints/me/me';
import { useConfigStore } from '@/lib/config/app-config';
import { useTranslation } from 'react-i18next';

/**
 * The member's own data. The session puts it here each time it reads `/me`: at start, after a
 * change and when the API says that something is missing. So this only asks when there is nothing.
 */
export const useProfile = () =>
  useGetMe({ query: { staleTime: Infinity, refetchOnWindowFocus: false } });

/** With the article in front: "da Igreja Exemplo", or "da nossa igreja" until it is known. */
export function useOfChurch(): string {
  const { t } = useTranslation('auth');
  const name = useConfigStore((state) => state.config?.church_name);
  return name === undefined ? t('church.unknown') : t('church.named', { church: name });
}
