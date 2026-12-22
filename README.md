# Carona Solidária

A non-profit app for sharing rides to church events. Members with free seats offer them,
members without a car find a ride, and coordinators keep the group safe. ("Carona" is
Portuguese for a ride you share.)

The app is in Brazilian Portuguese; the code and the documentation are in English.

**Contents:** [Goals](#goals) · [What it does](#what-it-does) · [Status](#status) ·
[Architecture](#architecture) · [How a ride works](#how-a-ride-works) ·
[Data model](#data-model) · [Privacy and safety](#privacy-and-safety) ·
[Events, jobs and pushes](#events-jobs-and-pushes) · [Getting started](#getting-started) ·
[Quality](#quality) · [Deployment](#deployment) · [Documentation](#documentation)

## Goals

**The problem.** Members without a car cannot easily get to events. Members with a car have
free seats, but no safe and trusted way to find who needs one.

**What the project wants to be:**

- **Trusted.** Only people whom a coordinator approved can see or offer rides.
- **Private.** Nobody sees where another member lives. Exact places and phone numbers are
  shared only between the two people of a confirmed ride, and only while they need them.
- **Easy.** Much of the audience is older, so large text, screen readers and plain words count
  as much as features.
- **Free.** There are no payments of any kind, not even for fuel.
- **Open to other churches.** Name, colour and contact come from configuration, never from
  the code.

**What it leaves out on purpose (first version):** payments, live tracking of drivers,
background location, chat inside the app (people call or use WhatsApp once a ride is
confirmed), a web app for members, accounts for minors (they ride on an adult's booking), and
route planning.

## What it does

| Who             | Can                                                                                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Passenger**   | Browse events, look for offers near their area on a list or a map, ask for a seat (also for children), publish a request, accept an invitation, contact the driver once confirmed |
| **Driver**      | Offer seats for the way there, the way back or both; accept or decline requests; invite people who asked for a ride; see the exact pickup point of confirmed passengers           |
| **Any member**  | Follow their rides in "Minhas caronas", get notices, choose which ones, download their data, delete the account                                                                   |
| **Coordinator** | Approve, reject or suspend members, manage events, review reports, hide the notes of a ride. All in a web console, and every action is logged                                     |
| **Admin**       | Everything a coordinator can, plus granting roles and handling failed background messages                                                                                         |

## Status

The project is in development and has not been released yet.

| Part                                                       | State       |
| ---------------------------------------------------------- | ----------- |
| Sign-in, onboarding, approval, account deletion and export | Built       |
| Events, offers, requests, bookings, nearby search          | Built       |
| Notifications and inbox                                    | Built       |
| Coordinator console                                        | Built       |
| Blocks, reports and no-shows: API and console              | Built       |
| Blocks, reports and no-shows: screens in the app           | In progress |
| Repeating an offer, ride reminders                         | In progress |
| Store release: accounts, keys, checks on real phones       | To do       |
| Production server, backups and restore test                | To do       |

The API and the app are covered by automated tests, but the checks on real phones in
[`docs/qa/smoke-checklist.md`](docs/qa/smoke-checklist.md) have not been done. The status of
each story is in [`prd-docs/sprint-status.yaml`](prd-docs/sprint-status.yaml).

## Architecture

One repository holds the backend and the app. The backend is a **modular monolith**: one
codebase and one image, started as two processes, the API and a worker. PostgreSQL is the only
infrastructure they need. It also does the geographic search (PostGIS) and the message queue
(pgmq).

```mermaid
flowchart TB
    member(["Member"])
    coord(["Coordinator"])

    subgraph phone["Phone"]
        app["Mobile app<br/>React Native + Expo"]
    end

    subgraph server["Server: Docker Compose"]
        api["API<br/>FastAPI"]
        console["Coordinator console<br/>SQLAdmin, at /admin"]
        worker["Worker<br/>one process"]
        db[("PostgreSQL 18<br/>PostGIS + pgmq")]
    end

    sso["Google and Apple<br/>sign-in"]
    expo["Expo Push Service"]
    maps["Google Maps"]
    sentry["Sentry<br/>errors, no personal data"]

    member --> app
    coord --> console
    app -->|"HTTPS, JSON"| api
    app --> sso
    app --> maps
    api --- console
    api --> db
    api -->|"verify the ID token"| sso
    worker --> db
    worker -->|"pushes"| expo
    expo -.-> app
    api -.-> sentry
    worker -.-> sentry
    app -.-> sentry
```

| Layer    | Technology                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------- |
| App      | React Native 0.88, Expo SDK 58, TypeScript (strict), Expo Router, TanStack Query, Zustand, zod, i18next                    |
| API      | Python 3.14, FastAPI, Pydantic 2, SQLAlchemy 2.1 (async), Alembic, SQLAdmin                                                |
| Database | PostgreSQL 18, PostGIS, pgmq, btree_gist                                                                                   |
| Contract | OpenAPI, written by the backend; the app's client is generated from it with orval                                          |
| Tooling  | uv, ruff, mypy (strict), import-linter, pytest, testcontainers; npm, ESLint, Prettier, jest, MSW; gitleaks, GitHub Actions |

### Backend

Four bounded contexts, each a package with the same files. A context talks to another one only
through its service, or by publishing an event. import-linter fails the build otherwise.

```mermaid
flowchart LR
    subgraph modules["app/modules"]
        membership["<b>membership</b><br/>sign-in, sessions, approval,<br/>consents, roles, blocks,<br/>reports, deletion"]
        events["<b>events</b><br/>church events and<br/>whether they are open"]
        caronas["<b>caronas</b> (core)<br/>offers, requests, bookings,<br/>nearby search,<br/>location privacy"]
        notifications["<b>notifications</b><br/>devices, pushes,<br/>inbox"]
    end
    admin["admin<br/>console"]
    queue[["pgmq<br/>domain events"]]

    caronas -->|"may this member ride?"| membership
    caronas -->|"is the event open?"| events
    admin --> membership & events & caronas
    membership & events & caronas -->|publish| queue
    queue --> notifications
    queue -->|"clean up rides"| caronas
```

Inside a context every request takes the same way:

```mermaid
flowchart LR
    r["router.py<br/>HTTP only"] --> s["service.py<br/>use cases, transactions"]
    s --> m["models.py<br/>aggregates and their rules"]
    s --> p["repository.py<br/>the only SQL and PostGIS"]
    p --> d[("PostgreSQL")]
    s -->|"same transaction"| q[["pgmq"]]
```

Rules that shape the code:

- **Every member route needs an approved member.** A test walks all routes and fails for one
  without the check.
- **The database protects the hardest rule.** A member cannot drive and ride, or ride twice, on
  the same way of the same event. An exclusion constraint on `event_commitments` enforces it.
  Only triggers write that table; the app's role has no permission to
  ([ADR 0011](docs/decisions/0011-db-derived-invariants-event-commitments.md)).
- **Changes that guard rides lock rows in one fixed order** (event, members, request, offer), so
  that two people acting at once cannot break a rule or block each other.
- **Repeating a request is safe.** Every change carries an `Idempotency-Key`.
- **Errors are codes** (RFC 9457 problem details). The app turns them into words.

### Mobile app

```mermaid
flowchart TB
    routes["app/<br/>routes only (Expo Router)"] --> features
    subgraph src["src/"]
        features["features/<br/>auth, boot, events, home-area,<br/>inbox, notifications, profile, rides"]
        ui["ui/<br/>design system, drawn with SVG"]
        lib["lib/<br/>session, storage, location,<br/>notifications, linking, analytics"]
        apic["api/<br/>one client: token, refresh, retries"]
        gen["api/generated/<br/>from the OpenAPI contract"]
        i18n["i18n/<br/>pt-BR texts"]
    end
    features --> ui & lib & gen & i18n
    gen --> apic --> lib
```

- The session status alone decides which part of the app is open: signed out, waiting for
  approval, or approved.
- Tokens are kept in the phone's secure storage. Only an explicit list of harmless fields is
  stored for offline use ([ADR 0012](docs/decisions/0012-mobile-client-data-and-offline.md)).
- ESLint rules keep each native library in one place. For example, only `lib/location` can ask
  for the phone's position.

### Repository

| Path                  | What                                                           |
| --------------------- | -------------------------------------------------------------- |
| `backend/`            | API, worker, console, migrations ([README](backend/README.md)) |
| `mobile/`             | The app for Android and iOS                                    |
| `contract/`           | The OpenAPI contract, generated from the backend               |
| `scripts/ci/gates.sh` | The quality gates, the same on a laptop and in GitHub Actions  |
| `docs/decisions/`     | Architecture decision records                                  |
| `docs/stories/`       | Stories with their acceptance criteria and evidence            |
| `docs/admin/`         | Setting up the console and its first coordinators              |
| `docs/qa/`            | What a person has to try on a real phone                       |
| `_bmad-output/`       | Architecture plans, UX specification and design                |
| `_bmad/harness.yaml`  | How work is checked: tiers, high-risk areas, gates             |

## How a ride works

A ride starts from either side: a passenger asks for a seat, or a driver invites somebody who
published a request. The other one always has to accept.

```mermaid
sequenceDiagram
    actor P as Passenger
    participant A as API
    participant Q as Queue and worker
    actor D as Driver

    D->>A: offer 3 seats for an event
    P->>A: look for offers near my area
    A-->>P: first name, area of about 500 m, rounded distance
    P->>A: ask for a seat
    A->>Q: SeatRequested
    Q-->>D: push and inbox notice
    D->>A: accept
    Note over A: locks event, members and offer,<br/>checks seats and commitments
    A->>Q: BookingAccepted
    Q-->>P: push and inbox notice
    P->>A: open the contact
    A-->>P: driver's name, phone and vehicle
    D->>A: open the contact
    A-->>D: passenger's name, phone and exact pickup point
```

The life of a booking:

```mermaid
stateDiagram-v2
    [*] --> pending: seat requested or invitation sent
    pending --> accepted: the other side accepts
    pending --> declined: the other side declines
    pending --> expired: no answer before departure
    pending --> cancelled: withdrawn
    accepted --> cancelled: by the driver or the passenger
    accepted --> completed: after the event
    declined --> [*]
    expired --> [*]
    cancelled --> [*]
    completed --> [*]
```

`cancelled` is stored as `cancelled_by_driver` or `cancelled_by_passenger`. A cancelled event, a
suspension or a block also ends the rides it affects.

## Data model

The main tables. Queues, sessions, quotas and the audit log are left out.

```mermaid
erDiagram
    users ||--o{ identities : "signs in with"
    users ||--o{ consents : gives
    users ||--o| member_locations : saves
    users ||--o{ ride_offers : drives
    users ||--o{ ride_requests : "asks with"
    users ||--o{ bookings : "rides on"
    users ||--o{ member_blocks : blocks
    users ||--o{ member_reports : reports
    users ||--o{ notifications_inbox : receives
    church_events ||--o{ ride_offers : has
    church_events ||--o{ ride_requests : has
    ride_offers ||--o{ bookings : contains
    ride_requests |o--o{ bookings : "answered by"
    ride_offers ||--o| event_commitments : "driving"
    bookings ||--o| event_commitments : "riding"

    users {
        uuid id PK
        enum role "member, coordinator, admin"
        enum status "pending, approved, ..."
    }
    church_events {
        uuid id PK
        text title
        timestamptz starts_at
        timestamptz ends_at
        geography venue_point "public"
    }
    ride_offers {
        uuid id PK
        enum direction "there, back, both"
        int seats_total
        timestamptz departure_at
        geography origin_point "private"
        geography origin_area_point "public, 500 m cell"
        enum status
    }
    ride_requests {
        uuid id PK
        int seats_needed
        int accompanying_minors
        geography pickup_point "private"
        geography pickup_area_point "public, 500 m cell"
        enum status
    }
    bookings {
        uuid id PK
        int seats
        int4range legs
        enum initiated_by "driver, passenger"
        geography pickup_point "private"
        enum status
    }
    event_commitments {
        uuid member_id
        int4range legs "no overlap per event"
        enum kind "driving, riding"
    }
```

## Privacy and safety

The app handles where people live and which church they go to, which Brazilian law (LGPD) treats
as sensitive. Privacy is therefore part of the design, not a setting.

```mermaid
flowchart LR
    exact["Exact place<br/>private column"] -->|"snapped to a fixed grid"| area["Centre of a cell<br/>of about 500 m"]
    area --> others["What approved members<br/>see in a search"]
    exact -->|"only a confirmed booking,<br/>only until the ride is over"| driver["The driver of<br/>that passenger"]
    exact -->|"at most 24 h<br/>after the event"| gone["Deleted"]
```

- **Location.** A search shows areas, never exact places, and has limits: 10 km, 50 results, 200
  searches a day and 60 different people per event. The passenger never sees where the driver
  starts from ([ADR 0005](docs/decisions/0005-location-privacy-model.md)).
- **Contact.** Phone numbers appear only in a confirmed ride, until the event ends, or 2 hours
  later when there is a way back. The app keeps them in memory only.
- **Approval.** A new member waits for a coordinator. Nobody can approve themselves.
- **Adults only.** Children ride on an adult's booking, as a number without names or ages.
- **Blocks and reports.** A block ends the rides of the two and hides them from each other; the
  other person is not told who did it. Only coordinators read reports.
- **Consent.** Terms, privacy, location and church membership are separate consents. Analytics is
  optional.
- **Leaving.** Members can download their data. A deleted account can be restored for 30 days;
  then its personal data is erased, and a restored backup cannot bring it back
  ([ADR 0009](docs/decisions/0009-lgpd.md)).
- **Logs and errors** hold ids only: no names, phones, coordinates or tokens.

The life of an account:

```mermaid
stateDiagram-v2
    [*] --> pending: first sign-in
    pending --> approved: coordinator approves
    pending --> rejected: coordinator rejects
    rejected --> pending: coordinator reopens
    approved --> suspended: coordinator, or consent withdrawn
    suspended --> approved: reactivated
    approved --> deletion_requested: member deletes the account
    suspended --> deletion_requested
    pending --> deletion_requested
    rejected --> deletion_requested
    deletion_requested --> purged: after 30 days
    purged --> [*]
```

A restore within the 30 days brings back the earlier status. Accounts that nobody approved are
erased after 30 days, and rejected ones after a year.

### Sign-in

Members sign in with Google or Apple; the app has no passwords.

```mermaid
sequenceDiagram
    participant App
    participant IdP as Google or Apple
    participant API
    App->>IdP: sign in
    IdP-->>App: signed ID token
    App->>API: ID token
    API->>API: check signature, issuer, audience, age and nonce
    API-->>App: access token (15 min) and refresh token (30 days)
    Note over App,API: Each refresh gives a new refresh token.<br/>Using an old one again ends that session.
    App->>API: request with the access token
    API->>API: is this member approved?
```

On Android, Google's free library sends no nonce, so the API accepts only a token that is at most
5 minutes old ([ADR 0004](docs/decisions/0004-auth-sso-jwt-approval-gate.md)).

## Events, jobs and pushes

A change and the message about it are saved in the same transaction. If the change fails, no
message exists; if the worker is down, the message waits.

```mermaid
flowchart TB
    change["Service saves a change"] -->|"one transaction"| q[["domain_events"]]
    q --> w["Worker"]
    w -->|works| done["Message deleted"]
    w -->|fails| retry["Tried again later,<br/>with growing pauses"]
    retry --> q
    retry -->|"after 5 failures"| dlq[["Dead letters"]]
    dlq --> con["Console: replay or discard"]
    w --> inbox["Inbox in the app"]
    w --> push["Push through Expo"]
    timer["Timer"] -->|"every minute to every day"| w
```

- A message can arrive twice, so every handler can be repeated safely.
- News about one's own rides is sent at once. News about nearby rides and new events waits
  between 22:00 and 07:00, and members can switch it off.
- Push texts never hold names, places or phone numbers. What matters is also in the inbox, so a
  lost push loses nothing.
- Periodic jobs expire unanswered requests, complete rides, delete exact places and old records,
  and check that the rules above still hold
  ([ADR 0008](docs/decisions/0008-domain-events-pgmq-worker.md)).

## Getting started

You need Python 3.14 with [uv](https://docs.astral.sh/uv/), Node 22 with npm, Docker, make and
curl. The app also needs Android Studio's SDK and a JDK, or a build made with EAS.

```sh
cp .env.example .env   # local values; never commit .env
make hooks             # checks before each commit and push
make dev               # database, migrations, API and worker
```

Then:

```sh
curl http://127.0.0.1:8420/ready           # the API is up
curl http://127.0.0.1:8420/api/v1/config   # what the app reads first
```

**The app.** Expo Go does not work, because the app has native modules of its own.

```sh
cd mobile
npm ci
npx expo run:android                       # builds and starts it on an emulator or phone
adb reverse tcp:8420 tcp:8420              # lets the phone reach the local API
```

Signing in needs your own Google client ids, and maps need a Google Maps key. Every variable is
explained in [`.env.example`](.env.example); the app reads its own from `mobile/.env`. Version
0.1.0 of the app is older than the default minimum version, so set `MIN_SUPPORTED_VERSION_ANDROID`
and `MIN_SUPPORTED_VERSION_IOS` to `0.0.1` in `.env` while developing.

**The first admin.** Register in the app, then:

```sh
docker compose exec api python -m app.cli create-admin
```

It asks for the phone number of that account. The console is at <http://localhost:8420/admin>.

| Command           | What it does                                                                       |
| ----------------- | ---------------------------------------------------------------------------------- |
| `make dev`        | Starts the database, the API and the worker                                        |
| `make gates-fast` | Lint, format, types, import rules and unit tests                                   |
| `make gates-full` | All of that, plus integration tests, migrations, coverage, contract and audits     |
| `make contract`   | Writes the OpenAPI contract and the app's client again; run it after an API change |
| `make hooks`      | Installs the git hooks                                                             |

## Quality

[`scripts/ci/gates.sh`](scripts/ci/gates.sh) is the only place where checks are defined. Laptops
and GitHub Actions run the same script, and its thresholds may only rise.

- **Real database.** Integration tests run on PostgreSQL with PostGIS, never on a stand-in. Every
  migration is run forwards and backwards.
- **Coverage.** At least 85% for the backend and 70% for the app, 90% for the app's token handling,
  and 100% for the approval check and the location rules.
- **Contract.** The build fails when the API and the committed contract or client differ.
- **Rules as tests.** Tests fail for a route without the approval check, for an answer with an
  exact place, and for a change that cannot be repeated safely.
- **Security.** gitleaks looks for secrets in the whole history; pip-audit and npm audit check the
  dependencies.

Contributors and coding agents follow [`CLAUDE.md`](CLAUDE.md): one branch and one pull request per
story, green gates before a merge, and a question before any new runtime dependency.

## Deployment

Planned and not built yet ([ADR 0010](docs/decisions/0010-hosting-hetzner-compose.md)): one server
in the EU with Docker Compose, behind a Caddy proxy. The database is never public. Images are built
by GitHub Actions. An encrypted backup leaves the server every night and before each migration, and
a restore is tested every month. The apps are built with EAS.

## Documentation

- [Architecture plan](_bmad-output/arch/CS-000.arch-plan.md) and
  [plan of the app](_bmad-output/arch/CS-003.arch-plan.md)
- [Architecture decision records](docs/decisions/README.md)
- [UX specification](_bmad-output/design/CS-003.ux-spec.md) and
  [design system](_bmad-output/design/DESIGN.md)
- [API contract](contract/openapi.json)
- [Rules for contributors](CLAUDE.md), for the [backend](backend/CLAUDE.md) and for the
  [app](mobile/CLAUDE.md)
