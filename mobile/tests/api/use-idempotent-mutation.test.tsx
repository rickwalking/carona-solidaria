import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { ApiProblem, NetworkError } from '@/api/problem';
import { queryClient } from '@/lib/query/client';
import { useIdempotentMutation } from '@/api/use-idempotent-mutation';

type Send = (seats: number, request: RequestInit) => Promise<string>;

async function setup(send: jest.MockedFunction<Send>, retry: number | false = false) {
  const client = new QueryClient({ defaultOptions: { mutations: { gcTime: Infinity } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = await renderHook(() => useIdempotentMutation(send, { retry, retryDelay: 0 }), {
    wrapper,
  });
  const submit = async (...seats: number[]) => {
    let results: PromiseSettledResult<string>[] = [];
    await act(async () => {
      results = await Promise.allSettled(seats.map((n) => result.current.submit(n)));
    });
    return results;
  };
  const keys = () =>
    send.mock.calls.map(([, request]) => new Headers(request.headers).get('Idempotency-Key'));
  return { submit, keys };
}

const mockSend = () => jest.fn<Promise<string>, Parameters<Send>>();

it('sends one request for a double tap', async () => {
  const send = mockSend().mockResolvedValue('ok');
  const { submit } = await setup(send);
  const results = await submit(2, 2);
  expect(results).toEqual([
    { status: 'fulfilled', value: 'ok' },
    { status: 'fulfilled', value: 'ok' },
  ]);
  expect(send).toHaveBeenCalledTimes(1);
});

it('reuses the key across automatic retries', async () => {
  const send = mockSend()
    .mockRejectedValueOnce(new NetworkError('timeout'))
    .mockResolvedValue('ok');
  const { submit, keys } = await setup(send, 1);
  await submit(1);
  expect(keys()).toHaveLength(2);
  expect(keys()[0]).toBe(keys()[1]);
});

it.each([
  new NetworkError('timeout'),
  new ApiProblem(408, 'unknown', undefined, undefined, []),
  new ApiProblem(201, 'unknown', undefined, undefined, []),
  new ApiProblem(502, 'unknown', undefined, undefined, []),
])('reuses the key when the user tries again after %s', async (error) => {
  const send = mockSend().mockRejectedValueOnce(error).mockResolvedValue('ok');
  const { submit, keys } = await setup(send);
  await submit(1);
  await submit(1);
  expect(keys()[0]).toBe(keys()[1]);
});

it('starts a new intent after success, a definitive refusal or other variables', async () => {
  const send = mockSend()
    .mockResolvedValueOnce('ok')
    .mockRejectedValueOnce(new ApiProblem(409, 'offer-full', undefined, undefined, []))
    .mockRejectedValueOnce(new NetworkError('timeout'))
    .mockResolvedValue('ok');
  const { submit, keys } = await setup(send);
  await submit(1);
  await submit(1);
  await submit(1);
  await submit(2);
  expect(new Set(keys()).size).toBe(4);
});

it('fails offline at once instead of sending the request later', async () => {
  onlineManager.setOnline(false);
  try {
    const send = jest.fn().mockRejectedValue(new NetworkError('unreachable'));
    const mutation = queryClient.getMutationCache().build(queryClient, { mutationFn: send });
    await expect(mutation.execute(undefined)).rejects.toBeInstanceOf(NetworkError);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    onlineManager.setOnline(true);
    queryClient.clear();
  }
});
