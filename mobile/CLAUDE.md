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
- The root layout renders `AppShell` (`src/features/boot`): configuration, version gate (S-02
  replaces the navigator), session, connection, theme. Read the church's settings from
  `useConfigStore` (`src/lib/config/app-config.ts`).
- `src/lib/linking` is the only way in from outside (push, notice, link). `parseLink` accepts known
  kinds and valid ids, `openLink` keeps the target until the session gate is passed, and `hrefFor`
  names the screen. `app/+native-intent.ts` keeps the router from opening any other address.
- `src/lib/notifications` guards the push token: memory only, never stored, logged or in a query.
  Ride screens call `askForNotificationsAfterRide()` after an action that the API accepted (S-81).
- Import boundaries are ESLint rules: features only through their `index.ts`, secure storage
  only in `lib/session/tokens.ts`, the Google and Apple SDKs only in `lib/sign-in` (their
  buttons in `ui`), `expo-notifications` only in `lib/notifications`, Sentry only in
  `lib/sentry`, analytics only in `lib/analytics`, the phone's position only in `lib/location`,
  Google Maps only in `ui/components/map.tsx`.

## Design system

Look and rules: `_bmad-output/design/DESIGN.md`; reference pictures next to it.

- Build screens from `@/ui` only. Colours, sizes and text styles come from `useTheme()`, `space`,
  `layout` and `AppText`; no hex value, font name or `fontWeight` in a feature.
- `src/ui/tokens.json` is a copy of `_bmad-output/design/tokens.json`. Change both together.
- The four font files are embedded by the `expo-font` plugin; `src/ui/theme/font-files.json` names
  them. A new font needs its licence in `src/lib/licenses` and a new dev build.
- A person is drawn from a tile **number** (0 to 167), which the API sends. `tileOfMember` is only
  for the member's own id. Never log a tile number or send it to analytics.
- Shapes are drawn with `react-native-svg` from fixed seeds. Do not add icon packages: draw a
  missing icon in `src/ui/draw/icons.ts`.
- Every new component or state goes into the gallery (`src/features/gallery`, route `/gallery`,
  development builds only). `tests/ui/gallery.test.tsx` checks everything in it at 200% text for
  cut text, touch size and names.
- Actions that change something use `OnlineSignpost` / `OnlineLineAction`; cached screens show
  `OfflineMessage`.

## Data on the device (ADR-0012)

- Nothing from a query is stored unless `src/lib/query/persistence.ts` lists its key with a schema
  of the fields it keeps. Extend `tests/lib/persistence.test.tsx` with every new query.
- Analytics: only events of `src/lib/analytics/events.ts`, with the name written at the call.

- `src/features/events`: `useEvents`, `useEvent` and `useMyRides` read every page and set the query
  policy. An event restored from the device has no position, so `useEvent` treats it as old.
  `EventsScreen` takes the next ride and `EventScreen` the offers and choices (CS-017) as a
  prop; `onClosed` of the latter handles `event-closed`.
- My rides from the device are a summary. `useMyRides` gives whole rides only, for forms and pages;
  `useRideSummaries` also gives the summary, for lists. Never fill a form from the second.
- `src/features/rides/my-rides.ts` decides what is coming, past, next, and what waits for my answer.
  The list (S-40), the header of S-30 and the badge of the tab all ask it.
- The root screens stay open behind the others: load again with `useFocusEffect`, and show a contact
  only while `useIsFocused`, or it would never be forgotten.
- `src/features/home-area`: `HomeAreaScreen` (S-32), `PointPicker` for an exact place, `useMyLocation` for
  my region. Searches start from that region, never from the phone's position.
- `src/features/rides`: pages of a ride are opened with `routes.ts`, which takes ids only. An exact
  place stays in the state of the form and goes to the API. Changes go through `useRideAction`
  (one at a time, one key, everything about rides read again afterwards).
- "Repetir oferta" (S-43) says beforehand when the copy leaves: `sameDeparture` counts like the API
  (`RideOffer.departure_for`), so change both together. A ride both ways shows only the time of the
  way there: put `WayBack` next to it.
- The contact of a ride (`/reveal`) uses `REVEAL_POLICY` and lives in memory. `forgetReveals` removes it
  on cancel, at the end of its time, at sign-out and after 5 minutes in the background
  (`lib/query/background.ts`). A new screen that shows it needs the same tests
  (`tests/flows/booking.test.tsx`).
- `MeetingMap` draws the exact place where a confirmed passenger waits. Only `passenger-contact.tsx` on
  "Minha oferta" (S-41) may use it, and `tests/ui/map.test.tsx` checks that.
- Maps show people as regions (`RegionMap`), never as markers at a point, except for `MeetingMap`. In development they are off until
  `MAPS_ENABLED=true`, because Android crashes without a Maps key.

- `src/features/profile`: S-60 and S-63 to S-65. A row of S-60 for a screen of another story appears
  when `app/(app)/(tabs)/profile/index.tsx` gives its address (`ProfileLinks`). `DeleteAccountScreen`
  is the only way to delete, also from S-20, S-21 and S-22.
- `src/features/safety`: S-70, S-71 and S-62. Another member is never an id: reports, blocks and no-shows
  start from a booking (`ReportAndBlock`, `NoShow` in `features/rides`). Their words are the same whoever
  blocked, reported or marked whom, and errors of a hidden pair read like "not found".
- What a member writes in a report is in the state of its form and in the request only. Never put it, the
  reason or the person into a query, a route, analytics or a log (`tests/flows/safety.test.tsx`).
- The API ends the bookings of a blocked pair a moment after the block. `src/lib/query/blocked.ts` hides
  them until then: every query that reads my rides or a search passes its answer through it, and so does state that
  keeps rides outside the queries (`use-all-rides.ts`).
- `useTellAtLanding` (`src/features/landing`) shows a success message once on the page where the member
  lands, for an action whose own page closes. `Screen` draws it; nothing of it is in a route.
- Files leave the app only through `src/lib/export`, which deletes them afterwards and at each start.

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
- `patches/` changes `@react-native-google-signin/google-signin`, which is pinned: without the patch
  the API refuses every Google sign-in on iPhones (ADR 0004). To update the module, redo the patch
  (`npx patch-package <name>`), then update the version in `tests/config/google-sign-in-patch.test.ts`.
- Accessibility: support large text (much of the audience is older); every touchable has
  an accessible label.

## Dev builds

Expo Go does not work: the app needs its own dev client (`eas build --profile development`).
The first one already contains every native module approved in CS-003 plan section 4, so
later stories need no rebuild for them. CS-014 needs a new one: `react-native-svg`, the embedded
fonts, and the new icon and splash. CS-015 needs one too: `expo-crypto` and the patched Google
module. **A rebuild is needed** when a change adds
or upgrades a native module, or touches `app.config.ts` plugins, `firebase.json`, icons or
permissions; the free plan allows 15 iOS builds a month.

- iOS combines Firebase (Swift packages, dynamic frameworks), `react-native-maps` with Google
  Maps, Google Sign-In (`iosDependencyManager: 'spm'`, or its Google libraries link twice) and
  Sentry. The first iOS build has to prove that they work together (OI-1).
- Google Maps keys go through the `react-native-maps` plugin. The older
  `ios.config.googleMapsApiKey` produces a Podfile entry this version no longer ships.
- Every variable is documented in the root `.env.example`. On an EAS builder a missing Firebase
  file, Maps key or iOS sign-in scheme fails the build instead of shipping without the module.
- Signing in needs the client ids of `.env.example` in `mobile/.env` and an API that has the
  same ones. Without them only the gallery (`/gallery`) and the sign-in screen open.
