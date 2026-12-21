# Mobile rules (React Native + Expo)

Adds to the root `CLAUDE.md` (the 13 rules apply here unchanged). Plan: sections 3, 4
(Mobile), 7 and 10 of `_bmad-output/arch/CS-000.arch-plan.md`; ADRs 0003, 0004, 0005, 0006.

Plan of the mobile app: `_bmad-output/arch/CS-003.arch-plan.md`; screens and copy:
`_bmad-output/design/CS-003.ux-spec.md`.

## Tooling

- React Native 0.88 + Expo SDK 58, **npm** (commit `package-lock.json`), TypeScript strict
  with `noUncheckedIndexedAccess`. Declare `engines.node` in `package.json` (CI reads it).
- ESLint (`eslint-config-expo` + the TanStack Query plugin) and Prettier. Keep the
  Prettier devDependency at the version pinned in `.pre-commit-config.yaml`.
- Gates (from the repo root): `scripts/ci/gates.sh fast mobile` runs `tsc --noEmit`,
  `eslint --max-warnings=0`, `prettier --check`, jest; `full` adds coverage (70% lines, 90%
  on `src/lib/session` and `src/api/client.ts`),
  `expo-doctor` and `npm audit --audit-level=high`. Every tool must be a devDependency
  (the gates call `npx --no-install`).

- Add or update packages with `npx expo install` so versions match the SDK. Stay on MSW 2.x
  (3.x fails under Expo's `fetch` in jest), ESLint 9 (10 crashes `eslint-config-expo` 58) and
  TypeScript 6.0 (`typescript-eslint` limit).
- `overrides` in `package.json` hold patched transitive packages (`@grpc/grpc-js`, `parse5`, `plist`)
  that `npm audit` requires, and keep `react-dom` on the React version. Drop each one when
  its parent package ships the fix.
- Tests live in `tests/`, never under `app/` (Expo Router would make them routes).
- ESLint ignores inline `eslint-disable`. A justified exception goes in `eslint.config.js`
  with its linked reason. `tests/config/lint-rules.test.ts` proves each boundary rule with a
  planted violation; extend it with every new rule.

## Structure

- `app/` holds Expo Router routes only, kept thin. Groups: `(auth)`, `(pending)`,
  `(app)/(tabs)` (events, my-rides, inbox, profile). `_layout.tsx` redirects by session
  state: anonymous → `(auth)`, pending → `(pending)`, approved → `(app)`.
- Screen logic lives in `src/features/<domain>/`; primitives and theme in `src/ui/`;
  session, secure storage, query client and location in `src/lib/`; strings in `src/i18n/`.
- `src/api/generated/**` is orval output: never hand-edit it; run `make contract`.
  `src/api/client.ts` is the single fetch mutator (base URL, bearer token, one in-flight
  refresh with retry, logout on refresh failure). Writes go through
  `useIdempotentMutation`, which keeps one `Idempotency-Key` per user intent.
- `src/lib/session/gate.ts` is the only place that maps a session status to a route.
- Import boundaries are ESLint rules: features only through their `index.ts`, secure storage
  only in `lib/session/tokens.ts`, Sentry only in `lib/sentry`, analytics only in
  `lib/analytics`.

## Rules

- Tokens live only in `expo-secure-store`. Never in AsyncStorage, logs, Sentry or state
  snapshots.
- User-facing text only through i18next pt-BR keys; no literal strings in JSX in `app/`
  or `src/features/`.
- Location: foreground permission only, single-shot position, manual pin fallback. Never
  persist a revealed exact point on the device and never log coordinates.
- Base URLs and church identity come from `app.config.ts` / EAS env, never hard-coded.
- A new native module requires a new dev build: note it in the PR ("needs dev build")
  and in the story's Dev Agent Record.
- Accessibility: support large text (much of the audience is older); every touchable has
  an accessible label.

## Dev builds

Expo Go does not work: the app needs its own dev client (`eas build --profile development`).
The first one already contains every native module approved in CS-003 plan section 4, so
CS-014 to CS-023 need no native rebuild for them. **A rebuild is needed** when a change adds
or upgrades a native module, or touches `app.config.ts` plugins, `firebase.json`, icons or
permissions; the free plan allows 15 iOS builds a month.

- iOS combines Firebase (Swift packages, dynamic frameworks), `react-native-maps` with Google
  Maps, Google Sign-In (`iosDependencyManager: 'spm'`, or its Google libraries link twice) and
  Sentry. The first iOS build has to prove that they work together (OI-1).
- Google Maps keys go through the `react-native-maps` plugin. The older
  `ios.config.googleMapsApiKey` produces a Podfile entry this version no longer ships.
- Every variable is documented in the root `.env.example`. On an EAS builder a missing Firebase
  file, Maps key or iOS sign-in scheme fails the build instead of shipping without the module.
- `MOCK_SESSION=approved npx expo start` opens a development build in that session state
  without an API, until CS-015.
