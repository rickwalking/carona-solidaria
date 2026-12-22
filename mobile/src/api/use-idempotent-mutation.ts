import { useMutation, type UseMutationOptions } from '@tanstack/react-query';
import { uuid } from 'expo';
import { useCallback, useRef } from 'react';

import { IDEMPOTENCY_HEADER } from './client';
import { ApiProblem, NetworkError } from './problem';

interface Intent<TVariables> {
  key: string;
  fingerprint: string;
  variables: TVariables;
}

type Options<TData, TVariables> = Omit<
  UseMutationOptions<TData, Error, Intent<TVariables>>,
  'mutationFn' | 'onMutate' | 'onSuccess' | 'onError' | 'onSettled'
>;

/** The server may have processed the request, so repeating it needs the same key. */
export function isOutcomeUnknown(error: unknown): boolean {
  if (!(error instanceof ApiProblem)) return error instanceof NetworkError;
  // Below 300: it was accepted, but the answer could not be read. 429: this try was refused, but
  // one before it may have arrived while its answer was lost.
  return [408, 429].includes(error.status) || error.status < 300 || error.status >= 500;
}

/**
 * `useMutation` for API writes. One user intent gets one `Idempotency-Key`: a double tap
 * joins the request in flight, and trying again after a lost answer reuses the key. A
 * definitive answer, or different variables, starts a new intent.
 *
 * `send` receives the variables and the request options to pass to the generated function.
 */
export function useIdempotentMutation<TData, TVariables = void>(
  send: (variables: TVariables, request: RequestInit) => Promise<TData>,
  options: Options<TData, TVariables> = {},
) {
  const { mutateAsync, ...mutation } = useMutation<TData, Error, Intent<TVariables>>({
    ...options,
    mutationFn: ({ key, variables }) => send(variables, { headers: { [IDEMPOTENCY_HEADER]: key } }),
  });
  const intent = useRef<Intent<TVariables> | null>(null);
  const inFlight = useRef<{ fingerprint: string; result: Promise<TData> } | null>(null);

  const submit = useCallback(
    (variables: TVariables): Promise<TData> => {
      const fingerprint = JSON.stringify(variables) ?? '';
      if (inFlight.current?.fingerprint === fingerprint) return inFlight.current.result;
      if (intent.current?.fingerprint !== fingerprint) {
        intent.current = { key: uuid.v4(), fingerprint, variables };
      }
      const sent = intent.current;
      const result = mutateAsync(sent).then(
        (data) => {
          if (intent.current === sent) intent.current = null;
          return data;
        },
        (error: unknown) => {
          if (intent.current === sent && !isOutcomeUnknown(error)) intent.current = null;
          throw error;
        },
      );
      const flight = { fingerprint, result };
      inFlight.current = flight;
      const settle = () => {
        if (inFlight.current === flight) inFlight.current = null;
      };
      result.then(settle, settle);
      return result;
    },
    [mutateAsync],
  );

  return {
    submit,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    error: mutation.error,
    data: mutation.data,
    reset: mutation.reset,
  };
}
