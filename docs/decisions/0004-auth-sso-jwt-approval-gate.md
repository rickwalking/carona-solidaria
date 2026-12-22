# 0004 — Auth: Google + Apple SSO (ID-token verification), JWT + rotating refresh with reuse detection, approval gate

- Status: Accepted
- Date: 2026-12-21
- Deciders: the project lead, architect

## Context and problem statement

Only church members may use the app, and only after a coordinator approves them. We want no
passwords to manage. Apple requires an equivalent privacy-preserving login on iOS when a
third-party login is offered (guideline 4.8). Sessions must survive on a phone for weeks but be
revocable at once on suspension, deletion or token theft.

## Decision drivers

- No password storage or reset flows.
- App Store compliance (4.8 equivalent login, 5.1.1(v) deletion with Apple token revoke).
- Immediate revocation on suspension, deletion or stolen refresh token.
- An approval gate that a new endpoint cannot forget.
- Free libraries where the security trade-off is acceptable (R3).

## Considered options

- Identity: Google + Sign in with Apple, no email/password (chosen at OPEN-3), versus Google
  only, versus adding email/password.
- Google nonce on Android (research R3): R3-A free module, nonce on iOS only plus a short
  token age on Android; R3-B paid Universal module, nonce on all platforms; R3-C a less proven
  free Credential Manager library.
- Session: short-lived access JWT + rotating refresh tokens in families, versus long-lived
  opaque sessions.
- Gate: a per-route dependency plus a structural test, versus a global middleware with an
  exemption list.

## Decision outcome

Chosen: Google + Apple SSO verified server-side, R3-A, access JWT + rotating refresh families,
and `get_approved_user` on every member route checked by a structural test.

- **`POST /auth/sso`** takes `{provider, id_token, nonce?, authorization_code?}` and verifies the
  ID token against the provider JWKS (signature, `iss`, `aud`, `exp`, nonce). JWKS is cached
  24 h; if a provider is unreachable the API returns 503 `provider-unavailable`.
  - **Apple:** nonce and `authorization_code` required. The backend exchanges the code, stores
    the Apple refresh token encrypted (`identities.apple_refresh_token_enc`) for revoke on
    deletion, and verifies Apple's server-to-server notifications.
  - **Google iOS:** nonce required. The free module cannot send it by itself; we patch it (see
    the correction below).
  - **Google Android:** no nonce (free module limitation), but signature, `iss`, `aud` (web,
    iOS and Android client IDs) and `exp` must pass and `iat` must be at most 5 min old.
- **Identity model:** `identities(provider, subject)` unique; the user is created `pending`.
  Phone (BR E.164, confirmed by the coordinator) is the canonical contact because Apple emails
  may be relay addresses. No SMS OTP (EC-M2). Onboarding requires age ≥ 18 and consents.
- **Tokens:** access token 15 min; refresh token 30 days, rotating, stored hashed in families.
  Reuse of a revoked token revokes the whole family. Logout revokes the family. Signing keys
  rotate via `kid` (two active keys).
- **Approval gate:** `get_current_user` (valid token), `get_approved_user` (status approved,
  mandatory on every member route), `require_role("coordinator")`. A pending member gets 403
  `member-not-approved`. A suspended member's refresh returns 401 and revokes the family.
- **Admin:** coordinators sign in to SQLAdmin with Google/Apple web OAuth (coordinator/admin
  roles only), server-side sessions, 12 h timeout, CSRF, fresh re-auth for high-impact actions,
  at most 3 admins, 2-step verification required on their provider accounts.

### Correction (2026-12-21, CS-015)

Research R3 assumed that the free module sends a nonce on iOS. It does not: version 17.0.0 has no
such option, although Google's iOS SDK, which it wraps, does. The decision (R3-A) and the check in
the API stay as they are. Instead:

- `mobile/patches/` adds a `nonce` option to `signIn` on iOS and hands it to Google's SDK. It is
  applied by `patch-package` after every `npm ci`, also on EAS, which installs development
  dependencies and runs install scripts.
- The module is pinned to the exact version of the patch. The install fails when the patch does
  not apply, and `mobile/tests/config/google-sign-in-patch.test.ts` fails when the version, the
  patch or the patched code is missing, so an update cannot drop the nonce unnoticed.
- `expo-crypto` makes the random value and its SHA-256, for Google and Apple.

Not proven until an iOS build runs: see `docs/qa/smoke-checklist.md`, check 1.

### Correction (2026-12-22, seen on an Android emulator)

Signing out of the Google SDK does not empty the token cache of Play Services. A member who signed
out and came back got a 33 minutes old token, and the API refused it, rightly. The limit of 5
minutes stays. The app now clears each token on Android as soon as it has it
(`mobile/src/lib/sign-in/google.ts`), so the next sign-in gets a new one.

## Consequences

### Good

- No passwords, no reset flow, no credential database.
- Revocation is immediate at the family level; a stolen refresh token burns itself on reuse.
- Forgetting the gate on a new route fails CI rather than shipping.

### Bad

- Android Google tokens are not nonce-bound; replay needs a stolen fresh token (≤ 5 min).
  Upgrading to the paid module later leaves the API contract unchanged.
- Apple code exchange adds a secret (`.p8`, Team ID, Key ID) on the server and a 5 min window.
- Prod admin OAuth needs the church domain; sslip.io cannot be verified for Google OAuth (A10).
- We maintain a small patch of the Google module, to be redone with every update of it.

### Neutral

- The plan leaves the JWT signing algorithm and key storage to CS-004. Decided there: HS256,
  because the API both signs and verifies, with keys in `JWT_SIGNING_KEYS` (by `kid`; the first
  signs, all verify). Apple refresh tokens are encrypted with Fernet keys
  (`APPLE_TOKEN_ENCRYPTION_KEYS`, rotated the same way).
- The apps send the raw nonce and give the provider its SHA-256 in lowercase hex.
- For Google the platform comes from the signed `azp`/`aud` claims, never from the request, so
  a caller cannot opt out of the iOS nonce rule.

## Confirmation

- Structural route test: enumerates `app.routes`; every route outside the allowlist (`/auth/*`,
  `/me` GET/PATCH/DELETE/export/restore, `/me/devices`, `/me/notification-preferences`,
  `/health`, `/ready`, public web pages) must return 403 for a pending user (epic AC-3).
- Widening the allowlist requires an ADR (CLAUDE.md rule 2).
- Gherkin "Approval gate" scenarios in plan §12; CS-004 ACs for the encrypted Apple token,
  5 min Android token age and the 503 path.
- Coverage: 100% on the approval gate (ADR 0007). `membership/**` and `core/security.py` are
  `high_risk_areas`.

## Links

- Plan [§6 API contracts](../../_bmad-output/arch/CS-000.arch-plan.md#6-api-contracts-v1-prefix-apiv1)
- Plan [§7 Testing](../../_bmad-output/arch/CS-000.arch-plan.md#7-testing) (approval-gate test)
- Plan [Decision log](../../_bmad-output/arch/CS-000.arch-plan.md#decision-log) (OPEN-3, OPEN-6, R1, R3)
- Related: [0003](0003-mobile-react-native-expo.md), [0007](0007-testing-strategy.md), [0009](0009-lgpd.md)
- Stories: CS-004 (Membership, T3), CS-006 (admin SSO), CS-011 (Apple revoke)
