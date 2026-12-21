import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { getGetConfigMockHandler } from '@/api/generated/endpoints/system/system.msw';
import { useGetConfig } from '@/api/generated/endpoints/system/system';
import { GetConfigResponse } from '@/api/generated/zod/system/system.zod';
import { ApiProblem } from '@/api/problem';
import { queryClient } from '@/lib/query/client';
import { http } from 'msw';

import { problem, server, url } from '../support/server';

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

afterEach(() => queryClient.clear());

it('reads the API through the generated hook, mock and schema', async () => {
  server.use(getGetConfigMockHandler());
  const { result } = await renderHook(() => useGetConfig(), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(GetConfigResponse.safeParse(result.current.data).success).toBe(true);
});

it('gives the generated hook our error type, without retrying an answer', async () => {
  let calls = 0;
  server.use(
    http.get(url('/api/v1/config'), () => {
      calls += 1;
      return problem(503, 'provider-unavailable');
    }),
  );
  const { result } = await renderHook(() => useGetConfig(), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error).toBeInstanceOf(ApiProblem);
  expect(calls).toBe(1);
});
