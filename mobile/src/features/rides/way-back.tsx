import { useTranslation } from 'react-i18next';

import type { Direction } from '@/api/generated/model';
import { AppText } from '@/ui';

/**
 * A ride both ways shows one time, that of the way there. This line says when it goes back. A way
 * back alone says so by itself.
 */
export function WayBack({ direction }: { direction: Direction | null }) {
  const { t } = useTranslation('rides');
  return direction === 'round_trip' ? <AppText>{t('offerForm.wayBack')}</AppText> : null;
}
