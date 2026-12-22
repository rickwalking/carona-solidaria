import { onlineManager } from '@tanstack/react-query';
import { act, screen, userEvent } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { http, HttpResponse } from 'msw';

import type { EventRides } from '@/api/generated/model';

import { booking, event, offer, request, ridesFor } from '../support/rides';
import { problem, server, url } from '../support/server';
import { signedInAs } from '../support/session';
import { loadUiFirst } from '../support/ui';

// Whole flows, measured for coverage on a busy machine.
jest.setTimeout(30_000);
loadUiFirst(() => renderRouter('./app', { initialUrl: '/' }));

const user = userEvent.setup();
const heading = (name: string) => screen.findByRole('header', { name });
const press = (name: string) => user.press(screen.getByRole('button', { name }));

const [first, second] = [event(1, '2027-01-10'), event(2, '2027-01-17')];
const rides = (...items: EventRides[]) =>
  server.use(
    http.get(url('/api/v1/me/rides'), () => HttpResponse.json({ items, next_cursor: null })),
  );

async function open(): Promise<void> {
  await signedInAs('approved');
  await renderRouter('./app', { initialUrl: '/settings/delete-account' });
  await heading('Excluir minha conta');
}

it('says what happens, with the number of rides, before and at the second step', async () => {
  rides(
    ridesFor(first, {
      offers: [offer(), offer({ id: 'x', status: 'cancelled' })],
      bookings: [booking({ status: 'declined' })],
    }),
    ridesFor(second, { bookings: [booking()] }),
  );
  await open();
  expect(
    await screen.findByText(
      'Suas 2 caronas marcadas serão canceladas e as outras pessoas serão avisadas.',
    ),
  ).toBeOnTheScreen();
  expect(screen.getByText(/^Sua conta é excluída agora.*até 30 dias\.$/)).toBeOnTheScreen();
  expect(screen.getByText(/^Se mudar de ideia/)).toBeOnTheScreen();
  expect(screen.queryByText(/ainda sem resposta/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Excluir minha conta' })).toBeNull();

  await press('Continuar');
  expect(screen.getByRole('alert')).toHaveTextContent(/^Sua conta é excluída agora/);
  expect(screen.getByText(/^Se mudar de ideia/)).toBeOnTheScreen();
});

it.each([
  [[ridesFor(first, { offers: [offer({ status: 'full' })] })], /^Sua carona marcada será/, false],
  [[ridesFor(first, { requests: [request()] })], /^Você não tem caronas marcadas/, true],
  [[ridesFor(first, { bookings: [booking({ status: 'pending' })] })], /^Você não tem/, true],
  [[], /^Você não tem caronas marcadas/, false],
])('counts the rides (%#)', async (items, text, unanswered) => {
  rides(...items);
  await open();
  expect(await screen.findByText(text)).toBeOnTheScreen();
  expect(screen.queryAllByText(/ainda sem resposta/)).toHaveLength(unanswered ? 1 : 0);
});

it('still says that rides are cancelled when they cannot be counted', async () => {
  server.use(http.get(url('/api/v1/me/rides'), () => problem(403, 'consent-required')));
  await open();
  expect(screen.getByText(/^Suas caronas marcadas serão canceladas/)).toBeOnTheScreen();
});

it('deletes once, signs out and says so at sign-in', async () => {
  const deleted = jest.fn(() => new HttpResponse(null, { status: 204 }));
  server.use(http.delete(url('/api/v1/me'), deleted));
  await open();
  await press('Continuar');
  expect(deleted).not.toHaveBeenCalled();
  await press('Excluir minha conta');
  await heading('Carona Solidária');
  expect(deleted).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alert')).toHaveTextContent('Sua conta foi excluída.');
});

it('tries again with the same key after a lost answer', async () => {
  const keys: (string | null)[] = [];
  let answer = () => HttpResponse.error();
  server.use(
    http.delete(url('/api/v1/me'), ({ request: sent }) => {
      keys.push(sent.headers.get('Idempotency-Key'));
      return answer();
    }),
  );
  await open();
  await press('Continuar');
  await press('Excluir minha conta');
  expect(await screen.findByText(/^Sem conexão com a internet/)).toBeOnTheScreen();
  answer = () => new HttpResponse(null, { status: 204 });
  await press('Excluir minha conta');
  await heading('Carona Solidária');
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
});

it('cannot delete without a connection', async () => {
  await open();
  await press('Continuar');
  await act(async () => onlineManager.setOnline(false));
  expect(screen.getByRole('button', { name: 'Excluir minha conta' })).toBeDisabled();
  expect(screen.getByText('Conecte-se à internet para continuar.')).toBeOnTheScreen();
});
