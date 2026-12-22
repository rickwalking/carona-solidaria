import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { AreaPoint, NearbyOfferPublic } from '@/api/generated/model';
import { figureOf } from '@/features/events';
import type { CachedEvent } from '@/lib/query/persistence';
import { AppText, FullScreen, LineAction, RegionMap, TextRow } from '@/ui';

import { OfferRow, useDriverName } from './offer-row';

interface OffersMapProps {
  event: CachedEvent;
  area: AreaPoint;
  offers: readonly NearbyOfferPublic[];
  onOpen: (offer: NearbyOfferPublic) => void;
  onClose: () => void;
}

const YOU = 'you';

/** The same offers as in the list, as regions. The list stays the complete view. */
export function OffersMap({ event, area, offers, onOpen, onClose }: OffersMapProps) {
  const { t } = useTranslation('rides');
  const nameOf = useDriverName();
  /** Where regions overlap, a touch means several offers. */
  const [touched, setTouched] = useState<string[]>([]);
  const found = offers.filter(({ id }) => touched.includes(id));
  const [first, ...others] = found;
  const selected = others.length === 0 ? first : undefined;
  return (
    <FullScreen
      title={event.title}
      onBack={onClose}
      map={
        <RegionMap
          regions={[
            { id: YOU, name: null, point: area },
            ...offers.map((offer) => ({
              id: offer.id,
              name: nameOf(offer.driver),
              point: offer.origin_area_point,
              distanceKm: offer.distance_m / 1000,
            })),
          ]}
          venue={
            event.venue_point && {
              name: event.venue_name,
              point: event.venue_point,
              figure: figureOf(event.title),
            }
          }
          selected={selected?.id ?? null}
          onSelect={setTouched}
        />
      }
    >
      {selected && <OfferRow offer={selected} onPress={() => onOpen(selected)} />}
      {others.length > 0 && (
        <>
          <AppText variant="strong">{t('nearby.overlap')}</AppText>
          {found.map(({ id, driver }) => (
            <TextRow key={id} label={nameOf(driver)} onPress={() => setTouched([id])} />
          ))}
        </>
      )}
      {found.length === 0 && <AppText>{t('nearby.touch')}</AppText>}
      <AppText>{t('nearby.regions')}</AppText>
      <LineAction label={t('nearby.openList')} onPress={onClose} />
    </FullScreen>
  );
}
