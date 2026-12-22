import { create } from 'zustand';

import type { ConsentKind } from '@/api/generated/model';

import type { AboutForm } from './about-form';

interface OnboardingDraft {
  about: AboutForm;
  /** The version of each text the member agreed to, as shown at that moment. */
  accepted: Partial<Record<ConsentKind, string>>;
  /** Fields the API refused. The first step shows them and forgets them. */
  refused: readonly (keyof AboutForm)[];
  /** The API has newer texts than the ones the member read. */
  textsChanged: boolean;
  underAge: boolean;
}

const EMPTY: OnboardingDraft = {
  about: { name: '', phone: '', day: '', month: '', year: '' },
  accepted: {},
  refused: [],
  textsChanged: false,
  underAge: false,
};

/** What was typed so far. Personal data: memory only, and gone when onboarding is left. */
export const useOnboardingDraft = create<OnboardingDraft>()(() => EMPTY);

export const clearDraft = (): void => useOnboardingDraft.setState(EMPTY, true);

/** Google or Apple said the name, so the member does not have to type it. */
export const startDraft = (name: string | null): void =>
  useOnboardingDraft.setState({ ...EMPTY, about: { ...EMPTY.about, name: name ?? '' } }, true);

/** Forgets everything except that this person cannot go on. */
export const refuseUnderAge = (): void =>
  useOnboardingDraft.setState({ ...EMPTY, underAge: true }, true);
