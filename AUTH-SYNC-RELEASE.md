# TIIN: iOS Google login and session persistence

## Root cause

The installed iOS PWA and the Safari authentication window can have separate
localStorage. A successful Safari login does not authenticate the installed PWA.
`persistSession: true` alone cannot bridge those storage containers.

## Implemented flow

1. TIIN creates a short-lived challenge and stores a random claim secret locally.
2. Supabase PKCE stores its code verifier in the initiating TIIN instance.
3. Google/email return to the production origin with a PKCE authorization code.
4. A separate Safari callback relays only the code, without creating a Safari session.
5. When the installed app resumes (visibility/pageshow/focus or restart), it retrieves
   the code using the device secret and exchanges it using its original verifier.
6. Supabase persists and refreshes the resulting session in TIIN localStorage.
7. The relay record is acknowledged/deleted. Incomplete records expire after 10 min.

No tokens, passwords or financial documents are stored in the relay. Frontend roles
have no table privileges and no RLS policies on the service-only relay table.
The Edge Function disables gateway JWT verification because users are not yet
signed in; it instead uses unpredictable challenge capabilities, hashed device
claim secrets, expiration, one-write completion and restricted origin.

The `auth_pkce_handoffs` table is separate from the old unused `auth_handoffs`.
Do not delete or migrate customer finance data when applying its SQL.

## Data preservation and sync

- Migration remains explicit; requires a local backup and server readback.
- Account migration markers and synchronization baselines are user-scoped.
- Empty cloud data cannot replace local financial history.
- Downloaded records do not enter the upload queue.
- In-flight local edits remain queued; optimistic version checks prevent blind overwrites.
- Array edits/deletes/additions are applied by ID relative to each device's baseline.
- Resume/online/30-second checks download cloud changes; balance anchors sync as data.
- All Supabase API calls are deferred outside auth-state callback locks.
- Google and email both use the same safe return flow. Email provider sending limits
  remain configured server limits, not an application login fix.

## Checks

Run `node tests/auth-sync.test.cjs` for regression scenarios.
Run `node tests/live-auth-relay.cjs` for deployed relay security/lifecycle and OAuth initiation.
The latter creates only a disposable fake authorization-code challenge, then deletes it.

Physical iPhone acceptance (requires user Google approval):
1. Start Google sign-in in installed TIIN, select the account.
2. Safari shows "Вход подтверждён". Close its window with × / return via app switcher.
3. TIIN shows the account avatar and, if needed, the explicit local migration screen.
4. Confirm migration once, check count/balance/history on the phone and laptop.
5. Force-close/reopen TIIN; verify the avatar and data remain, then add/edit/delete
   a test entry and verify it on the other device (remove it afterward).

Do not claim physical iOS or real-user Google-login verification from Node tests.

## Email and Mac sync review (not released)

- Supabase project `tiin` (`jtxewfrdlaygwsxhxtwg`) was reported `INACTIVE` by the
  project API on 18 December 2026. No code change can make its Auth and database
  endpoints respond while the existing project remains inactive. No project
  restoration, schema change, user creation or production deployment was made.
- The Mac settings screen now reads the current Auth session instead of the
  retired `tiin_user` key. Its sync button invokes the actual sync flow; it no
  longer claims a sync started when nothing happened.
- Email link requests set `shouldCreateUser: false` to avoid creating a new
  account. If the relay is unavailable, a desktop browser can use a direct PKCE
  callback in the same browser. The installed iOS PWA still requires the relay.
- Cloud downloads detect local edits even if an older write bypassed the queue,
  require a recovery snapshot before changing existing finance data, and leave
  untracked local edits queued for reconciliation. First migration applies a
  merged document locally only after its cloud copy is verified.
- After an already-confirmed migration, a local document missing from a restored
  cloud snapshot is backed up and queued for upload. Missing cloud rows never
  mean delete. An explicit local removal instead queues a versioned tombstone;
  a remote tombstone only removes an unchanged local document after a snapshot.
  If the remote document changed since the deleting device's baseline, deletion
  stays pending for review. Edits made during upload remain queued.

Safe release order: export and retain a backup from the phone first; do not
sign out, delete or reinstall the phone app. Restore the **existing** Supabase
project separately after review. Check Auth/email redirect configuration,
`profiles`/`sync_documents` access and the existing user's identity without
creating a new account. Review and test this branch in an isolated preview
without moving phone data. After the user approves production deployment,
confirm the phone's local record count and balance, sign in with the same
existing identity, explicitly migrate the phone copy, verify server readback,
then sign in on Mac and compare record count, history and balance. If any
count differs, stop and keep both local copies; do not sign out or reinstall.

Live Auth and two-device tests are blocked while the project is inactive. The
`tests/live-auth-relay.cjs` check was intentionally not run because it writes
a temporary challenge to the existing project's relay.

The external phone export remains essential: the in-app recovery snapshot is a
single rolling local copy. Before a live rollout, check the production-served
client version, the restored cloud document inventory (including months that
exist only on the phone), and the same existing user ID on both devices.
