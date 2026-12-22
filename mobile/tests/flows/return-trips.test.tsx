import { screen, userEvent, within } from '@testing-library/react-native';

import type { Direction } from '@/api/generated/model';

import { asPassenger, button, heading, nearby, open, WORSHIP } from '../support/passenger';
import { booking, id, offer, ridesFor } from '../support/rides';

const phone = asPassenger();
const BACK = 'Saída para a volta: após o encontro';

/** Which way it is, and when each way leaves. */
const WAYS: [Direction, string, string, boolean][] = [
  ['to_event', 'Ida', 'Sai às 8h15', false],
  ['from_event', 'Volta', 'Após o encontro', false],
  ['round_trip', 'Ida e volta', 'Sai às 8h15', true],
];
const expectWayBack = (shown: boolean) =>
  expect(screen.queryAllByText(BACK)).toHaveLength(shown ? 1 : 0);

describe.each(WAYS)('%s', (direction, way, time, hasBoth) => {
  it('is clear on the offer of somebody else, and where I ask for a seat', async () => {
    phone.api.offers = [nearby(60, { direction })];
    await open(`/offer/${id(60)}?event=${WORSHIP.id}`);
    await heading('Marcos');
    expect(screen.getByText(way)).toBeOnTheScreen();
    expect(screen.getByText(time)).toBeOnTheScreen();
    expectWayBack(hasBoth);
    await userEvent.press(await button('Pedir lugar'));
    await button('Enviar pedido');
    expect(screen.getByRole('header', { name: `Marcos · ${time}` })).toBeOnTheScreen();
    expectWayBack(hasBoth);
  });

  it('is clear on my booking and on an invitation', async () => {
    phone.api.bookings = [booking({ direction })];
    await open(`/booking/${id(50)}`);
    expect(await screen.findByText(`${way} · ${time} · 1 adulto`)).toBeOnTheScreen();
    expectWayBack(hasBoth);
  });

  it('is clear on my offer, with the way of each passenger', async () => {
    const passenger = booking({
      role: 'driver',
      direction,
      counterpart: { first_name: 'Lúcia', tile: 9 },
    });
    phone.api.rides = [
      ridesFor(WORSHIP, { offers: [offer({ direction, bookings: [passenger] })] }),
    ];
    await open(`/offer/${id(51)}/manage`);
    expect(await screen.findByText(`${way} · ${time}`)).toBeOnTheScreen();
    expect(screen.getByText(way)).toBeOnTheScreen();
    expectWayBack(hasBoth);
  });
});

it('says nothing about the way back when I only ask for the way there', async () => {
  phone.api.offers = [nearby(60)];
  await open(`/offer/${id(60)}/book?event=${WORSHIP.id}`);
  await button('Enviar pedido');
  expectWayBack(true);
  await userEvent.press(screen.getByRole('radio', { name: /^Ida, / }));
  expectWayBack(false);
  await userEvent.press(screen.getByRole('radio', { name: /^Volta, / }));
  expectWayBack(true);
});

it('shows both ways in "Minhas caronas" when they are separate rides', async () => {
  phone.api.rides = [
    ridesFor(WORSHIP, {
      bookings: [
        booking(),
        booking({
          id: id(53),
          direction: 'from_event',
          departure_at: WORSHIP.ends_at,
          counterpart: { first_name: 'Ana', tile: 12 },
        }),
      ],
    }),
  ];
  await open('/my-rides');
  const there = await button('Você vai com Marcos, ida, Confirmada.');
  const back = await button('Você vai com Ana, volta, Confirmada.');
  expect(within(there).getByText('Ida')).toBeOnTheScreen();
  expect(within(back).getByText('Volta')).toBeOnTheScreen();
});
