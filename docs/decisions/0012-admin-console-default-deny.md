# 0012 — Admin console: one allowlist entry for `/admin`, with its own default-deny session gate inside the mount

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead (approved 2026-12-21), architect

## Context and problem statement

ADR 0004 requires `get_approved_user` on every route outside an exact allowlist
(`PUBLIC_ROUTES` in `backend/tests/helpers/route_gate.py`), and a structural test enforces it.
CS-006 adds the coordinators' console, a mounted sub-application at `/admin`. The structural
test sees a mount as one entry that takes any method, and cannot look for a FastAPI dependency
inside it. The console is the most privileged surface of the app, so an exception for the whole
mount must not turn into an exception for the routes in it.

## Decision drivers

- A new console route that nobody thought about must be closed, not open.
- The allowlist change must be as small as possible, and visible in review.
- Losing the role, a suspension or a deletion must end the access at once.

## Considered options

- One allowlist entry for the mount, and a second default-deny test over what is inside it.
- List each console path in the allowlist. Every new page would then need an allowlist change,
  which trains people to edit the list, and it still proves nothing about the pages.
- Use `get_approved_user` inside the console.
- A separate service with its own host.

## Decision outcome

Chosen option: the single entry `("*", "/admin")`, plus default deny inside the mount.

`get_approved_user` cannot apply. It is a FastAPI dependency that reads a bearer access token,
and the console's pages are Starlette routes that a browser opens with a cookie. It would also
be too weak: it lets in every approved member, for the 15 minutes that a token lives.

What protects the mount instead:

- **Every page and action is declared with `@page` or `@action`** (`app/admin/routing.py`).
  Our session check runs before each of them and reads the member again on every request. SQLAdmin's
  own model pages are removed, and an import contract keeps the console away from repositories:
  no route edits a table.
- **Server-side sessions** (`admin_sessions`, 12 h). The cookie is a random token, stored as a
  hash. A session works only while its member is an approved coordinator or admin, and every way
  of losing that also revokes it.
- **A session that ends during a request ends the request.** The session, the role and the age of
  the sign-in are checked again after the form has arrived, and once more under the member's lock
  just before the commit.
- **Writes** need the page's CSRF token, and are refused if the browser names another `Origin`.
  High-impact ones need a sign-in of the last 5 minutes, as signed by the provider in `auth_time`. If the
  provider does not say, the action is refused.
- **Every action writes `admin_audit_log`** in the same transaction, or does not happen.
- **Off by default:** without the console's address and a provider's web credentials, everything
  under `/admin` answers 404.

## Consequences

### Good

- The allowlist grows by one entry, and the routes inside are held to a stricter rule than the
  member routes.

### Bad

- There are two gates to understand, and the second one is code of ours.
- The console depends on SQLAdmin's internal route list, so an upgrade can break it. The test
  fails if an upgrade adds a route.

### Neutral

- Static assets of SQLAdmin (CSS, fonts) are public. They hold nothing of ours.

## Confirmation

`backend/tests/integration/test_admin_gate.py` lists every route and method inside the mount and
calls each one without a session, and with an invented, expired, signed-out, demoted and
suspended one. The only answers other than "sign in" come from an exact list: the sign-in page,
its start, its callback, and the static assets. The test also plants an unlisted route and
checks that it is caught. Which actions need a fresh sign-in and which are for admins only are
exact lists too. Changing any of them, or `PUBLIC_ROUTES`, needs an ADR.

## Links

- Plan section 7, and OPEN-6 in the decision log: `_bmad-output/arch/CS-000.arch-plan.md`
- Related: [0004](0004-auth-sso-jwt-approval-gate.md), [0009](0009-lgpd.md)
- Stories: CS-006
