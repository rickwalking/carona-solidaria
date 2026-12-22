import { screen } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';

import { startDraft, useOnboardingDraft } from '@/features/auth/onboarding-draft';
import { ICON_MAX_SCALE } from '@/ui/theme/theme';

import { signedInAs } from '../support/session';
import { cutTexts, loadUiFirst, setFontScale, smallTargets } from '../support/ui';

// Whole flows, measured for coverage on a busy machine.
jest.setTimeout(30_000);
loadUiFirst(() => renderRouter('./app', { initialUrl: '/' }));

const about = { name: 'Maria Silva', phone: '(11) 98765-4321', day: '3', month: '7', year: '1970' };

const SCREENS: [title: string, status: string, path?: string][] = [
  ['Carona Solidária', 'anonymous'],
  ['Sobre você', 'needs_onboarding'],
  ['Sua privacidade', 'needs_onboarding', '/onboarding/privacy'],
  ['Quase lá', 'needs_onboarding', '/onboarding/review'],
  ['Menores de 18 anos', 'needs_onboarding', '/onboarding/under-age'],
  ['Cadastro enviado', 'pending'],
  ['Cadastro não aprovado', 'rejected'],
  ['Conta suspensa', 'suspended'],
  ['Restaurar conta', 'deletion_requested'],
  ['Excluir minha conta', 'pending', '/delete-account'],
  ['Editar dados', 'approved', '/settings/edit-profile'],
  ['Privacidade e dados', 'approved', '/settings/privacy-data'],
  ['Excluir minha conta', 'approved', '/settings/delete-account'],
];

afterEach(() => {
  setFontScale(1);
  startDraft(null);
});

describe.each([1, 1.5, 2])('at text size %s on a narrow phone', (fontScale) => {
  it.each(SCREENS)('"%s" cuts no text and is easy to touch', async (title, status, path = '/') => {
    setFontScale(fontScale, 320);
    if (status !== 'anonymous') {
      await signedInAs(status, { suspension_reason: 'consent_withdrawn' });
      useOnboardingDraft.setState({ about, accepted: { terms: '1' } });
    }
    await renderRouter('./app', { initialUrl: path });
    expect(await screen.findByRole('header', { name: title })).toBeOnTheScreen();
    const tree = screen.toJSON();
    expect(cutTexts(tree, ICON_MAX_SCALE)).toEqual([]);
    expect(smallTargets(tree)).toEqual([]);
  });
});
