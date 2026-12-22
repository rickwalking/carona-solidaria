import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import { renderRouter } from 'expo-router/testing-library';
import { http, HttpResponse } from 'msw';
import { Linking } from 'react-native';

import { queryClient } from '@/lib/query/client';
import { resolveSession } from '@/lib/session/boot';
import { initialSessionState, useSessionStore } from '@/lib/session/store';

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
import { readStep } from '../support/time';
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
