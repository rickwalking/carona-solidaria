import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { PointPicker, useMyLocation } from '@/features/home-area';
import type { Point } from '@/lib/location';
import type { CachedEvent } from '@/lib/query/persistence';
import { HalfFigure, LineAction, space, ValueField } from '@/ui';

interface PickupFieldProps {
  event: CachedEvent;
  you: number | null;
  /** Null: the saved place, which the server knows and the app does not. */
  value: Point | null;
  onChange: (point: Point | null) => void;
  error?: string | null;
}

/** Where I wait. A place chosen here is exact: it stays in the form and goes to the API only. */
export function PickupField({ event, you, value, onChange, error }: PickupFieldProps) {
  const { t } = useTranslation('rides');
  const location = useMyLocation().data;
  const area = location?.area_point ?? null;
  const [choosing, setChoosing] = useState(false);
  // While it is not known, the API decides: it answers `location-required` when none is saved.
  const saved = location === undefined ? 'unknown' : area === null ? 'none' : 'saved';
  const shown = value !== null ? 'chosen' : saved;
  return (
    <>
      <View style={{ gap: space.m }}>
        <ValueField
          label={t('pickup.question')}
          value={t(`pickup.${shown}`)}
          help={t('pickup.help')}
          leading={<HalfFigure tile={you} side="left" radius={32} />}
          error={error}
        />
        <LineAction
          label={t(shown === 'none' ? 'pickup.choose' : 'pickup.other')}
          onPress={() => setChoosing(true)}
        />
        {value !== null && area !== null && (
          <LineAction quiet label={t('pickup.useSaved')} onPress={() => onChange(null)} />
        )}
      </View>
      {choosing && (
        <PointPicker
          title={t('pickup.question')}
          help={t('pickup.hint')}
          start={value ?? area ?? event.venue_point ?? null}
          exact={value !== null}
          onClose={() => setChoosing(false)}
          onConfirm={(point) => {
            onChange(point);
            setChoosing(false);
          }}
        />
      )}
    </>
  );
}
