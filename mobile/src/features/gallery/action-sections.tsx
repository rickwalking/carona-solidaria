import { onlineManager } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';

import {
  AppText,
  Crossroads,
  CutSurface,
  Filter,
  LineAction,
  OfflineMessage,
  OnlineLineAction,
  OnlineSignpost,
  RouteOptions,
  Signpost,
  SignpostLabel,
  space,
  type Direction,
  type FilterOption,
} from '@/ui';
import { useOnline } from '@/lib/query/online';
import { AppleButton } from '@/ui/components/apple-button';
import { GoogleButton } from '@/ui/components/google-button';

import { Section, Shelf } from './section';

const nothing = () => undefined;
const LOADED = new Date('2027-01-10T14:32:00-03:00');
const SURFACES = ['normal', 'pressed', 'focused', 'loose', 'outlined'] as const;

type Which = 'all' | Direction;

export function ActionSections() {
  const { t } = useTranslation(['gallery', 'ui']);
  const online = useOnline();
  const [which, setWhich] = useState<Which>('all');
  const [route, setRoute] = useState<Direction | null>('round_trip');
  const options: FilterOption<Which>[] = [
    { value: 'all', label: t('filter.all') },
    { value: 'to_event', label: t('ui:direction.to_event'), direction: 'to_event' },
    { value: 'from_event', label: t('ui:direction.from_event'), direction: 'from_event' },
  ];
  return (
    <>
      <Section title={t('sections.surface')}>
        {SURFACES.map((state) => (
          <View key={state} style={{ padding: space.l, margin: space.s }}>
            <CutSurface
              shape="slab"
              seed="surface"
              color="action"
              carve="onAction"
              pressed={state === 'pressed'}
              focused={state === 'focused'}
              loose={state === 'loose'}
              outlined={state === 'outlined'}
            />
            <AppText variant="head" color={state === 'outlined' ? 'text' : 'onAction'}>
              {t(`surface.${state}`)}
            </AppText>
          </View>
        ))}
      </Section>
      <Section title={t('sections.signpost')}>
        <Signpost label={t('actions.call')} onPress={nothing} />
        <Signpost label={t('actions.call')} hug onPress={nothing} />
        <Signpost label={t('actions.send')} busy onPress={nothing} />
        <Signpost
          label={t('actions.send')}
          disabled
          reason={t('ui:offline.reason')}
          onPress={nothing}
        />
        <Signpost label={t('actions.send')} error={t('error')} onPress={nothing} />
        <SignpostLabel>{t('actions.respond')}</SignpostLabel>
      </Section>
      <Section title={t('sections.crossroads')}>
        <Crossroads
          left={{ label: t('actions.need'), onPress: nothing }}
          right={{ label: t('actions.offer'), onPress: nothing }}
        />
      </Section>
      <Section title={t('sections.line')}>
        <Shelf>
          <LineAction label={t('actions.whatsapp')} role="link" onPress={nothing} />
          <LineAction label={t('actions.cancel')} quiet onPress={nothing} />
          <LineAction label={t('actions.cancel')} busy onPress={nothing} />
          <LineAction
            label={t('actions.cancel')}
            busy
            busyLabel={t('actions.preparing')}
            onPress={nothing}
          />
        </Shelf>
        <LineAction label={t('actions.cancel')} quiet error={t('error')} onPress={nothing} />
      </Section>
      <Section title={t('sections.filter')}>
        <Filter<Which>
          label={t('filter.label')}
          options={options}
          value={which}
          onChange={setWhich}
        />
        <Filter<Which>
          vertical
          label={t('filter.label')}
          options={options}
          value={null}
          onChange={setWhich}
        />
      </Section>
      <Section title={t('sections.route')}>
        <RouteOptions label={t('route.label')} value={route} onChange={setRoute} />
        <RouteOptions
          label={t('route.label')}
          value={null}
          onChange={nothing}
          unavailable={{ from_event: t('route.only'), round_trip: t('route.only') }}
          error={t('route.error')}
        />
      </Section>
      <Section title={t('sections.offline')}>
        <LineAction label={t('offline.toggle')} onPress={() => onlineManager.setOnline(!online)} />
        <OfflineMessage updatedAt={LOADED} />
        <OfflineMessage updatedAt={null} onRetry={nothing} />
        <OnlineSignpost label={t('actions.send')} onPress={nothing} />
        <OnlineLineAction label={t('actions.cancel')} onPress={nothing} />
      </Section>
      <Section title={t('sections.google')}>
        <GoogleButton onPress={nothing} />
        <GoogleButton disabled onPress={nothing} />
        {Platform.OS === 'ios' && <AppleButton onPress={nothing} />}
      </Section>
    </>
  );
}
