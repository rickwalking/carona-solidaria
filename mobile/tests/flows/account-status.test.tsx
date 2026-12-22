import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import { renderRouter } from 'expo-router/testing-library';
import * as Sharing from 'expo-sharing';
import { http, HttpResponse } from 'msw';
import { Linking } from 'react-native';

import { queryClient } from '@/lib/query/client';
import { resolveSession } from '@/lib/session/boot';
import { initialSessionState, useSessionStore } from '@/lib/session/store';

import { files } from '../support/files';
import {
  bearer,
  configHandler,
  consents,
  meHandler,
  memberBody,
  problem,
  server,
  url,
} from '../support/server';
import { signedInAs } from '../support/session';
import { readStep, settle } from '../support/time';
import { loadUiFirst } from '../support/ui';

// Whole flows, measured for coverage on a busy machine.
jest.setTimeout(30_000);
loadUiFirst(() => renderRouter('./app', { initialUrl: '/' }));

const user = userEvent.setup();
const open = () => renderRouter('./app', { initialUrl: '/' });
const heading = (name: string) => screen.findByRole('header', { name });
const press = (name: string) => user.press(screen.getByRole('button', { name }));
const noContent = () => new HttpResponse(null, { status: 204 });
const CONTACT = { support_contact: 'mailto:contato@example.org' };

afterEach(() => jest.restoreAllMocks());

describe('S-20, waiting for approval', () => {
  it('shows a text of the church and its contact', async () => {
    server.use(configHandler(CONTACT));
    await signedInAs('pending');
    await open();
    await heading('Cadastro enviado');
    expect(await screen.findByText('Texto 3')).toBeOnTheScreen();
    const openURL = jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no app'));
    await press('Falar com a coordenação');
    expect(openURL).toHaveBeenCalledWith('mailto:contato@example.org');
    // The phone has no mail app: the address itself helps.
    expect(await screen.findByText('contato@example.org')).toBeOnTheScreen();
  });

  it('does not open a contact that is not a safe link', async () => {
    server.use(configHandler({ support_contact: 'intent://x' }));
    await signedInAs('pending');
    await open();
    await heading('Cadastro enviado');
    expect(screen.queryByText('Falar com a coordenação')).toBeNull();
  });

  it('finds the approval when pulled down', async () => {
    await signedInAs('pending');
    await open();
    await heading('Cadastro enviado');
    server.use(meHandler('approved'));
    const [list] = screen.container.queryAll((node) => node.props.refreshControl !== undefined);
    const control = list?.props.refreshControl as { props: { onRefresh: () => void } };
    await act(async () => control.props.onRefresh());
    expect(await heading('Eventos')).toBeOnTheScreen();
  });

  it('signs out, and ends the session on the server', async () => {
    const revoked: unknown[] = [];
    server.use(
      http.post(url('/api/v1/auth/logout'), ({ request }) => {
        revoked.push(bearer(request));
        return noContent();
      }),
    );
    await signedInAs('pending');
    await open();
    await heading('Cadastro enviado');
    await press('Sair');
    await heading('Carona Solidária');
    expect(revoked).toEqual(['a']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('deletes the registration only after saying what happens', async () => {
    const deleted = jest.fn(noContent);
    server.use(http.delete(url('/api/v1/me'), deleted));
    await signedInAs('pending');
    await open();
    await heading('Cadastro enviado');
    await press('Excluir meu cadastro');
    await heading('Excluir minha conta');
    expect(screen.getByText(/^Sua conta é excluída agora/)).toBeOnTheScreen();
    // Only an approved member has rides.
    expect(screen.queryByText(/caronas/)).toBeNull();
    await press('Continuar');
    await press('Cancelar');
    await heading('Cadastro enviado');
    expect(deleted).not.toHaveBeenCalled();

    await press('Excluir meu cadastro');
    await heading('Excluir minha conta');
    await press('Continuar');
    await readStep();
    await press('Excluir minha conta');
    await heading('Carona Solidária');
    expect(deleted).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Sua conta foi excluída.');
  });
});

it('S-21 leads to the deletion too', async () => {
  await signedInAs('rejected');
  await open();
  await heading('Cadastro não aprovado');
  await press('Excluir meus dados');
  expect(await heading('Excluir minha conta')).toBeOnTheScreen();
  await press('Voltar');
  expect(await heading('Cadastro não aprovado')).toBeOnTheScreen();
});

it('S-21 says what to do, and nothing about how long data is kept', async () => {
  await signedInAs('rejected');
  await open();
  await heading('Cadastro não aprovado');
  expect(screen.getByRole('button', { name: 'Excluir meus dados' })).toBeOnTheScreen();
  expect(screen.queryByText('Texto 3')).toBeNull();
  expect(screen.queryByText(/\b(anos?|dias|apagad[oa]s?)\b/)).toBeNull();
});

describe('S-22, suspended', () => {
  it('by the coordination', async () => {
    await signedInAs('suspended', { suspension_reason: 'coordinator' });
    await open();
    await heading('Conta suspensa');
    expect(screen.getByText(/^Sua conta está suspensa pela coordenação/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Dar consentimento de novo' })).toBeNull();
  });

  it('by withdrawing the consent about the church, which can be given again', async () => {
    const versions: unknown[] = [];
    const suspended = (active: string[], version: string) =>
      meHandler('suspended', undefined, {
        suspension_reason: 'consent_withdrawn',
        consents: consents(active, version),
      });
    await signedInAs('suspended');
    server.use(
      suspended([], '1'),
      http.put(url('/api/v1/me/consents/church_membership'), async ({ request }) => {
        const { version } = (await request.json()) as { version: string };
        versions.push(version);
        // Between the two, the church published a new text.
        server.use(suspended(version === '2' ? ['church_membership'] : [], '2'));
        return version === '2'
          ? HttpResponse.json(consents(['church_membership'], '2')[3])
          : problem(422, 'consent-version-outdated');
      }),
    );
    await open();
    await heading('Conta suspensa');
    expect(screen.getByText(/porque você retirou o consentimento/)).toBeOnTheScreen();
    expect(await screen.findByText(/você informa que participa da Igreja Exemplo/)).toBeVisible();
    await press('Dar consentimento de novo');
    await waitFor(() => expect(versions).toEqual(['1']));
    expect(screen.queryByText(/^Algo deu errado/)).toBeNull();
    await press('Dar consentimento de novo');
    expect(await screen.findByText(/^Consentimento registrado/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Dar consentimento de novo' })).toBeNull();
    expect(versions).toEqual(['1', '2']);
  });
});

describe('S-22, the download of the own data', () => {
  const EXPORT = { profile: { name: 'Maria Silva' } };
  const DOWNLOAD = 'Baixar meus dados';
  const share = jest.mocked(Sharing.shareAsync);
  const exports = (answer: () => Response | Promise<Response>) =>
    server.use(http.get(url('/api/v1/me/export'), answer));

  /** An export that is asked for, and answers when the test says so. */
  async function startSlowExport(): Promise<() => Promise<void>> {
    let answer: () => void = () => undefined;
    const asked = jest.fn(async () => {
      await new Promise<void>((resolve) => (answer = resolve));
      return HttpResponse.json(EXPORT);
    });
    exports(asked);
    await openSuspended();
    await press(DOWNLOAD);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Preparando o arquivo' })).toBeBusy();
    return async () => {
      await act(async () => answer());
      await settle();
    };
  }

  async function openSuspended(): Promise<void> {
    server.use(configHandler(CONTACT));
    await signedInAs('suspended', { suspension_reason: 'coordinator' });
    await open();
    await heading('Conta suspensa');
  }

  const expectNothingShared = () => {
    expect(share).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  };

  it('shares the file and leaves nothing behind', async () => {
    exports(() => HttpResponse.json(EXPORT));
    let shared = '';
    share.mockImplementationOnce(async (uri) => {
      shared = files.get(uri) ?? '';
    });
    await openSuspended();
    expect(screen.getByText(/^O arquivo tem seus dados pessoais/)).toBeOnTheScreen();
    await press(DOWNLOAD);
    await waitFor(() => expect(JSON.parse(shared)).toEqual(EXPORT));
    expect(await screen.findByRole('button', { name: DOWNLOAD })).toBeEnabled();
    expect(files.size).toBe(0);
  });

  it('stands after the contact and before "Sair", and the deletion comes last', async () => {
    await openSuspended();
    await screen.findByRole('button', { name: 'Falar com a coordenação' });
    const names = screen
      .getAllByRole('button')
      .map(({ props }) => String(props.accessibilityLabel));
    expect(names).toEqual(['Falar com a coordenação', DOWNLOAD, 'Sair', 'Excluir minha conta']);
  });

  it.each([
    ['the API fails', () => problem(500), /^Algo deu errado do nosso lado/],
    ['there is no answer', () => HttpResponse.error(), /^Sem conexão com a/],
  ])('says so when %s', async (_when, answer, text) => {
    exports(answer);
    await openSuspended();
    await press(DOWNLOAD);
    expect(await screen.findByText(text)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: DOWNLOAD })).toBeEnabled();
    expectNothingShared();
  });

  it('goes away without a connection, and the screen says why', async () => {
    await openSuspended();
    expect(screen.getByRole('button', { name: DOWNLOAD })).toBeOnTheScreen();
    await act(async () => onlineManager.setOnline(false));
    expect(screen.queryByRole('button', { name: DOWNLOAD })).toBeNull();
    expect(screen.getByText(/^Sem conexão/)).toBeOnTheScreen();
  });

  it('stops at "Sair", also while the server has not ended the session yet', async () => {
    let end: () => void = () => undefined;
    const ending = jest.fn(async () => {
      await new Promise<void>((resolve) => (end = resolve));
      return noContent();
    });
    server.use(http.post(url('/api/v1/auth/logout'), ending));
    const answer = await startSlowExport();
    await press('Sair');
    await waitFor(() => expect(ending).toHaveBeenCalled());
    await answer();
    expectNothingShared();
    // Still on the screen, where it cannot be started again.
    expect(screen.getByRole('header', { name: 'Conta suspensa' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: DOWNLOAD })).toBeNull();
    await act(async () => end());
    await heading('Carona Solidária');
    expectNothingShared();
  });

  it('stops when the deletion is opened, and can be started again afterwards', async () => {
    const answer = await startSlowExport();
    await press('Excluir minha conta');
    await screen.findByText(/^Sua conta é excluída agora/);
    await answer();
    expectNothingShared();
    await press('Voltar');
    await heading('Conta suspensa');
    exports(() => HttpResponse.json(EXPORT));
    await press(DOWNLOAD);
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  });

  it('stops when the account gets another status', async () => {
    const answer = await startSlowExport();
    server.use(meHandler('approved'));
    await act(async () => resolveSession());
    await heading('Eventos');
    await answer();
    expectNothingShared();
  });
});

describe('S-22, the deletion', () => {
  const DELETE = 'Excluir minha conta';
  const CONSEQUENCE = /^Sua conta é excluída agora/;
  const deletion = (answer: () => Response) => {
    const asked = jest.fn(answer);
    server.use(http.delete(url('/api/v1/me'), asked));
    return asked;
  };
  /** The API lists rides only for approved members. */
  const askedForRides = jest.fn(() => problem(403, 'member-not-approved'));

  beforeEach(() => {
    askedForRides.mockClear();
    server.use(http.get(url('/api/v1/me/rides'), askedForRides));
  });
  afterEach(() => expect(askedForRides).not.toHaveBeenCalled());

  async function openDeletion(reason = 'coordinator'): Promise<void> {
    await signedInAs('suspended', { suspension_reason: reason });
    await open();
    await heading('Conta suspensa');
    await press(DELETE);
    await screen.findByText(CONSEQUENCE);
  }

  async function confirm(): Promise<void> {
    await readStep();
    await press(DELETE);
  }

  it.each([
    ['coordinator', /suspensa pela coordenação/],
    ['consent_withdrawn', /porque você retirou o consentimento/],
  ])('is opened and left again (%s)', async (reason, text) => {
    const deleted = deletion(noContent);
    await openDeletion(reason);
    // Their rides were cancelled with the suspension.
    expect(screen.queryByText(/caronas/)).toBeNull();
    await press('Voltar');
    await heading('Conta suspensa');
    expect(screen.getByText(text)).toBeOnTheScreen();

    await press(DELETE);
    await screen.findByText(CONSEQUENCE);
    await press('Continuar');
    await press('Cancelar');
    await heading('Conta suspensa');
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(deleted).not.toHaveBeenCalled();
  });

  it('leads back to S-22 too when a link opened it', async () => {
    await signedInAs('suspended', { suspension_reason: 'coordinator' });
    await renderRouter('./app', { initialUrl: '/delete-account' });
    await screen.findByText(CONSEQUENCE);
    await press('Voltar');
    expect(await heading('Conta suspensa')).toBeOnTheScreen();
  });

  it.each(['coordinator', 'consent_withdrawn'])(
    'signs out, and the next session starts on S-23 and restores the suspension (%s)',
    async (reason) => {
      const deleted = deletion(noContent);
      await openDeletion(reason);
      await press('Continuar');
      await confirm();
      await heading('Carona Solidária');
      expect(deleted).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('alert')).toHaveTextContent('Sua conta foi excluída.');

      await signedInAs('deletion_requested', {
        suspension_reason: reason,
        deletion_requested_at: '2026-12-12T15:00:00Z',
        purge_due_at: '2027-01-11T15:00:00Z',
      });
      await act(async () => resolveSession());
      await heading('Restaurar conta');
      server.use(
        http.post(url('/api/v1/me/restore'), () => {
          const suspended = { status: 'suspended', suspension_reason: reason };
          server.use(meHandler('suspended', undefined, suspended));
          return HttpResponse.json(memberBody(suspended));
        }),
      );
      await press('Restaurar minha conta');
      await heading('Conta suspensa');
      expect(await screen.findByText('Sua conta foi restaurada.')).toBeOnTheScreen();
    },
  );

  it.each([
    ['the API fails', () => problem(500), /^Algo deu errado do nosso lado/],
    ['there is no answer', () => HttpResponse.error(), /^Sem conexão com a internet/],
  ])('says so when %s, and can be tried again', async (_when, answer, text) => {
    deletion(answer);
    await openDeletion();
    await press('Continuar');
    await confirm();
    expect(await screen.findByText(text)).toBeOnTheScreen();
    deletion(noContent);
    await confirm();
    expect(await heading('Carona Solidária')).toBeOnTheScreen();
  });

  it('needs a connection', async () => {
    const deleted = deletion(noContent);
    await openDeletion();
    await press('Continuar');
    await act(async () => onlineManager.setOnline(false));
    expect(screen.getByRole('button', { name: DELETE })).toBeDisabled();
    expect(screen.getByText('Conecte-se à internet para continuar.')).toBeOnTheScreen();
    await confirm();
    expect(deleted).not.toHaveBeenCalled();
  });

  it.each([
    ['approved', 'Eventos'],
    ['deletion_requested', 'Restaurar conta'],
  ])('makes room when the account becomes %s meanwhile', async (status, title) => {
    await openDeletion();
    await press('Continuar');
    // An approved member lands on the events, which do ask for rides.
    server.use(
      meHandler(status),
      http.get(url('/api/v1/me/rides'), () => HttpResponse.json({ items: [], next_cursor: null })),
    );
    await act(async () => resolveSession());
    expect(await heading(title)).toBeOnTheScreen();
    expect(screen.queryByText(CONSEQUENCE)).toBeNull();
  });
});

it.each(['/settings/privacy-data', '/settings/delete-account', '/profile'])(
  'S-22 and the deletion are all that a suspended member can open, not %s',
  async (initialUrl) => {
    await signedInAs('suspended');
    await renderRouter('./app', { initialUrl });
    expect(await heading('Conta suspensa')).toBeOnTheScreen();
  },
);

describe('S-23, deletion requested', () => {
  const DATES = {
    deletion_requested_at: '2026-12-12T15:00:00Z',
    purge_due_at: '2027-01-11T15:00:00Z',
  };
  const RESTORE = url('/api/v1/me/restore');

  beforeEach(async () => {
    await signedInAs('deletion_requested', DATES);
    await open();
    await heading('Restaurar conta');
  });

  it('gives both dates, restores the account and says so on the events tab', async () => {
    expect(
      screen.getByText(
        'Você pediu para excluir sua conta em 12 de dez. Ela será apagada de vez em 11 de jan.',
      ),
    ).toBeOnTheScreen();
    server.use(
      http.post(RESTORE, () => {
        server.use(meHandler('approved'));
        return HttpResponse.json(memberBody());
      }),
    );
    await press('Restaurar minha conta');
    await heading('Eventos');
    expect(await screen.findByRole('alert')).toHaveTextContent('Sua conta foi restaurada.');
  });

  it('says when it did not work', async () => {
    server.use(http.post(RESTORE, () => problem(500)));
    await press('Restaurar minha conta');
    expect(await screen.findByText(/^Algo deu errado do nosso lado/)).toBeOnTheScreen();
  });

  it('offers nothing more when it turns out to be too late', async () => {
    server.use(http.post(RESTORE, () => problem(409, 'restore-window-closed')));
    await press('Restaurar minha conta');
    expect(await heading('Conta sendo apagada')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Restaurar minha conta' })).toBeNull();
  });

  it('follows another phone that was faster', async () => {
    server.use(
      http.post(RESTORE, () => {
        server.use(meHandler('pending'));
        return problem(409, 'deletion-not-requested');
      }),
    );
    await press('Restaurar minha conta');
    expect(await heading('Cadastro enviado')).toBeOnTheScreen();
  });

  it('confirms it on the other status screens too', async () => {
    server.use(
      http.post(RESTORE, () => {
        server.use(meHandler('pending'));
        return HttpResponse.json(memberBody());
      }),
    );
    await press('Restaurar minha conta');
    await heading('Cadastro enviado');
    expect(await screen.findByRole('alert')).toHaveTextContent('Sua conta foi restaurada.');
  });

  it('keeps the deletion and leaves', async () => {
    server.use(http.post(url('/api/v1/auth/logout'), noContent));
    await press('Manter exclusão e sair');
    expect(await heading('Carona Solidária')).toBeOnTheScreen();
  });
});

it('S-23 past its date says that the account is being erased, and offers no way back', async () => {
  const past = '2026-01-10T15:00:00Z';
  await signedInAs('deletion_requested', { deletion_requested_at: past, purge_due_at: past });
  await open();
  await heading('Conta sendo apagada');
  expect(screen.getByText(/você pode se cadastrar de novo/)).toBeOnTheScreen();
  // Nobody asked for the deletion of a registration that was never confirmed.
  expect(screen.queryByText(/Você pediu/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Restaurar minha conta' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Sair' })).toBeOnTheScreen();
});

it('S-22 without a connection names nobody as the reason', async () => {
  await signedInAs('suspended', { suspension_reason: 'consent_withdrawn' });
  await resolveSession();
  useSessionStore.setState(initialSessionState, true);
  queryClient.clear();
  server.use(http.get(url('/api/v1/me'), () => HttpResponse.error()));
  onlineManager.setOnline(false);
  await open();
  await heading('Conta suspensa');
  expect(screen.getByText(/^Sua conta está suspensa\. Fale/)).toBeOnTheScreen();
  expect(screen.getByText(/^Sem conexão com a internet/)).toBeOnTheScreen();
});
