import { screen, userEvent, waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { Linking } from 'react-native';

import { getEnv } from '@/lib/config/env';

import {
  AREA,
  asPassenger,
  button,
  drawn,
  EXACT,
  expectRoomForLargeText,
  heading,
  held,
  moveMapTo,
  online,
  open,
  press,
  settle,
} from '../support/passenger';
import { problem } from '../support/server';

const phone = asPassenger();
const LIMIT = 'Você já mudou sua região 3 vezes hoje. Tente de novo amanhã.';

const permission = (answer: object) =>
  ({ granted: true, canAskAgain: true, ...answer }) as Location.LocationPermissionResponse;
const known = jest.mocked(Location.getForegroundPermissionsAsync);
const ask = jest.mocked(Location.requestForegroundPermissionsAsync);
const find = jest.mocked(Location.getCurrentPositionAsync);
const found = (point: typeof EXACT) =>
  ({ coords: { latitude: point.lat, longitude: point.lng } }) as Location.LocationObject;

beforeEach(async () => {
  Object.assign(getEnv(), { mapsEnabled: true });
  phone.api.area = null;
  phone.api.on('put', '/api/v1/me/location', () => {
    phone.api.area = AREA;
    phone.api.changesLeft = 2;
    return { area_point: AREA, changes_left_today: 2 };
  });
});
afterEach(() => Object.assign(getEnv(), { mapsEnabled: false }));

it('explains first, then asks the phone once, shows the region and saves the place', async () => {
  known.mockResolvedValueOnce(permission({ granted: false }));
  find.mockResolvedValueOnce(found(EXACT));
  await open('/home-area');
  await press('Usar minha localização atual');
  expect(await screen.findByText(/^Para achar caronas perto de você/)).toBeOnTheScreen();
  expect(ask).not.toHaveBeenCalled();
  await press('Continuar');
  await press('Confirmar este lugar');
  expect(ask).toHaveBeenCalledTimes(1);
  expect(find).toHaveBeenCalledTimes(1);

  // Only the region is drawn, and nothing was sent yet.
  expect(await heading('É assim que os outros vão ver')).toBeOnTheScreen();
  const circles = drawn('MapCircle').map(({ props }) => props.center);
  expect(circles).toEqual([{ latitude: AREA.lat, longitude: AREA.lng }]);
  expect(JSON.stringify(screen.toJSON())).not.toContain(String(EXACT.lat));
  expect(phone.api.calls).toEqual([]);

  await press('Salvar minha região');
  expect(
    await screen.findByText('Região salva. Você pode mudar mais 2 vezes hoje.'),
  ).toBeOnTheScreen();
  expect(phone.api.calls).toMatchObject([{ method: 'put', body: { point: EXACT } }]);
  await press('Pronto');
  expect(await heading('Perfil')).toBeOnTheScreen();
});

it('opens from the profile, and goes back to it', async () => {
  phone.api.area = AREA;
  await open('/profile');
  await press(/^Sua região/);
  expect(await screen.findByText(/^Sua região já está definida/)).toBeOnTheScreen();
  await press('Voltar');
  expect(await heading('Perfil')).toBeOnTheScreen();
});

it('does not explain again once the phone allows it', async () => {
  await open('/home-area');
  await press('Usar minha localização atual');
  expect(await button('Confirmar este lugar')).toBeEnabled();
  expect(screen.queryByText(/^Para achar caronas perto de você/)).toBeNull();
});

it('says that a rough position needs a look at the map', async () => {
  ask.mockResolvedValueOnce(permission({ ios: { accuracy: 'reduced' } }));
  await open('/home-area');
  await press('Usar minha localização atual');
  expect(await screen.findByText(/^A localização aproximada pode ficar/)).toBeOnTheScreen();
});

it('takes a place on the map, only once the map was moved near enough', async () => {
  phone.api.area = AREA;
  await open('/home-area');
  await screen.findByText(/^Sua região já está definida\. Você pode mudar mais 3 vezes/);
  await press('Escolher no mapa');
  const confirm = await button('Confirmar este lugar');
  // It starts at the centre of my region, which is nobody's address.
  expect(confirm).toBeDisabled();
  await moveMapTo(AREA);
  expect(confirm).toBeDisabled();
  await moveMapTo(EXACT, 3);
  expect(confirm).toBeDisabled();
  await moveMapTo(EXACT);
  expect(confirm).toBeEnabled();
  await userEvent.press(confirm);
  await press('Salvar minha região');
  await screen.findByText(/^Região salva/);
  expect(phone.api.calls).toMatchObject([{ body: { point: EXACT } }]);
  expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
});

it.each([
  ['the answer is no', true, false],
  ['the phone will not ask again', false, true],
])('falls back to the map when %s', async (_name, canAskAgain, hasSettings) => {
  const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
  ask.mockResolvedValueOnce(permission({ granted: false, canAskAgain }));
  await open('/home-area');
  await press('Usar minha localização atual');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'O app não tem permissão para usar sua localização. Escolha no mapa.',
  );
  if (hasSettings) {
    await press('Permitir localização nos Ajustes');
    expect(settings).toHaveBeenCalledTimes(1);
    // Allowed there: the same screen finds the phone now.
    await press('Usar minha localização atual');
    expect(await button('Confirmar este lugar')).toBeEnabled();
    return;
  }
  await press('Escolher no mapa');
  expect(await button('Confirmar este lugar')).toBeDisabled();
});

it('changes from the reason to the map inside one overlay', async () => {
  known.mockResolvedValueOnce(permission({ granted: false }));
  const search = held();
  find.mockImplementationOnce(async () => {
    await search.wait;
    return found(EXACT);
  });
  await open('/home-area');
  await press('Usar minha localização atual');
  await press('Continuar');
  // An iPhone would not show a second overlay while the first one goes away.
  expect(drawn('Modal')).toHaveLength(1);
  expect(await button('Continuar')).toBeDisabled();
  await press('Escolher no mapa');
  expect(drawn('Modal')).toHaveLength(1);
  await search.release();
  expect(await button('Confirmar este lugar')).toBeDisabled();
});

it('opens nothing when the phone answers after the member went back', async () => {
  known.mockResolvedValueOnce(permission({ granted: false }));
  const search = held();
  find.mockImplementationOnce(async () => {
    await search.wait;
    return found(EXACT);
  });
  await open('/home-area');
  await press('Usar minha localização atual');
  await press('Continuar');
  await waitFor(() => expect(find).toHaveBeenCalled());
  await userEvent.press(screen.getAllByRole('button', { name: 'Voltar' }).at(-1) as never);
  expect(drawn('Modal')).toEqual([]);
  await search.release();
  await settle();
  expect(drawn('Modal')).toEqual([]);
  expect(screen.getByRole('button', { name: 'Usar minha localização atual' })).toBeEnabled();
});

it('falls back to the map when the phone does not find itself', async () => {
  const search = held();
  find.mockImplementationOnce(async () => {
    await search.wait;
    throw new Error('no fix');
  });
  await open('/home-area');
  await press('Usar minha localização atual');
  const waiting = await screen.findByText('Procurando sua localização.', {
    includeHiddenElements: true,
  });
  expect(waiting).toBeOnTheScreen();
  await search.release();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Não conseguimos achar sua localização. Escolha no mapa.',
  );
});

async function chooseAndSave() {
  await press('Escolher no mapa');
  await screen.findByRole('button', { name: 'Confirmar este lugar' });
  await moveMapTo(EXACT);
  await press('Confirmar este lugar');
  await press('Salvar minha região');
}

it('keeps the old region at the fourth change in a day', async () => {
  phone.api.area = { lat: -10.501874, lng: -20.250257 };
  phone.api.on('put', '/api/v1/me/location', () => problem(429, 'location-change-limit'));
  await open(`/home-area`);
  await screen.findByText(/^Sua região já está definida/);
  await chooseAndSave();
  expect(
    (await screen.findAllByText(LIMIT, { includeHiddenElements: true })).length,
  ).toBeGreaterThan(0);
  expect(await button('Salvar minha região')).toBeDisabled();
  expect(screen.queryByText(/^Região salva/)).toBeNull();
  await press('Voltar');
  await screen.unmount();
  // The searches still start from the old one.
  await open('/event/00000000-0000-4000-8000-000000000001');
  await waitFor(() => expect(phone.api.searches.length).toBeGreaterThan(0));
  expect(phone.api.searches.at(-1)).toBe('?lat=-10.501874&lng=-20.250257');
});

it('offers no change on a day that has none left', async () => {
  Object.assign(phone.api, { area: AREA, changesLeft: 0 });
  await open('/home-area');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Usar minha localização atual' })).toBeDisabled(),
  );
  expect(screen.getByText(LIMIT, { includeHiddenElements: true })).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Escolher no mapa' })).toBeNull();
});

it('repeats the same change after a lost answer', async () => {
  phone.api.on('put', '/api/v1/me/location', () =>
    phone.api.calls.length === 1 ? Response.error() : { area_point: AREA, changes_left_today: 2 },
  );
  await open('/home-area');
  await chooseAndSave();
  expect(await screen.findByRole('alert')).toBeOnTheScreen();
  await press('Salvar minha região');
  expect(await screen.findByText(/^Região salva/)).toBeOnTheScreen();
  const [first, second] = phone.api.calls;
  expect(first?.key).toBeTruthy();
  expect(second).toEqual(first);
});

it('sends nothing without a connection', async () => {
  await open('/home-area');
  await press('Escolher no mapa');
  await moveMapTo(EXACT);
  await press('Confirmar este lugar');
  await online(false);
  expect(await button('Salvar minha região')).toBeDisabled();
  await press('Escolher outro lugar');
  expect(await button('Usar minha localização atual')).toBeOnTheScreen();
});

it.each([390, 320])('has room for large text on a %i dp screen', async (width) => {
  Object.assign(getEnv(), { mapsEnabled: false });
  phone.api.area = AREA;
  await open('/home-area');
  await screen.findByText(/^Sua região já está definida/);
  await expectRoomForLargeText(width);
  await press('Escolher no mapa');
  await expectRoomForLargeText(width);
});
