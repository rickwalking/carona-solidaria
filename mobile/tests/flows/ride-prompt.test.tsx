import { act, screen, userEvent } from '@testing-library/react-native';

import { getEnv } from '@/lib/config/env';

import {
  asPassenger,
  button,
  heading,
  nearby,
  nearbyRequest,
  open,
  press,
  settle,
  WORSHIP,
} from '../support/passenger';
import { booking, id, offer, request, ridesFor } from '../support/rides';
import { problem } from '../support/server';

const phone = asPassenger();
const S_81 = 'Quer ser avisado quando alguém responder?';
const MARCOS = nearby(60);
const JOSE = nearbyRequest(61);
const ASKED = booking({ id: id(82), role: 'driver', status: 'pending' });
const MINE = offer({ bookings: [ASKED], seats_total: 4 });
const INVITED = booking({ id: id(81), status: 'pending', initiated_by: 'driver' });

/** What a passenger and a driver can do: where, which button, and the call behind it. */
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
  [
    'an offer',
    `/offer/new?event=${WORSHIP.id}`,
    'Oferecer carona',
    '/api/v1/events/:id/offers',
    MINE,
  ],
  [
    'an accepted seat request',
    `/offer/${MINE.id}/manage`,
    'Aceitar: Marcos',
    '/api/v1/bookings/:id/accept',
    { ...ASKED, status: 'accepted' },
  ],
  [
    'an invitation',
    `/request/${JOSE.id}/invite?event=${WORSHIP.id}`,
    'Convidar para minha carona',
    '/api/v1/requests/:id/invite',
    { ...ASKED, initiated_by: 'driver' },
  ],
] as const;

/** What I have before the action. */
const before = (page: string, action: string) => {
  phone.api.requests = [JOSE];
  if (action === 'Aceitar') return;
  const drives = /manage|invite/.test(page);
  phone.api.rides = drives ? [ridesFor(WORSHIP, { offers: [MINE] })] : [];
};
const fillIn = async (action: string) => {
  await button(action);
  if (action === 'Oferecer carona') {
    await userEvent.type(screen.getByLabelText('Carro (modelo e cor)'), 'Gol');
  }
};

beforeEach(() => {
  Object.assign(getEnv(), { eas: { projectId: 'project' } });
  phone.api.offers = [MARCOS];
  phone.api.bookings = [INVITED];
  phone.api.rides = [ridesFor(WORSHIP, { bookings: [INVITED] })];
});
afterEach(() => delete getEnv().eas);

it.each(ACTIONS)('explains notifications after %s', async (_what, page, action, path, answer) => {
  before(page, action);
  phone.api.on('post', path, () => answer);
  await open(page);
  await fillIn(action);
  expect(screen.queryByText(S_81)).toBeNull();
  await press(action);
  expect(await heading(S_81)).toBeOnTheScreen();
  await press('Agora não');
  await act(async () => undefined);
  expect(screen.queryByText(S_81)).toBeNull();
});

it.each(ACTIONS)('does not after %s that was refused', async (_what, page, action, path) => {
  before(page, action);
  phone.api.on('post', path, () => problem(500));
  await open(page);
  await fillIn(action);
  await press(action);
  await screen.findByText(/^Algo deu errado do nosso lado/);
  await settle();
  expect(screen.queryByText(S_81)).toBeNull();
});
