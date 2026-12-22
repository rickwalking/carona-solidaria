# 0003 — Mobile: React Native + Expo + EAS (no Mac), Expo Router

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead, architect

## Context and problem statement

Members use the app on both iOS and Android, and much of the audience is older. The only
developer machine runs Linux; there is no Mac. iOS testing happens on a physical iPhone 15 Pro.
We need a mobile stack that builds and ships to both stores from Linux, supports native sign-in
(Google, Apple), maps, location and push, and keeps the client thin over a generated API.

## Decision drivers

- Build, sign and submit iOS apps without a Mac.
- One codebase for iOS and Android.
- Native modules needed: Sign in with Apple, Google Sign-In, maps, foreground location,
  secure storage, push notifications.
- Over-the-air fixes for JS-only bugs, with a rollback path.
- Typed API access generated from the backend contract (ADR 0006).

## Considered options

- React Native + Expo (managed workflow with dev builds) + EAS Build / Submit / Update.
- Bare React Native with a local Xcode toolchain (requires a Mac).
- A web app (PWA) for members (out of scope in v1: §1 non-goals; the only web surface is the
  SQLAdmin admin).

## Decision outcome

Chosen option: React Native + Expo + EAS, because EAS builds iOS in the cloud from Linux and
Expo covers every native module we need through dev builds.

- **Versions:** React Native 0.88, Expo SDK 58 (New Architecture only), TypeScript strict.
- **Routing:** Expo Router. `app/` holds routes only and stays thin. Group layouts redirect by
  session state: anonymous → `(auth)`, pending → `(pending)`, approved → `(app)`.
- **Data:** TanStack Query with orval-generated hooks and zod schemas; one fetch mutator in
  `src/api/client.ts` handles base URL, bearer token and a single in-flight refresh with retry.
- **Session:** tokens in expo-secure-store; a minimal Zustand store for session state.
- **Native modules:** `@react-native-google-signin/google-signin` (free module, research R3-A),
  `expo-apple-authentication`, expo-location (foreground, single shot, manual pin fallback),
  react-native-maps, expo-notifications. These require a dev client build; Expo Go is not enough.
- **Structure:** `src/features/<domain>/` for screen logic, `src/lib/` for session, storage,
  query client and location, `src/ui/` for theme and accessible primitives (large text),
  `src/i18n/` for pt-BR strings via i18next keys.
- **Release channels:** EAS `development` (local API), `preview` (TestFlight + Play internal,
  pointed at the production API) and `production`. JS-only fixes ship with EAS Update and roll
  back with `eas update:republish`; native changes need a new store build.
- **Distribution:** public listing on both stores (research R4-B), with unlisted App Store
  distribution as the fallback if Apple rejects under 4.2/3.2.

## Consequences

### Good

- No Mac required at any step, including submission.
- One TypeScript codebase; the generated client keeps types in sync with the backend.
- EAS Update gives a fast, reversible path for JS-only fixes.

### Bad

- A paid Apple Developer account is needed even to install on the test iPhone.
- The EAS free plan allows 15 iOS + 15 Android builds a month on a slow queue; the workflow is
  one dev-client build, then iterate over Metro.
- Every new native module needs a new dev build (a `mobile/CLAUDE.md` rule).
- The free Google Sign-In module supports no nonce; on iOS we patch it in (see ADR 0004).

### Neutral

- E2E automation (Maestro, Android emulator only on Linux) is post-v1; the pilot uses a
  manual smoke checklist (OPEN-14).
- Reveal data is never persisted on the device (no query persistence, `gcTime` ≤ 5 min; ADR 0005).

## Confirmation

- Mobile gates in `gates.sh`: `tsc --noEmit`, `eslint`, `prettier --check`, jest (`fast`), and
  `expo-doctor` and npm audit (`full`), active once `mobile/package.json` exists (ADR 0001).
- Epic AC-8: the dev build on the iPhone and on the Android emulator routes anonymous users to
  sign-in, pending users to awaiting-approval and approved users to the events tab.
- Review: `mobile/src/lib/session/**` and `mobile/src/api/client.ts` are `high_risk_areas`.

## Links

- Plan [§2 Stack](../../_bmad-output/arch/CS-000.arch-plan.md#2-stack-decided-before-this-plan)
- Plan [§4 Modules (Mobile)](../../_bmad-output/arch/CS-000.arch-plan.md#4-modules-and-responsibilities)
- Plan [§10 Rollout and rollback](../../_bmad-output/arch/CS-000.arch-plan.md#10-rollout-and-rollback)
- Research: `_bmad-output/arch/CS-000.research.md` (Expo stack), `CS-000.options.md` (R3, R4)
- Related: [0004](0004-auth-sso-jwt-approval-gate.md), [0006](0006-api-contract-openapi-orval.md)
- Stories: CS-003 (mobile skeleton), CS-004, CS-007, CS-008
