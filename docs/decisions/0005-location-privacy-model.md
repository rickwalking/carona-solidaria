# 0005 — Location privacy model: fixed 500 m grid, asymmetric reveal, expiry

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead, architect

## Context and problem statement

Matching rides needs to know roughly where drivers start and where passengers want to be picked
up. Exact home locations of church members, many of them older, are sensitive: a nearby search
must not become a way to map where people live. We need a model that is useful for matching,
reveals exact data only to the people who need it, and forgets it when the ride is over.

## Decision drivers

- Nearby search must work without exposing exact points.
- Reveal only to the counterpart of an accepted booking, and only what the ride needs.
- A bounded answer to "how many members can one account enumerate".
- Exact points must not outlive their purpose (LGPD minimization, ADR 0009).
- Enforced by schemas and tests, not by developer discipline.

## Considered options

- Public points snapped to the centroid of a fixed ~500 m grid cell (chosen at OPEN-2).
- Random jitter around the exact point (explicitly ruled out at OPEN-2: "no random jitter"; a
  fixed cell gives the same answer on every query).
- Exact points visible to all approved members (fails the first two drivers).

## Decision outcome

Chosen option: fixed grid snapping, asymmetric reveal on acceptance, and time-bound expiry.

- **Public view:** offers and requests expose only `origin_area_point` / `pickup_area_point`
  (the 500 m grid-cell centroid, a `GridCell` value object), a rounded distance and the first
  name. `origin_point` / `pickup_point` are private columns.
- **Asymmetric reveal:** `GET /bookings/{id}/reveal`, only for a party of an **accepted** booking
  inside the reveal window. The driver gets the passenger's exact pickup point and phone. The
  passenger gets the driver's name, phone and vehicle, **never** the driver's origin. Anything
  else returns 404.
- **Reveal window (EC-T2):** from acceptance until event end (`to_event`) or event end + 2 h
  (`from_event`, `round_trip`).
- **Irreversible disclosure (EC-T5):** the window limits future API access only. The UI says so
  before accepting or requesting, and the app never persists reveal data (no query persistence,
  no secure-store or AsyncStorage writes, `gcTime` ≤ 5 min).
- **Exact-point retention (EC-T6):** exact points are nulled (area point kept) within ≤ 1 h of
  a booking or request being cancelled, declined or expired, or an offer cancelled; at event
  end + 2 h for anything still open; after the reveal window for completed bookings. **Hard
  cap:** no exact point survives event end + 24 h. Account deletion nulls them at the day-30
  purge. The job (every 15 minutes) goes by the booking's own status, never by its offer's, and
  leaves rows that a change has locked for its next run. A request keeps its point while it is
  open or one of its bookings still needs it.
- **Enumeration limits on nearby search:**
  - `radius_m ≤ 10 000`, one upcoming event, only members with open offers or requests for it,
    at most 50 results.
  - The search center must be within 2 km of the member's saved location, which can change at
    most 3 times a day. It is measured from the member's **area** point: a limit around the exact
    point would tell somebody with a stolen session where it is.
  - Every distance, order and filter uses area points, never exact ones, so repeated searches
    cannot narrow a home down to less than its cell.
  - Hidden people (blocked either way, suspended, leaving, without a required consent) are left
    out before anything is counted or cut off. Somebody who was already shown keeps the place in
    the exposure cap after leaving, as after a cancelled ride.
  - Passengers' requests are only for members with an open offer for the event
    (409 `offer-required`).
  - Durable quota `api_quotas`: 200 nearby calls per member per day, then 429.
  - Exposure cap `nearby_exposure`: above 60 distinct targets per event, only already-seen
    targets are returned and coordinators get one alert (an `ERROR` in Sentry when the 60th
    person is shown, until CS-009 can tell them in the app).
  - Result: at most 60 members per event, each as a 500 m cell, within about 12 km of the
    member's own location.
- **No logging:** client-sent `lat`/`lng` are neither stored nor logged; a log filter drops them.
  Push text never contains addresses, coordinates or phones (EC-N3).
- **Short-window rate limits** (sign-in 10/min per IP, session renewal 5/min per
  device with a 600/min per-IP backstop, mutations 60/min per user) are
  in-process, which assumes one API process. If the API scales out, moving them to Postgres
  is a recorded follow-up of this ADR.

- **A reveal that stops early tells something:** when the other person is blocked, suspended or
  leaving, the reveal answers 404 at once, while the booking still says `accepted` until the
  clean-up cancels it. Hiding the contact at once is worth more. Withdrawing the terms, privacy or
  location consent cancels no ride, so there the difference stays until the event is over.

## Consequences

### Good

- One account can map at most the grid cells of a bounded set of people riding to one event
  near them, which is the minimum the feature needs.
- Exact data has one exit (the reveal endpoint) and a short life.

### Bad

- Snapping costs matching precision; pickup UX nudges users toward a landmark.
- Nearby search uses the driver's origin area, not the route, so passengers along the route
  are missed in v1 (EC-S3).
- Several retention and quota jobs and tables to operate.

### Neutral

- Once revealed, contact data cannot be withdrawn from the other person; the privacy notice
  states this.
- The grid (CS-008, `caronas/privacy.py`): rows of equal latitude, about 500 m high. Each row has
  a whole number of cells, about 500 m wide at its own latitude. The area point is the centre of
  the cell, rounded to 6 decimals. It depends on the place only, never on the member or the ride.

## Confirmation

- Serializer test: nearby and list endpoints never emit exact points (CLAUDE.md rule 3).
- Gherkin "Location privacy" scenarios in plan §12; adversarial sweep test asserting the bounds.
- Retention tests cover every transition; a nightly job asserts zero rows violate the 24 h hard
  cap (Sentry error otherwise).
- 100% coverage on the Caronas privacy code (grid and reveal), per ADR 0007.
- `caronas/**` privacy service, the reveal endpoint and any `*_point` serializer are
  `high_risk_areas`.

## Links

- Plan [§4c Edge cases](../../_bmad-output/arch/CS-000.arch-plan.md#4c-edge-cases-sweep-2026-12-21) (EC-S3, EC-T2, EC-T5, EC-T6, EC-N3)
- Plan [§6 API contracts](../../_bmad-output/arch/CS-000.arch-plan.md#6-api-contracts-v1-prefix-apiv1) (rate limiting and scraping boundary)
- Plan [Decision log](../../_bmad-output/arch/CS-000.arch-plan.md#decision-log) (OPEN-2, skeptical r2 W5, r4, r6)
- Related: [0007](0007-testing-strategy.md), [0009](0009-lgpd.md)
- Stories: CS-008 (Caronas core, T3), CS-011 (purges)
