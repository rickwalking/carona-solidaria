import fs from 'node:fs';
import path from 'node:path';

import { act, screen, userEvent } from '@testing-library/react-native';

import { getEnv } from '@/lib/config/env';
import { distanceBetween } from '@/lib/location';
import { MeetingMap, PinMap, RegionMap, type RegionOnMap } from '@/ui';
import { below, COUNTRY, metresPerDp, regionRadius, touched, viewOf } from '@/ui/draw/map';

import { drawn } from '../support/passenger';
import { loadUiFirst, renderUi } from '../support/ui';

const VENUE = { lat: -10.5, lng: -20.25 };
const ME: RegionOnMap = { id: 'me', name: null, point: { lat: -10.483887, lng: -20.242112 } };
const MARCOS: RegionOnMap = {
  id: 'marcos',
  name: 'Marcos',
  point: { lat: -10.501874, lng: -20.250257 },
  distanceKm: 2.1,
};
/** One cell further east: the circles overlap. */
const HELENA: RegionOnMap = {
  id: 'helena',
  name: 'Helena',
  point: { lat: -10.501874, lng: -20.245684 },
  distanceKm: 2.6,
};
const FAR: RegionOnMap = { ...HELENA, id: 'far', name: 'Paulo', point: { lat: -10.6, lng: -20.3 } };

loadUiFirst(() => renderUi(<PinMap start={null} onMove={() => undefined} />));
beforeEach(() => Object.assign(getEnv(), { mapsEnabled: true }));
afterEach(() => Object.assign(getEnv(), { mapsEnabled: false }));

describe('the geometry', () => {
  it('shows all places with room around them', () => {
    expect(viewOf([])).toEqual(COUNTRY);
    const view = viewOf([VENUE, FAR.point]);
    expect(view.latitude).toBeCloseTo(-10.55);
    expect(view.latitudeDelta).toBeCloseTo(0.15);
    // One place alone: near enough to read the names of the streets.
    expect(viewOf([VENUE]).latitudeDelta).toBeCloseTo(0.014);
  });

  it('draws a region at 250 m, but never smaller than 52 dp', () => {
    expect(regionRadius(1, 52)).toBe(250);
    expect(regionRadius(100, 52)).toBe(2600);
    expect(metresPerDp({ ...COUNTRY, latitudeDelta: 1 }, 1000)).toBeCloseTo(111.2, 1);
  });

  it('puts the name at the southern edge of the region', () => {
    const edge = below(VENUE, 250);
    expect(edge.lng).toBe(VENUE.lng);
    expect(edge.lat).toBeLessThan(VENUE.lat);
    expect(distanceBetween(VENUE, edge)).toBeCloseTo(250, 0);
  });

  it('finds everybody under a finger', () => {
    const between = { lat: MARCOS.point.lat, lng: -20.2479 };
    expect(touched(between, [MARCOS, HELENA, FAR], 260)).toEqual([MARCOS, HELENA]);
    expect(touched(FAR.point, [MARCOS, HELENA], 250)).toEqual([]);
  });
});

const map = () => drawn('GoogleMap')[0]?.props as Record<string, (event: object) => void>;
const point = ({ latitude, longitude }: { latitude: number; longitude: number }) => ({
  lat: latitude,
  lng: longitude,
});

describe('the map of regions', () => {
  const onSelect = jest.fn();
  const show = (selected: string | null = null) =>
    renderUi(
      <RegionMap
        regions={[ME, MARCOS, HELENA]}
        venue={{ name: 'Igreja Exemplo', point: VENUE, figure: 'culto' }}
        selected={selected}
        onSelect={onSelect}
      />,
    );

  it('draws people as circles and names, never a mark at the centre', async () => {
    await show();
    expect(map()).toMatchObject({ provider: 'google', poiClickEnabled: false });
    const circles = drawn('MapCircle').map(({ props }) => props);
    expect(circles.map(({ center }) => point(center as never))).toEqual(
      [ME, MARCOS, HELENA].map((region) => region.point),
    );
    const radius = Number(circles[0]?.radius);
    expect(radius).toBeGreaterThanOrEqual(250);
    const markers = drawn('MapMarker').map(({ props }) => props);
    // The event is the only place with a mark on it. A name starts where the circle ends.
    expect(markers).toHaveLength(4);
    expect(point(markers[3]?.coordinate as never)).toEqual(VENUE);
    for (const [index, region] of [ME, MARCOS, HELENA].entries()) {
      const at = point(markers[index]?.coordinate as never);
      expect(distanceBetween(at, region.point)).toBeGreaterThanOrEqual(249);
      expect(markers[index]).toMatchObject({ anchor: { x: 0.5, y: 0 } });
    }
    expect(markers.map(({ accessibilityLabel }) => accessibilityLabel)).toEqual([
      'Sua região',
      'Marcos, região a cerca de 2 quilômetros de você',
      'Helena, região a cerca de 3 quilômetros de você',
      'Igreja Exemplo',
    ]);
  });

  it('keeps a region 52 dp wide when the map shows a whole city', async () => {
    await show();
    await act(async () =>
      map().onRegionChangeComplete?.({
        latitude: -10.5,
        longitude: -20.25,
        latitudeDelta: 0.5,
        longitudeDelta: 0.5,
      }),
    );
    const metres = metresPerDp({ ...COUNTRY, latitudeDelta: 0.5 }, 480);
    expect(drawn('MapCircle')[0]?.props.radius).toBeCloseTo(26 * metres, 0);
  });

  it('says who was touched, on the circle or on the name', async () => {
    await show();
    const touch = (at: { lat: number; lng: number }) =>
      act(async () =>
        map().onPress?.({
          nativeEvent: { coordinate: { latitude: at.lat, longitude: at.lng } },
        }),
      );
    // From further away the regions grow into each other.
    await act(async () =>
      map().onRegionChangeComplete?.({
        latitude: -10.5,
        longitude: -20.25,
        latitudeDelta: 0.06,
        longitudeDelta: 0.06,
      }),
    );
    await touch({ lat: MARCOS.point.lat, lng: -20.2479 });
    expect(onSelect).toHaveBeenLastCalledWith(['marcos', 'helena']);
    onSelect.mockClear();
    // My own region is nobody to choose, and the empty map is nothing.
    await touch(ME.point);
    await touch(FAR.point);
    expect(onSelect).not.toHaveBeenCalled();
    // The map hears of a touched name as well, at a place inside other regions.
    await act(async () =>
      map().onPress?.({
        nativeEvent: {
          action: 'marker-press',
          coordinate: { latitude: HELENA.point.lat, longitude: HELENA.point.lng },
        },
      }),
    );
    expect(onSelect).not.toHaveBeenCalled();
    const marcos = drawn('MapMarker')[1]?.props as { onPress: () => void };
    await act(async () => marcos.onPress());
    expect(onSelect).toHaveBeenLastCalledWith(['marcos']);
    expect(drawn('MapMarker')[0]?.props).not.toHaveProperty('onPress');
  });

  it('draws the chosen one stronger', async () => {
    await show('helena');
    const [me, marcos, helena] = drawn('MapCircle').map(({ props }) => Number(props.strokeWidth));
    expect(me).toBe(marcos);
    expect(helena).toBeGreaterThan(marcos ?? 0);
  });

  it('lists the regions where there is no map', async () => {
    Object.assign(getEnv(), { mapsEnabled: false });
    await show();
    expect(drawn('GoogleMap')).toEqual([]);
    await userEvent.press(screen.getByRole('button', { name: /^Marcos, região/ }));
    expect(onSelect).toHaveBeenLastCalledWith(['marcos']);
  });
});

describe('the map with the pin', () => {
  const onMove = jest.fn();
  const rest = (latitudeDelta: number) =>
    act(async () =>
      map().onRegionChangeComplete?.({ latitude: -10.5, longitude: -20.25, latitudeDelta }),
    );

  it('gives the place under the pin, and whether it is near enough', async () => {
    await renderUi(<PinMap start={VENUE} onMove={onMove} />);
    expect(map()).toMatchObject({ initialRegion: { latitude: -10.5, latitudeDelta: 0.014 } });
    await rest(0.01);
    expect(onMove).toHaveBeenLastCalledWith(VENUE, true);
    await rest(2);
    expect(onMove).toHaveBeenLastCalledWith(VENUE, false);
  });

  it('starts with the country when nothing is known, and says when there is no map', async () => {
    const { rerender } = await renderUi(<PinMap start={null} onMove={onMove} />);
    expect(map()).toMatchObject({ initialRegion: COUNTRY });
    expect(rerender).toBeDefined();
    Object.assign(getEnv(), { mapsEnabled: false });
    await renderUi(<PinMap start={null} onMove={onMove} />);
    expect(screen.getAllByText(/mapa/i).length).toBeGreaterThan(0);
  });
});

describe('the map of the meeting point', () => {
  it('has one pin at the exact place, with its name below, and stays still', async () => {
    await renderUi(<MeetingMap point={VENUE} label="Ponto de encontro" />);
    expect(map()).toMatchObject({
      scrollEnabled: false,
      zoomEnabled: false,
      region: { latitude: VENUE.lat, longitude: VENUE.lng },
    });
    const markers = drawn('MapMarker').map(({ props }) => props);
    expect(markers.map(({ coordinate }) => point(coordinate as never))).toEqual([VENUE, VENUE]);
    expect(markers.map(({ anchor }) => anchor)).toEqual([
      { x: 0.5, y: 1 },
      { x: 0.5, y: 0 },
    ]);
    expect(markers[0]).toMatchObject({ accessibilityLabel: 'Ponto de encontro' });
    expect(drawn('MapCircle')).toEqual([]);
  });

  it('says when there is no map', async () => {
    Object.assign(getEnv(), { mapsEnabled: false });
    await renderUi(<MeetingMap point={VENUE} label="Ponto de encontro" />);
    expect(drawn('GoogleMap')).toEqual([]);
    expect(screen.getByText(/mapa/i)).toBeOnTheScreen();
  });

  it('is used for confirmed passengers only, on the page of my offer', () => {
    const src = path.resolve(__dirname, '../../src');
    const using = (text: string) =>
      (fs.readdirSync(src, { recursive: true }) as string[])
        .filter((file) => /^(features|lib)\/.*\.tsx?$/.test(file) && !file.includes('gallery'))
        .filter((file) => fs.readFileSync(path.join(src, file), 'utf8').includes(text));
    expect(using('MeetingMap')).toEqual(['features/rides/passenger-contact.tsx']);
    expect(using("from './passenger-contact'")).toEqual(['features/rides/manage-offer-screen.tsx']);
  });
});
