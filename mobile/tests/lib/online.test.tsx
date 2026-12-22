import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import { QueryClientProvider, useMutation } from '@tanstack/react-query';
import { act, render, screen, userEvent } from '@testing-library/react-native';

import { queryClient } from '@/lib/query/client';
import { oldestUpdate, useQueryEnvironment } from '@/lib/query/online';
import { OfflineMessage, OnlineLineAction, OnlineSignpost } from '@/ui';

import { loadUiFirst } from '../support/ui';

const connection = (isConnected: boolean) =>
  act(async () => {
    const listener = jest.mocked(NetInfo.addEventListener).mock.lastCall?.[0];
    listener?.({ isConnected } as NetInfoState);
  });

const send = jest.fn(async () => undefined);
const LOADED = new Date('2027-01-10T14:32:00-03:00').getTime();

function Rides({ loadedAt }: { loadedAt: number[] }) {
  useQueryEnvironment();
  const { mutate } = useMutation({ mutationFn: send });
  return (
    <>
      <OfflineMessage
        updatedAt={oldestUpdate(loadedAt.map((dataUpdatedAt) => ({ dataUpdatedAt })))}
      />
      <OnlineSignpost label="Enviar" onPress={() => mutate()} />
      <OnlineLineAction label="Cancelar" onPress={() => mutate()} />
    </>
  );
}

const open = (loadedAt: number[]) =>
  render(
    <QueryClientProvider client={queryClient}>
      <Rides loadedAt={loadedAt} />
    </QueryClientProvider>,
  );

loadUiFirst(() => open([LOADED]));

it('shows cached rides offline with their time, and stops every action', async () => {
  await open([LOADED + 60_000, LOADED, 0]);
  expect(screen.queryByRole('alert')).toBeNull();
  await connection(false);
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Sem conexão. Mostrando informações de 14h32.',
  );
  const button = screen.getByRole('button', { name: 'Enviar' });
  expect(button).toBeDisabled();
  expect(button).toHaveProp('accessibilityHint', 'Conecte-se à internet para continuar.');
  expect(
    screen.getByText('Conecte-se à internet para continuar.', { includeHiddenElements: true }),
  ).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull();
  await userEvent.press(button);
  expect(send).not.toHaveBeenCalled();

  await connection(true);
  expect(screen.queryByRole('alert')).toBeNull();
  // Nothing was waiting for the connection.
  expect(send).not.toHaveBeenCalled();
  await userEvent.press(screen.getByRole('button', { name: 'Enviar' }));
  expect(send).toHaveBeenCalledTimes(1);
});

it('says so when there is nothing to show', async () => {
  await open([0]);
  await connection(false);
  expect(screen.getByRole('alert')).toHaveTextContent(/^Sem conexão com a internet/);
});

it('never keeps a mutation for later', async () => {
  await open([]);
  await connection(false);
  const failing = jest.fn(async () => {
    throw new Error('offline');
  });
  const mutation = queryClient.getMutationCache().build(queryClient, { mutationFn: failing });
  await expect(mutation.execute(undefined)).rejects.toThrow('offline');
  await connection(true);
  expect(failing).toHaveBeenCalledTimes(1);
  expect(mutation.state.isPaused).toBe(false);
});

it('does not call another company to test the connection', () => {
  jest.isolateModules(() => {
    const info = jest.requireMock<typeof NetInfo>('@react-native-community/netinfo');
    const configure = jest.mocked(info.configure);
    jest.requireActual('@/lib/query/online');
    expect(configure.mock.lastCall?.[0]?.reachabilityShouldRun?.()).toBe(false);
  });
});
