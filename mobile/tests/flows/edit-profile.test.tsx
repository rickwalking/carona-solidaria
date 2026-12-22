import { onlineManager } from '@tanstack/react-query';
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { http, HttpResponse } from 'msw';
import { TextInput } from 'react-native';

import type { MemberRead, MemberUpdate } from '@/api/generated/model';
import { queryClient } from '@/lib/query/client';
import { resolveSession } from '@/lib/session/boot';
import { signOut } from '@/lib/session/sign-out';

import { id } from '../support/rides';
import { consents, meHandler, memberBody, problem, server, url } from '../support/server';
import { signedInAs } from '../support/session';
import { settle } from '../support/time';
import { loadUiFirst } from '../support/ui';

// Whole flows, measured for coverage on a busy machine.
jest.setTimeout(30_000);
loadUiFirst(() => renderRouter('./app', { initialUrl: '/' }));

const REQUIRED = ['terms', 'privacy', 'location', 'church_membership'];
const MARIA = { name: 'Maria Silva', phone: '+5511987654321', consents: consents(REQUIRED) };

const user = userEvent.setup();
const open = (initialUrl: string) => renderRouter('./app', { initialUrl });
const heading = (name: string) => screen.findByRole('header', { name });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => user.press(button(name));

describe('S-64', () => {
  const sent: MemberUpdate[] = [];
  const saves = (answer?: () => Response) =>
    server.use(
      http.patch(url('/api/v1/me'), async ({ request }) => {
        const body = (await request.json()) as MemberUpdate;
        sent.push(body);
        if (answer) return answer();
        server.use(meHandler('approved', undefined, { ...MARIA, ...body }));
        return HttpResponse.json(memberBody({ ...MARIA, ...body }));
      }),
    );
  const name = () => screen.getByLabelText('Nome completo');
  const phone = () => screen.getByLabelText('Celular com DDD');
  const retype = async (field: ReturnType<typeof name>, text: string) => {
    await user.clear(field);
    await user.type(field, text);
  };

  beforeEach(async () => {
    sent.length = 0;
    await signedInAs('approved', MARIA);
    await open('/profile');
    await heading('Perfil');
    await press(/^Você/);
    await heading('Editar dados');
  });

  it('sends only what changed, and the profile shows it', async () => {
    saves();
    expect(name()).toHaveDisplayValue('Maria Silva');
    expect(phone()).toHaveDisplayValue('(11) 98765-4321');
    expect(phone()).toHaveProp(
      'accessibilityHint',
      'A coordenação pode pedir para confirmar o novo número.',
    );
    await retype(phone(), '21912345678');
    await press('Salvar');
    expect(await screen.findByText('Dados salvos.')).toBeOnTheScreen();
    expect(sent).toEqual([{ phone: '+5521912345678' }]);
    await press('Voltar');
    await heading('Perfil');
    expect(button('Você, Maria Silva, (21) 91234-5678')).toBeOnTheScreen();
    // The body is personal data, and nothing keeps it.
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toHaveLength(0));
  });

  it('asks the API for nothing when nothing changed', async () => {
    saves();
    await press('Salvar');
    expect(await screen.findByText('Dados salvos.')).toBeOnTheScreen();
    expect(sent).toEqual([]);
  });

  it.each(['1133334444', '1198765', '0098765432'])('refuses the phone %s', async (typed) => {
    saves();
    await retype(phone(), typed);
    await press('Salvar');
    expect(await screen.findByText(/^Escreva o celular com DDD/)).toBeOnTheScreen();
    expect(screen.getByText('Confira os campos com aviso para continuar.')).toBeOnTheScreen();
    expect(sent).toEqual([]);
  });

  it('refuses an empty name', async () => {
    saves();
    await retype(name(), '   ');
    await press('Salvar');
    expect(await screen.findByText('Escreva seu nome completo.')).toBeOnTheScreen();
    expect(sent).toEqual([]);
  });

  it('leads to the field that the API refused', async () => {
    saves(() =>
      HttpResponse.json(
        { type: 'validation-error', status: 422, errors: [{ location: ['body', 'phone'] }] },
        { status: 422 },
      ),
    );
    await retype(phone(), '21912345678');
    jest.mocked(TextInput.prototype.focus).mockClear();
    await press('Salvar');
    expect(await screen.findByText(/^Escreva o celular com DDD/)).toBeOnTheScreen();
    expect(screen.queryByText(/^Algo deu errado/)).toBeNull();
    expect(TextInput.prototype.focus).toHaveBeenCalled();
  });

  it('keeps what was typed when the API fails, and can try again', async () => {
    saves(() => problem(500));
    await retype(name(), 'Maria Souza');
    await press('Salvar');
    expect(await screen.findByText(/^Algo deu errado do nosso lado/)).toBeOnTheScreen();
    expect(name()).toHaveDisplayValue('Maria Souza');
    saves();
    await press('Salvar');
    expect(await screen.findByText('Dados salvos.')).toBeOnTheScreen();
    expect(screen.queryByText(/^Algo deu errado/)).toBeNull();
  });

  it('sends a field again when a lost answer leaves open what the API has', async () => {
    saves(() => HttpResponse.error());
    await retype(name(), 'Maria Souza');
    await press('Salvar');
    expect(await screen.findByText(/^Sem conexão com a internet/)).toBeOnTheScreen();
    saves();
    await retype(name(), 'Maria Silva');
    await press('Salvar');
    expect(await screen.findByText('Dados salvos.')).toBeOnTheScreen();
    expect(sent).toEqual([{ name: 'Maria Souza' }, { name: 'Maria Silva' }]);
  });

  it('follows an account that another phone deleted', async () => {
    saves(() => {
      server.use(meHandler('deletion_requested'));
      return problem(409, 'deletion-requested');
    });
    await retype(name(), 'Maria Souza');
    await press('Salvar');
    expect(await heading('Restaurar conta')).toBeOnTheScreen();
  });

  it('gives a late answer to nobody else', async () => {
    let answer: () => void = () => undefined;
    server.use(
      http.patch(url('/api/v1/me'), async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        return HttpResponse.json(memberBody({ ...MARIA, name: 'Maria Souza' }));
      }),
    );
    await retype(name(), 'Maria Souza');
    await press('Salvar');
    await act(() => signOut('user'));
    await heading('Carona Solidária');
    // Somebody else signs in on this phone.
    await signedInAs('approved', { id: id(9), name: 'Paulo Lima' });
    await act(() => resolveSession());
    const seen = new Set<unknown>();
    const stop = queryClient.getQueryCache().subscribe(() => {
      seen.add(queryClient.getQueryData<MemberRead>(['/api/v1/me'])?.name);
    });
    await act(async () => answer());
    await settle();
    stop();
    expect([...seen]).toEqual(['Paulo Lima']);
  });
});

describe('without a connection', () => {
  it('shows what is known and saves nothing', async () => {
    await signedInAs('approved', MARIA);
    await open('/settings/edit-profile');
    await screen.findByLabelText('Nome completo');
    await act(async () => onlineManager.setOnline(false));
    expect(screen.getByText(/^Sem conexão\. Mostrando informações/)).toBeOnTheScreen();
    expect(button('Salvar')).toBeDisabled();
  });

  it('says why there is no form after a start without one', async () => {
    await signedInAs('approved', MARIA);
    await resolveSession();
    queryClient.clear();
    server.use(http.get(url('/api/v1/me'), () => HttpResponse.error()));
    onlineManager.setOnline(false);
    await open('/settings/edit-profile');
    await heading('Editar dados');
    expect(screen.getByText(/^Sem conexão com a internet/)).toBeOnTheScreen();
    expect(screen.queryByLabelText('Nome completo')).toBeNull();
  });
});
