import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import GoogleMap, { Circle, Marker, PROVIDER_GOOGLE } from 'react-native-maps';

import { getEnv } from '@/lib/config/env';
import type { Point } from '@/lib/location';

import {
  below,
  metresPerDp,
  regionRadius,
  touched,
  viewAround,
  viewOf,
  COUNTRY,
  type MapView,
} from '../draw/map';
import type { EventFigureKind } from '../draw/tile';
import { useSize } from '../hooks/use-size';
import { spokenDistance } from '../speech';
import { useTheme } from '../theme/context';
import { mapStyle } from '../theme/map-style';
import { layout, space } from '../theme/theme';
import { EventFigure } from './figures';
import { Icon } from './icon';
import { MapRegion, MIN_REGION_SIZE, NamePlate, RING, SELECTED_RING } from './map-region';
import { AppText } from './text';

const toLatLng = ({ lat, lng }: Point) => ({ latitude: lat, longitude: lng });

/** What every map of the app has in common. Google's logo stays visible. */
function useMapProps() {
  const theme = useTheme();
  return {
    provider: PROVIDER_GOOGLE,
    customMapStyle: mapStyle(theme),
    userInterfaceStyle: theme.scheme,
    rotateEnabled: false,
    pitchEnabled: false,
    toolbarEnabled: false,
    poiClickEnabled: false,
    moveOnMarkerPress: false,
    style: StyleSheet.absoluteFill,
  } as const;
}

export interface RegionOnMap {
  id: string;
  /** Null: this is your own region. */
  name: string | null;
  /** The centre of a region that the API gave. Never an exact place. */
  point: Point;
  distanceKm?: number;
}

interface RegionMapProps {
  regions: readonly RegionOnMap[];
  /** The event, the only exact place. It is public. */
  venue?: { name: string; point: Point; figure: EventFigureKind } | undefined;
  selected?: string | null;
  /** Everybody whose region was touched: more than one where regions overlap. */
  onSelect?: (ids: string[]) => void;
  /** A picture inside a page, which would otherwise not scroll under the finger. */
  still?: boolean;
}

/** 85% and 70% of ink, as in `MapRegion`. */
const YOU_ALPHA = 'D9';
const OTHER_ALPHA = 'B3';
/** Until the layout is known. */
const USUAL_HEIGHT = 480;

/** Regions of people as circles, never pins or dots, and the event as its figure. */
export function RegionMap({
  regions,
  venue,
  selected = null,
  onSelect,
  still = false,
}: RegionMapProps) {
  const { t } = useTranslation('ui');
  const { colors } = useTheme();
  const common = useMapProps();
  const [size, onLayout] = useSize();
  const [start] = useState(() =>
    viewOf([...regions, ...(venue ? [venue] : [])].map(({ point }) => point)),
  );
  const [view, setView] = useState<MapView>(start);
  const others = regions.filter(({ name }) => name !== null);

  if (!getEnv().mapsEnabled) {
    return (
      <View style={styles.instead}>
        {regions.map(({ id, name, distanceKm = 0 }) => (
          <MapRegion
            key={id}
            name={name}
            distanceKm={distanceKm}
            selected={id === selected}
            {...(name !== null && onSelect && { onPress: () => onSelect([id]) })}
          />
        ))}
      </View>
    );
  }
  const radius = regionRadius(metresPerDp(view, size?.height ?? USUAL_HEIGHT), MIN_REGION_SIZE);
  return (
    <View style={styles.map} onLayout={onLayout}>
      <GoogleMap
        {...common}
        scrollEnabled={!still}
        zoomEnabled={!still}
        initialRegion={start}
        onRegionChangeComplete={setView}
        onPress={({ nativeEvent: { action, coordinate } }) => {
          // A touched name arrives here too, but has said already who it is.
          if (action === 'marker-press') return;
          const at = { lat: coordinate.latitude, lng: coordinate.longitude };
          const ids = touched(at, others, radius).map(({ id }) => id);
          if (ids.length > 0) onSelect?.(ids);
        }}
      >
        {regions.map(({ id, name, point }) => (
          <Circle
            key={id}
            center={toLatLng(point)}
            radius={radius}
            fillColor={name === null ? colors.you + YOU_ALPHA : colors.page + OTHER_ALPHA}
            strokeColor={colors.text}
            strokeWidth={id === selected ? SELECTED_RING : RING}
            zIndex={id === selected ? 1 : 0}
          />
        ))}
        {regions.map(({ id, name, point, distanceKm = 0 }) => (
          <Plate
            key={id}
            at={below(point, radius)}
            text={name ?? t('map.yourRegion')}
            spoken={
              name === null
                ? t('map.yourRegion')
                : t('map.spokenRegion', { name, distance: spokenDistance(t, distanceKm) })
            }
            selected={id === selected}
            onPress={name === null ? undefined : () => onSelect?.([id])}
          />
        ))}
        {venue && <Venue {...venue} />}
      </GoogleMap>
    </View>
  );
}

const VENUE_SIZE = 48;
/** The middle of the figure, which stands above its name. */
const VENUE_ANCHOR = { x: 0.5, y: 0.3 };
const PLATE_ANCHOR = { x: 0.5, y: 0 };

/** The cut edge of a plate needs its size first. */
const DRAWN_AFTER_MS = 500;

/** The map keeps a picture of what stands on it. False once the picture shows this `drawing`. */
function useStillDrawing(drawing: string): boolean {
  const [drawn, setDrawn] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setDrawn(drawing), DRAWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [drawing]);
  return drawn !== drawing;
}

function Venue({ name, point, figure }: { name: string; point: Point; figure: EventFigureKind }) {
  const { scheme } = useTheme();
  return (
    <Marker
      coordinate={toLatLng(point)}
      anchor={VENUE_ANCHOR}
      accessibilityLabel={name}
      tracksViewChanges={useStillDrawing(scheme)}
    >
      <View style={styles.venue}>
        <EventFigure kind={figure} size={VENUE_SIZE} on="map" />
        <NamePlate>{name}</NamePlate>
      </View>
    </Marker>
  );
}

interface PlateProps {
  at: Point;
  text: string;
  spoken: string;
  selected: boolean;
  onPress: (() => void) | undefined;
}

/** The name below a circle. */
function Plate({ at, text, spoken, selected, onPress }: PlateProps) {
  const { scheme } = useTheme();
  return (
    <Marker
      coordinate={toLatLng(at)}
      anchor={PLATE_ANCHOR}
      accessibilityLabel={spoken}
      tracksViewChanges={useStillDrawing(`${scheme} ${text} ${selected}`)}
      zIndex={selected ? 1 : 0}
      {...(onPress && { onPress })}
    >
      <View style={styles.plate}>
        <NamePlate selected={selected}>{text}</NamePlate>
      </View>
    </Marker>
  );
}

/** Between the tip of the pin and its name. */
const PIN_TIP = { x: 0.5, y: 1 };
const PIN_ANCHOR = { x: 0.5, y: 0 };

/**
 * The one exact place of another person in the app: where a confirmed passenger waits, for their
 * driver (ADR 0005). Nothing else may use it: people are regions (`RegionMap`), and
 * `tests/ui/map.test.tsx` names the only screen that has it. A still picture: it cannot be moved.
 */
export function MeetingMap({ point, label }: { point: Point; label: string }) {
  const { t } = useTranslation('ui');
  const { scheme } = useTheme();
  const common = useMapProps();
  const drawing = useStillDrawing(scheme);
  if (!getEnv().mapsEnabled) return <AppText>{t('map.unavailable')}</AppText>;
  return (
    <View style={styles.meeting}>
      <GoogleMap {...common} scrollEnabled={false} zoomEnabled={false} region={viewAround(point)}>
        <Marker
          coordinate={toLatLng(point)}
          anchor={PIN_TIP}
          accessibilityLabel={label}
          tracksViewChanges={drawing}
        >
          <Icon name="pin" />
        </Marker>
        <Marker
          coordinate={toLatLng(point)}
          anchor={PIN_ANCHOR}
          // The pin says it already.
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          tracksViewChanges={drawing}
        >
          <View style={styles.plate}>
            <NamePlate>{label}</NamePlate>
          </View>
        </Marker>
      </GoogleMap>
    </View>
  );
}

/** About 5 km from top to bottom. */
const STREETS = 0.05;

interface PinMapProps {
  /** Where the map starts. Null: nothing is known, so it shows the country. */
  start: Point | null;
  /**
   * The place under the pin, each time the map comes to rest. `close`: near enough to the ground
   * to tell one street from the next.
   */
  onMove: (point: Point, close: boolean) => void;
}

/** The member moves the map under a pin that stays in the middle: an exact place of their own. */
export function PinMap({ start, onMove }: PinMapProps) {
  const { t } = useTranslation('ui');
  const common = useMapProps();
  const [initial] = useState(() => (start === null ? COUNTRY : viewAround(start)));
  if (!getEnv().mapsEnabled) {
    return <AppText style={styles.instead}>{t('map.unavailable')}</AppText>;
  }
  return (
    <View style={styles.map}>
      <GoogleMap
        {...common}
        initialRegion={initial}
        onRegionChangeComplete={({ latitude, longitude, latitudeDelta }) =>
          onMove({ lat: latitude, lng: longitude }, latitudeDelta <= STREETS)
        }
      />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.middle]}>
        <View style={styles.pin}>
          <Icon name="pin" />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  map: { flex: 1, minHeight: 240, overflow: 'hidden' },
  meeting: { minHeight: 200 },
  instead: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.l,
    paddingHorizontal: layout.screenMargin,
    paddingVertical: space.l,
  },
  venue: { alignItems: 'center' },
  plate: { paddingTop: space.xs },
  middle: { alignItems: 'center', justifyContent: 'center' },
  // The tip of the pin, not its middle, points at the place.
  pin: { transform: [{ translateY: '-50%' }] },
});
