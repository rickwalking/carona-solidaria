import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { distanceBetween, type Point } from '@/lib/location';
import { AppText, FullScreen, PinMap, Signpost } from '@/ui';

interface PointPickerProps {
  title?: string;
  /** What makes a good place here. */
  help?: string;
  /** Where the map starts. Null: no place is known. */
  start: Point | null;
  /** The start is the place itself, from the phone. Otherwise the member has to move the map. */
  exact?: boolean;
  onConfirm: (point: Point) => void;
  onClose: () => void;
}

/** The map settles a little beside where it was told to start. */
const SAME_PLACE_M = 5;

/** Marks an exact place of the member's own. It goes to `onConfirm` and nowhere else. */
export function PointPicker({
  title,
  help,
  start,
  exact = false,
  onConfirm,
  onClose,
}: PointPickerProps) {
  const { t } = useTranslation('homeArea');
  const [picked, setPicked] = useState(exact ? start : null);
  const move = (point: Point, close: boolean) => {
    const moved = start === null || distanceBetween(start, point) > SAME_PLACE_M;
    // Back at the start is the start again: it counts when it is the place itself.
    setPicked(!close ? null : moved ? point : exact ? start : null);
  };
  return (
    <FullScreen
      title={title ?? t('picker.title')}
      onBack={onClose}
      map={<PinMap start={start} onMove={move} />}
    >
      <AppText>{t('picker.help')}</AppText>
      {help !== undefined && <AppText>{help}</AppText>}
      <Signpost
        label={t('picker.confirm')}
        disabled={picked === null}
        reason={t('picker.moveFirst')}
        onPress={() => {
          if (picked !== null) onConfirm(picked);
        }}
      />
    </FullScreen>
  );
}
