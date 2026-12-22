# Carona Solidária

A non-profit app for sharing rides to church events. Members with free seats offer them,
members without a car find a ride, and coordinators keep the group safe. ("Carona" is
Portuguese for a ride you share.)

The app is in Brazilian Portuguese; the code and the documentation are in English.

**Contents:** [Goals](#goals) · [What it does](#what-it-does) ·
[Screenshots](#screenshots) · [Status](#status) · [Architecture](#architecture) · [How a ride works](#how-a-ride-works) ·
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

## Screenshots

The real app and console, with made-up people and a made-up church. The colour and the church's
name come from configuration.

<table>
  <tr>
    <td align="center" valign="top" width="25%"><img src="docs/images/screens/events.png" alt="The next ride and the coming events" width="200"><br>The next ride and the coming events</td>
    <td align="center" valign="top" width="25%"><img src="docs/images/screens/event.png" alt="An event and the rides offered" width="200"><br>An event and the rides offered</td>
    <td align="center" valign="top" width="25%"><img src="docs/images/screens/map.png" alt="Rides on the map: areas, never addresses" width="200"><br>Rides on the map: areas, never addresses</td>
    <td align="center" valign="top" width="25%"><img src="docs/images/screens/offer.png" alt="A ride, before asking for a seat" width="200"><br>A ride, before asking for a seat</td>
  </tr>
  <tr>
    <td align="center" valign="top" width="25%"><img src="docs/images/screens/new-offer.png" alt="Offering seats" width="200"><br>Offering seats</td>
    <td align="center" valign="top" width="25%"><img src="docs/images/screens/booking.png" alt="A confirmed ride, with the contact" width="200"><br>A confirmed ride, with the contact</td>
    <td align="center" valign="top" width="25%"><img src="docs/images/screens/manage.png" alt="The driver's view, with the pickup point" width="200"><br>The driver's view, with the pickup point</td>
    <td align="center" valign="top" width="25%"><img src="docs/images/screens/rides.png" alt="All of my rides" width="200"><br>All of my rides</td>
  </tr>
</table>

The web console, where coordinators approve new members:

<img src="docs/images/screens/console.png" alt="The console, with three members waiting for approval" width="830">

## Status

The project is in development and has not been released yet.

| Part                                                       | State       |
| ---------------------------------------------------------- | ----------- |
| Sign-in, onboarding, approval, account deletion and export | Built       |
| Events, offers, requests, bookings, nearby search          | Built       |
| Notifications and inbox                                    | Built       |
| Coordinator console                                        | Built       |
| Blocks, reports and no-shows: API and console              | Built       |
| Blocks, reports and no-shows: screens in the app           | Built       |
| Repeating an offer, ride reminders                         | Built       |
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

<img src="docs/images/diagrams/architecture.png" alt="The app talks to the API over HTTPS. The API, the coordinator console and the worker share one PostgreSQL database. Google, Apple, Expo and Sentry are outside services" width="795">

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

<img src="docs/images/diagrams/backend-contexts.png" alt="The caronas context asks membership and events for permission. All three publish events to a queue that notifications reads" width="793">

Inside a context every request takes the same way:

<img src="docs/images/diagrams/backend-layers.png" alt="A request goes from router to service, then to models, repository and queue" width="794">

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

<img src="docs/images/diagrams/mobile-layers.png" alt="Routes use features. Features use the design system, libraries, texts and the generated API client" width="794">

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
| `docs/images/`        | Screenshots and diagrams, with the diagrams' Mermaid sources   |
| `docs/qa/`            | What a person has to try on a real phone                       |
| `_bmad-output/`       | Architecture plans, UX specification and design                |
| `_bmad/harness.yaml`  | How work is checked: tiers, high-risk areas, gates             |

## How a ride works

A ride starts from either side: a passenger asks for a seat, or a driver invites somebody who
published a request. The other one always has to accept.

<img src="docs/images/diagrams/ride-sequence.png" alt="A driver offers seats, a passenger asks for one, the driver accepts, and only then both can open the contact" width="672">

The life of a booking:

<img src="docs/images/diagrams/booking-states.png" alt="States of a booking: pending, accepted, declined, expired, cancelled, completed" width="764">

`cancelled` is stored as `cancelled_by_driver` or `cancelled_by_passenger`. A cancelled event, a
suspension or a block also ends the rides it affects.

## Data model

The main tables. Queues, sessions, quotas and the audit log are left out.

Events, rides and who takes part in them:

<img src="docs/images/diagrams/data-model-rides.png" alt="Tables for events, offers, requests, bookings and commitments, with their columns and relations" width="830">

What belongs to a member:

<img src="docs/images/diagrams/data-model-members.png" alt="The users table and its identities, consents, location, blocks, reports and notices" width="830">

## Privacy and safety

The app handles where people live and which church they go to, which Brazilian law (LGPD) treats
as sensitive. Privacy is therefore part of the design, not a setting.

<img src="docs/images/diagrams/location-privacy.png" alt="Others see the centre of a 500 m cell. Only the driver of a confirmed passenger gets the exact place, which is deleted after the event" width="795">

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

<img src="docs/images/diagrams/account-states.png" alt="States of an account: pending, approved, rejected, suspended, deletion requested, purged" width="779">

A restore within the 30 days brings back the earlier status. Accounts that nobody approved are
erased after 30 days, and rejected ones after a year.

### Sign-in

Members sign in with Google or Apple; the app has no passwords.

<img src="docs/images/diagrams/sign-in.png" alt="The app gets a signed token from Google or Apple and exchanges it for the API's own tokens" width="692">

On Android, Google's free library sends no nonce, so the API accepts only a token that is at most
5 minutes old ([ADR 0004](docs/decisions/0004-auth-sso-jwt-approval-gate.md)).

## Events, jobs and pushes

A change and the message about it are saved in the same transaction. If the change fails, no
message exists; if the worker is down, the message waits.

<img src="docs/images/diagrams/events-and-jobs.png" alt="A change and its message are saved together. The worker delivers the message, tries again after a failure, and keeps dead letters for the console" width="712">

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

The diagrams on this page are images, so that they look the same everywhere. After editing a
source in `docs/images/diagrams/`, draw it again from that folder:

```sh
npx -y @mermaid-js/mermaid-cli -c config.json -b white -s 2 -i sign-in.mmd -o sign-in.png
```

- [Architecture plan](_bmad-output/arch/CS-000.arch-plan.md) and
  [plan of the app](_bmad-output/arch/CS-003.arch-plan.md)
- [Architecture decision records](docs/decisions/README.md)
- [UX specification](_bmad-output/design/CS-003.ux-spec.md) and
  [design system](_bmad-output/design/DESIGN.md)
- [API contract](contract/openapi.json)
- [Rules for contributors](CLAUDE.md), for the [backend](backend/CLAUDE.md) and for the
  [app](mobile/CLAUDE.md)
