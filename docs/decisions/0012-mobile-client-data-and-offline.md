# 0012 — Mobile client data and offline: allowlisted read cache, reveal never stored, look and version gate driven by `/config`

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead, architect

## Context and problem statement

Members open the app in car parks and basements with a poor connection, and need to see what
they already agreed on. The same app handles phones, exact meeting points and location areas
that ADR-0005 protects, and a lost or shared phone must not reveal them. The look of the app and
the oldest supported version are set by the church and by the API, not by a build. We need one
rule for what the app may keep on the device, and for what it does without a connection.

## Decision drivers

- A phone, an exact point or anything derived from a location never reaches device storage.
- A new query must be safe by default: forgetting a rule must not leak anything.
- Events stay readable for a day without a connection.
- Nobody sends a ride request hours later without knowing it.
- An old app that no longer matches the API can be stopped, also without an app store review.

## Considered options

- Persist the whole TanStack Query cache except a list of sensitive queries.
- Persist nothing: every screen needs a connection.
- Persist an allowlist of queries, each cut down to named fields, read-only (chosen).
- An offline database with a queue of changes.

## Decision outcome

Chosen option: a read-only cache with an allowlist, because it is the only one that is safe by
default and still useful offline.

- **Allowlist.** `mobile/src/lib/query/persistence.ts` maps a query key to a zod schema of the
  fields it may keep. A key that is not there is never written. Today: the event list, the
  event detail, the first page of the inbox (kinds, ids and times; the app writes the text), and a
  summary of my rides to come (CS-019): event, way, departure, seats and status, with the first name
  and tile number of who drives me. Passengers are only counted. Past rides are not stored.
- **Cut down twice.** Data goes through the schema when it is written and again when it is read,
  so an update that allows less also applies to an old copy.
- **No positions at all.** Even the public position of the event is left out, so the rule and its
  test need no exception. Directions need a connection. Free text that looks like a contact is
  dropped.
- **Never stored:** the reveal (phone, exact point, vehicle), nearby lists, `/me/location`,
  bookings, mutations and errors.
- **Lifetime.** 24 hours per query. The cache is bound to the app version and the member id;
  signing out deletes it, and a write that was already on its way is discarded.
- **Named fields.** A projection picks its fields one by one. A new field of the API is not stored
  until somebody adds it.
- **Session copy.** For an offline start the device also keeps the member's status and opaque id
  (`session.member.v1`), without name or contact. The splash waits at most two seconds for `/me` when there is a copy;
  the answer then corrects it. Tokens stay in secure storage.
- **Offline.** The connection state of the phone drives TanStack's `onlineManager`; no other
  host is called to test it. Cached screens show when their oldest data was loaded. The main
  action is disabled with the reason; secondary line actions go away, as `DESIGN.md` section 5 says
  for an action that is not available. Mutations use `networkMode: 'always'` and there is no queue.
- **`/config`** has its own store with the ETag. The app starts from the stored copy and asks the
  API with `If-None-Match`; after an hour it asks again when it returns or gets a connection. The
  answer is stored as it came, because the ETag stands for all of it: an updated app finds there
  what the version before could not read. When this version cannot read an answer, the last one it
  could read is kept beside it, so the church's name and colour stay. The church name, texts and
  accent come only from there; the accent must pass the check of `DESIGN.md` section 10.
- **Version gate.** Below `min_supported_version` of its platform the app shows the update screen
  _instead of_ the navigator, so no link or notification leads past it. The minimum version is
  read on its own, so a change in any other field cannot hide it. A version that cannot be
  read never blocks anybody.

## Consequences

### Good

- A forgotten query is not cached, instead of leaked.
- One file answers what the device knows about a member.

### Bad

- Every new offline screen needs a schema and a line in the leak test.
- A restored event has no position, so `CachedEvent` differs from the API type. A restored ride has
  no details either: `useMyRides` treats it as not loaded, and only lists read `useRideSummaries`.
- A stopped old version is only noticed after `/config` was read once.

### Neutral

- Nearby lists and contacts say "Conecte-se para ver…" offline.

## Confirmation

- `mobile/tests/lib/persistence.test.tsx` fills a client with every kind of query and fails if
  the stored text has a reveal, a nearby list, a location, a phone or a position.
- `mobile/tests/lib/online.test.tsx`: message, disabled actions, no queued mutation.
- `mobile/tests/config/config.test.ts` and `tests/flows/routing.test.tsx`: ETag, version
  comparison, and no route reachable below the minimum version.
- ESLint allows device storage only in `mobile/src/lib`.

## Links

- CS-003 plan sections 6.3, 6.4, 9.2 and 10; ux-spec section 8; stories CS-014, CS-016, CS-019,
  CS-020.
- ADR-0004 (session), ADR-0005 (location privacy), ADR-0009 (LGPD).
