import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { PointPicker, useMyLocation } from '@/features/home-area';
import type { Point } from '@/lib/location';
import { HalfFigure, LineAction, space, ValueField } from '@/ui';

interface PlaceFieldProps {
  /** Where I wait as a passenger, or where I leave from as a driver. */
  kind: 'pickup' | 'origin';
  you: number | null;
  /** Null: the saved place, which the server knows and the app does not. */
  value: Point | null;
  onChange: (point: Point | null) => void;
  /** Instead of the saved place: what the ride has already, and how to go back to it. */
  kept?: { value: string; undo: string } | undefined;
  /** Where the map starts when there is no better place: the event, or the region of the ride. */
  near: Point | null;
  error?: string | null;
}

/** A place chosen here is exact: it stays in the form and goes to the API only. */
export function PlaceField({ kind, you, value, onChange, kept, near, error }: PlaceFieldProps) {
  const { t } = useTranslation('rides');
  const location = useMyLocation().data;
  const area = location?.area_point ?? null;
  const [choosing, setChoosing] = useState(false);
  // While it is not known, the API decides: it answers `location-required` when none is saved.
  const saved = location === undefined ? 'unknown' : area === null ? 'none' : 'saved';
  const shown = value !== null ? 'chosen' : saved;
  const canUndo = value !== null && (kept !== undefined || area !== null);
  const isEmpty = kept === undefined && shown === 'none';
  return (
    <>
      <View style={{ gap: space.m }}>
        <ValueField
          label={t(`${kind}.question`)}
          value={value === null && kept ? kept.value : t(`${kind}.${shown}`)}
          help={t(`${kind}.help`)}
          leading={<HalfFigure tile={you} side="left" radius={32} />}
          error={error}
        />
        <LineAction
          label={t(isEmpty ? `${kind}.choose` : `${kind}.other`)}
          onPress={() => setChoosing(true)}
        />
        {canUndo && (
          <LineAction
            quiet
            label={kept?.undo ?? t(`${kind}.useSaved`)}
            onPress={() => onChange(null)}
          />
        )}
      </View>
      {choosing && (
        <PointPicker
          title={t(`${kind}.question`)}
          help={t(`${kind}.hint`)}
          start={value ?? (kept ? near : (area ?? near))}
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
