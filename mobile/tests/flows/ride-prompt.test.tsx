import { act, screen } from '@testing-library/react-native';

import { getEnv } from '@/lib/config/env';

import {
  asPassenger,
  button,
  heading,
  nearby,
  open,
  press,
  settle,
  WORSHIP,
} from '../support/passenger';
import { booking, id, request, ridesFor } from '../support/rides';
import { problem } from '../support/server';

const phone = asPassenger();
const S_81 = 'Quer ser avisado quando alguém responder?';
const MARCOS = nearby(60);
const INVITED = booking({ id: id(81), status: 'pending', initiated_by: 'driver' });

/** The three things a passenger can do: where, which button, and the call behind it. */
const ACTIONS = [
  [
    'a seat request',
    `/offer/${MARCOS.id}/book?event=${WORSHIP.id}`,
    'Enviar pedido',
    '/api/v1/offers/:id/bookings',
    booking({ id: id(80), status: 'pending' }),
  ],
  [
    'a ride request',
    `/request/new?event=${WORSHIP.id}`,
    'Pedir carona',
    '/api/v1/events/:id/requests',
    request({ id: id(70) }),
  ],
  [
    'an accepted invitation',
    `/booking/${INVITED.id}`,
    'Aceitar',
    '/api/v1/bookings/:id/accept',
    { ...INVITED, status: 'accepted' },
  ],
] as const;

beforeEach(() => {
  Object.assign(getEnv(), { eas: { projectId: 'project' } });
  phone.api.offers = [MARCOS];
  phone.api.bookings = [INVITED];
  phone.api.rides = [ridesFor(WORSHIP, { bookings: [INVITED] })];
});
afterEach(() => delete getEnv().eas);

it.each(ACTIONS)('explains notifications after %s', async (_what, page, action, path, answer) => {
  if (action !== 'Aceitar') phone.api.rides = [];
  phone.api.on('post', path, () => answer);
  await open(page);
  await button(action);
  expect(screen.queryByText(S_81)).toBeNull();
  await press(action);
  expect(await heading(S_81)).toBeOnTheScreen();
  await press('Agora não');
  await act(async () => undefined);
  expect(screen.queryByText(S_81)).toBeNull();
});

it.each(ACTIONS)('does not after %s that was refused', async (_what, page, action, path) => {
  if (action !== 'Aceitar') phone.api.rides = [];
  phone.api.on('post', path, () => problem(500));
  await open(page);
  await press(action);
  await screen.findByText(/^Algo deu errado do nosso lado/);
  await settle();
  expect(screen.queryByText(S_81)).toBeNull();
});
