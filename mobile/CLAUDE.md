# Mobile rules (React Native + Expo)

Adds to the root `CLAUDE.md` (the 13 rules apply here unchanged). Plan: sections 3, 4
(Mobile), 7 and 10 of `_bmad-output/arch/CS-000.arch-plan.md`; ADRs 0003, 0004, 0005, 0006.

The app itself is scaffolded in CS-003. Until `mobile/package.json` exists, the mobile
gates in `scripts/ci/gates.sh` report NOT ACTIVE; adding any other source file here
without `package.json` fails the gates. Once it exists every mobile gate runs.

## Tooling

- React Native 0.88 + Expo SDK 58, **npm** (commit `package-lock.json`), TypeScript strict
  with `noUncheckedIndexedAccess`. Declare `engines.node` in `package.json` (CI reads it).
- ESLint (`eslint-config-expo` + the TanStack Query plugin) and Prettier. Keep the
  Prettier devDependency at the version pinned in `.pre-commit-config.yaml`.
- Gates (from the repo root): `scripts/ci/gates.sh fast mobile` runs `tsc --noEmit`,
  `eslint --max-warnings=0`, `prettier --check`, jest; `full` adds coverage (70% lines),
  `expo-doctor` and `npm audit --audit-level=high`. Every tool must be a devDependency
  (the gates call `npx --no-install`).

## Structure

- `app/` holds Expo Router routes only, kept thin. Groups: `(auth)`, `(pending)`,
  `(app)/(tabs)` (events, my-rides, inbox, profile). `_layout.tsx` redirects by session
  state: anonymous → `(auth)`, pending → `(pending)`, approved → `(app)`.
- Screen logic lives in `src/features/<domain>/`; primitives and theme in `src/ui/`;
  session, secure storage, query client and location in `src/lib/`; strings in `src/i18n/`.
- `src/api/generated/**` is orval output: never hand-edit it; run `make contract`.
  `src/api/client.ts` is the single fetch mutator (base URL, bearer token, one in-flight
  refresh with retry, logout on refresh failure).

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
