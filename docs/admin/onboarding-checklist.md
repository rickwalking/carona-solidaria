# Admin console: setup and onboarding

The console is at `/admin` on the API's address. It is for coordinators and admins only. Until
the first section is done, everything under `/admin` answers 404.

## Before launch: the providers

Set the values in the environment only (`.env.example` lists them). Never commit them.

### Google

- [ ] Create a client secret for the **web** client (`GOOGLE_WEB_CLIENT_ID`) and set
      `GOOGLE_WEB_CLIENT_SECRET`.
- [ ] Add the redirect URI `<ADMIN_BASE_URL>/login/google/callback` to that client.
- [ ] **Launch prerequisite:** turn on **Session age claims** for the project (Google Auth
      Platform, advanced settings). Google offers it only to published, verified projects.
      Without it Google leaves `auth_time` out.
- [ ] Test it: sign in, open a member and choose **Suspender** more than 5 minutes later. After
      you confirm your identity, the action must work. If the console says that the provider did
      not confirm a recent sign-in, `auth_time` is missing or old.

### Apple

- [ ] Create a **Services ID**, group it with the app's bundle id, and set `APPLE_SERVICES_ID`.
- [ ] Add the domain, and the return URL `<ADMIN_BASE_URL>/login/apple/callback`.
- [ ] Run the same test as for Google. **Apple does not document `auth_time` for web sign-in**,
      nor a way to ask for a new sign-in. If it is missing, Apple accounts can sign in and do the
      everyday work, but not the high-impact actions. That is on purpose: the console never
      accepts weaker proof. Admins should then use a Google account.

### Both

- [ ] Behind the reverse proxy, set `FORWARDED_ALLOW_IPS` to the address that the API's container
      sees for the proxy (CS-013). If it is wrong, the audit log shows the proxy's address for
      everybody, and all sign-ins share one limit. Check it on **Registro de ações**.
- [ ] Set `ADMIN_BASE_URL`: it ends in `/admin`, and must use https in production.

High-impact actions are: roles, suspend, reactivate, deletion for a member, test accounts and
test events, cancelling an event, and replaying or discarding failed messages.

## Each new coordinator or admin

The app cannot check two-step verification: neither provider reports it. A person must.

- [ ] They registered in the app, and a coordinator who knows them approved the account.
- [ ] Two-step verification is **on** in the account that they sign in with. Ask them to show the
      setting: Google Account → Security → 2-Step Verification, or on an iPhone Settings →
      name → Sign-In & Security → Two-Factor Authentication.
- [ ] They use their own account and device, with a screen lock. Nobody shares an account.
- [ ] They know what the console shows (phones, and birth dates while an account waits), and that
      it must not be copied, photographed or forwarded.
- [ ] They know that every action is recorded with their account, IP address and browser, for a
      year.
- [ ] An admin gave the role in the console: member page → **Mudar papel**. There can be 3
      admins at most.
- [ ] The other admins get a notice of every role that is given to a real member, also when a test account with a role becomes a real one. If one of them did not expect it, they ask the admin who gave it. Nobody is told when a role is taken away.

## The first admin

1. The person registers in the app and accepts the terms.
2. On the server, in the API's environment, run `python -m app.cli create-admin` and type the
   phone number. If two accounts have that number, use `--member-id` with the account's id.
3. The command refuses while there is an active admin. That admin grants the role instead.

Then make a second admin at once. If the only admin loses their Google or Apple account, the
command still refuses, because that admin is still active: nobody can use the high-impact
actions until somebody changes the role in the database by hand.

## When something goes wrong

- **Lost device or account of a coordinator:** an admin opens the member and chooses **Encerrar
  todas as sessões**. The console closes at once, and no device can renew its session in
  the app; a page of the app that is already open can keep working for up to 15 minutes. Suspend the account too,
  if somebody else may have the password.
- **Someone stops coordinating:** an admin sets the role back to member the same day.
- **Twice a year:** the admins go through the people with a role, and check two-step verification
  again.
