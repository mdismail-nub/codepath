# Verification — CodePath foundation phase

Date: 2026-12-02

## Checks run

| Check | Command | Result |
| --- | --- | --- |
| TypeScript typecheck | `npm run typecheck` (`tsc --noEmit -p tsconfig.app.json`) | ✅ Pass (0 errors) |
| Production build | `npm run build` (`tsc -b && vite build`) | ✅ Pass — 66 modules, `dist/` emitted |
| Preview smoke test | `vite preview` + `curl` | ✅ `200` on `/`, `/problems`, `/login`, `/admin`; correct `<title>` and `#root` mount point in served HTML |
| Routes present | `src/App.tsx` | ✅ 13 routes: `/`, `/login`, `/register`, `/problems`, `/problems/:id`, `/contests`, `/contests/:id`, `/dashboard`, `/profile`, `/admin`, `*` |
| Auth wiring | `src/contexts/AuthContext.tsx`, `src/lib/firebase.ts` | ✅ Real Firebase Auth (`createUserWithEmailAndPassword`, `signInWithEmailAndPassword`, `onAuthStateChanged`); role loaded from `users/{uid}`; registration always writes `role: "participant"` with no client role input |
| Role enforcement | `src/components/ProtectedRoute.tsx`, `firestore.rules` | ✅ `RequireAuth` guards `/dashboard` and `/profile`; `RequireAdmin` guards `/admin` (participants redirect to `/dashboard`). Firestore rules additionally force `role == "participant"` on self-created profiles and gate all problem/contest writes behind the stored admin role |
| Stats source | `src/lib/queries.ts` | ✅ All dashboard/admin/landing stats come from live Firestore queries (`getCountFromServer`, submission queries) — no hardcoded statistics |
| Secrets | grep for API keys / `.env` | ✅ `.env.example` contains placeholder values only; no real credentials anywhere in the repo; `.env` is gitignored |

## Live verification with the real Firebase project (2026-12-02)

Project: **CodePath** (`codepath-3c65b`, Spark/free, Analytics OFF). Config is in
`.env` (gitignored); `.env.example` still holds placeholders only.

Run with `npm run verify-auth` (`scripts/verify-auth.mjs`). It registers a
throwaway user, exercises the same calls the app makes, then deletes the test
user. Result: **5 of 7 checks passed.**

| Check | Result |
| --- | --- |
| Register (`createUserWithEmailAndPassword`) | ✅ PASS — test user created (uid `YL3gFIHuSfYgNGrCxOXZMgz4iLl1`) |
| Create `users/{uid}` profile with role `participant` | ❌ FAIL — `permission-denied` |
| Read profile back, confirm role is `participant` | ❌ FAIL — `permission-denied` |
| Participant cannot create a problem (admin-only write) | ✅ PASS — `permission-denied` (see caveat below) |
| Log out (`signOut`) | ✅ PASS |
| Log in (`signInWithEmailAndPassword`) | ✅ PASS |
| Log out again | ✅ PASS |

**Why the two failures:** the Firestore database is still running the
production-mode default rules (`allow read, write: if false`), because
`firestore.rules` has not been published to the project yet. Every Firestore
read/write is denied — including the legitimate profile creation the app does
on registration. This is not an app bug: Auth works end-to-end, and the app
code is correct. **Publishing the rules is the one remaining step before the
full flow works.**

Caveat on the "participant cannot create a problem" PASS: it passed because
*all* writes are currently denied, not because role enforcement was exercised.
That check must be re-run after the rules are published to prove the role
rules (rather than the deny-all default) are doing the rejecting.

**Cleanup:** the test Auth user was deleted via the client SDK
(`deleteUser`). The profile document was never created (its write was
denied), so there is no leftover Firestore data. No demo/seed data was
written to this project.

**Admin-route blocking in the UI** (`RequireAdmin` redirecting participants
from `/admin` to `/dashboard`) was verified by code inspection only — it
needs a signed-in participant session in a real browser run, which also
depends on the rules being published first (the guard reads the profile doc).

## Firestore rules — NOT yet published (action needed)

Publishing was not possible from this environment:

- `firebase` CLI is not installed, and there is no stored Firebase login
  (`~/.config/configstore/firebase-tools.json` absent), no `gcloud`, and no
  `GOOGLE_APPLICATION_CREDENTIALS`.
- `firebase login` requires an interactive browser OAuth flow, which this
  environment cannot complete.

To publish, from any machine where the Firebase CLI is logged in as a project
owner/member (or from the Firebase console → Firestore → Rules → paste and
Publish):

```bash
cd ~/workspace/codepath
firebase deploy --only firestore:rules --project codepath-3c65b
```

After publishing, re-run `npm run verify-auth` (expect 7/7) and then
`npm run seed` for the demo problems/contests.

## What is still not verified (pending rules publish)

Live registration, login, and logout **were** verified against the real
project (see above). Still outstanding, blocked only on publishing
`firestore.rules`:

1. Profile-doc creation on registration and role read-back (`npm run verify-auth` should reach 7/7).
2. Role-based Firestore enforcement (participant write rejection *by the rules*, not the deny-all default).
3. `npm run seed` for demo problems/contests.
4. A browser run of `npm run dev`: register, log out, log back in, browse
   problems/contests, submit a solution (stored as `pending`), confirm
   `/admin` redirects a participant to `/dashboard`, and — after promoting
   the account to `admin` in the console — create a problem and a contest
   from the admin dashboard.

## Known limitations of this phase (by design)

- No judging engine: submissions are stored with status `pending`; no verdicts are produced.
- No live contest scoring/standings beyond the participant list.
- Contests are created with an empty problem list (attaching problems comes in a later phase).
- No email verification or password reset flows yet.

## Post-rules update (2026-12-02, after rules published)

- `npm run verify-auth`: **7/7 checks passed** — register, profile create with role
  `participant`, profile read-back, participant blocked from creating a problem
  (now genuinely by the role rules), logout, login, logout again.
- Seed script fixed to sign in as admin (`SEED_ADMIN_EMAIL` /
  `SEED_ADMIN_PASSWORD` in `.env`, gitignored); admin account created in the
  Firebase console for mdismailpcc0@gmail.com (role `admin`).
- `npm run seed`: **8 demo problems + 4 demo contests** live in Firestore.
- Leftover test profile doc from the first verify-auth run was deleted from
  the console; `users` now holds only the admin document.
- Still open: UI-level browser check of the participant → `/admin` redirect
  and the admin create forms. Needs the app on a public URL (deploy) or a
  local dev run in a browser that can reach this machine.

---

# Prompt 2 — Problem Management System (2026-12-02)

## What was built

- **Data model** (`src/lib/types.ts`): `Problem` now carries `problemCode`
  (unique, e.g. `CP-1001`), `inputFormat`, `outputFormat`, `constraints`,
  `sampleTestCases` (with explanations, on the problem document),
  `points`, `status` (`draft` | `published` | `unpublished`), `createdBy`,
  `updatedAt`, and denormalised `sampleTestCaseCount` /
  `hiddenTestCaseCount`. Hidden cases are a separate type (`HiddenTestCase`).
- **Firestore rules** (`firestore.rules`): problems are publicly readable
  only when `status == 'published'`; drafts/unpublished are admin-only.
  `problems/{id}/hiddenTestCases` is admin-only for read and write. Sample
  cases live on the problem document, so no extra rule is needed for them.
- **Problem library** (`src/pages/ProblemsPage.tsx`): table with problem ID,
  title, difficulty badge, tags, acceptance rate, total submissions, and
  per-user solved status (Solved / Attempted / —, from accepted submissions).
  Search by title or problem ID, difficulty + topic filters, sorting (newest,
  title, difficulty, acceptance, submissions), pagination (10/page).
  Admins see all statuses with a status badge and a status filter.
- **Problem detail** (`src/pages/ProblemDetailPage.tsx`): two-column layout —
  full statement (description, input/output format, constraints, sample cases
  with explanations) on the left; limits/points card + submit form on the
  right. Solved/attempted badges for the signed-in user. Drafts/unpublished
  show a "not available" state to participants; admins see a preview banner
  with an Edit link. Hidden test cases are never rendered.
- **Admin management** (`src/pages/AdminProblemsPage.tsx`,
  `src/components/ProblemForm.tsx`, `src/components/ConfirmModal.tsx`):
  list with edit / publish-unpublish / delete (styled confirmation modal),
  create/edit form with inline validation (title, description, problemCode
  required + unique, ≥1 sample case, limits > 0, points ≥ 0), auto-suggested
  problem code, tag chips, sample cases (input/output/explanation, move to
  hidden) and hidden cases (paste, per-field file upload, bulk `.in`/`.out`
  pair upload, move to sample). Reachable from the Admin dashboard
  "Problems" tab and the `/admin/problems` route.
- **Seed** (`scripts/seed.mjs`): the 8 demo problems now carry the full new
  fields (CP-1001…CP-1008, full statement sections, 2 samples + 2 hidden
  each, points, published, `isDemo: true`). Upsert by slug (problems) and
  title (contests) with deterministic hidden-case ids — re-running does not
  duplicate. Verified: exactly 8 problems in Firestore, all demo, no
  duplicates, no stray test problems.

## Checks run

| Check | Command | Result |
| --- | --- | --- |
| TypeScript typecheck | `npm run typecheck` | ✅ Pass (0 errors) |
| Production build | `npm run build` | ✅ Pass |
| Preview smoke test | `vite preview` + `curl` | ✅ 200 on `/`, `/problems`, `/login`, `/admin`, `/admin/problems` |
| Live verification | `npm run verify-problems` | ⚠️ 10/15 — see below |

## Live verification — `npm run verify-problems` (2026-12-02): 10/15

Passing: admin creates a draft problem; participant registration/profile;
participant create-problem rejected; library query excludes drafts;
admin publish; participant reads published problem + samples; library query
includes it once published; admin edit (title + points); admin unpublish;
admin deletes the problem document. Cleanup removed the throwaway participant
and its profile; no test data remains.

Failing — all five depend on the updated `firestore.rules`, which are NOT
yet published (the live project still runs the phase-1 rules):

| Check | Why it fails today |
| --- | --- |
| admin: create 2 hidden test cases | Phase-1 rules have no match for the `hiddenTestCases` subcollection → permission-denied |
| participant: hidden test case read rejected | No hidden cases exist to read (consequence of the above) |
| participant: draft problem read rejected | Phase-1 rules allow public read of ALL problems |
| participant: unpublished problem read rejected | Same as above |
| admin: delete hidden test cases | Cannot list the subcollection under phase-1 rules |

After publishing the updated rules, re-run `npm run verify-problems`
(expect 15/15) and `npm run seed` (writes the 16 demo hidden test cases —
the seed currently warns and exits non-zero for that step only).

## Known transient inconsistency (until rules are published + seed re-run)

The seeded problem documents already carry `hiddenTestCaseCount: 2`, but the
hidden-case documents themselves could not be written yet. The admin
problems list therefore shows "2 hidden" while the hidden-case editor loads
0 cases for a demo problem. This resolves itself on the post-publish seed
re-run; no action beyond that is needed.

## What is still not verified (pending rules publish + browser)

1. `npm run verify-problems` at 15/15 after the rules publish.
2. A browser run: library search/filter/sort/pagination, problem detail
   rendering, admin create/edit/publish/delete flows in the UI, and the
   participant → draft "not available" state. Needs a public URL (deploy)
   or a local dev run in a browser that can reach this machine.

## Prompt 2 update (2026-12-02, after phase-2 rules published)

- Updated `firestore.rules` published (published-only problem reads,
  admin-only `hiddenTestCases` subcollection).
- `npm run verify-problems`: **15/15 checks passed** — admin create/publish/
  edit/unpublish/delete, participant blocked from creating problems, from
  reading drafts/unpublished problems, and from reading hidden test cases;
  participant can read published problems + samples; library query excludes
  drafts and includes published problems.
- `npm run seed` re-run: 8 demo problems + 4 demo contests live, hidden demo
  cases now written (resolves the earlier "2 hidden / 0 loaded" mismatch).
- Still open: UI-level browser check of library search/filter/sort/pagination,
  detail rendering, and admin forms in the browser — needs a public URL
  (deploy) or a local dev run in a browser that can reach this machine.

## Dashboard bug found by live UI check (2026-12-02) — FIXED

- Symptom (found in the browser click-through): participant dashboard showed
  "Could not load your dashboard. Please try again later." with all stats 0,
  for every signed-in user; landing stats stayed on "Loading…".
- Root cause: `fetchUserSubmissions` combined `where(userId)` with
  `orderBy(createdAt)`, which needs a composite Firestore index that did not
  exist. The query threw, `Promise.all` in DashboardPage rejected, and the
  whole dashboard errored. The landing page had the same all-or-nothing
  shape, and its user/submission counts are denied for signed-out visitors
  by the rules, so it failed for visitors too.
- Fix: `fetchUserSubmissions` now fetches with the single-field filter and
  sorts newest-first client-side (no composite index needed); DashboardPage
  and LandingPage load each section independently with per-query fallbacks
  (a failed section no longer blanks the page); landing counts unavailable
  counts as "—"; problems are counted through the published-only filter.
- `npm run verify-dashboard` (new): **11/11 checks passed** — dashboard
  queries as admin and as a throwaway participant, landing public queries
  signed out (8 problems, 4 contests), user count correctly denied.

## Prompt 3 update (2026-12-02) — judge engine + offline token verification

### What was built
- Monaco editor on the problem page (starter code per language, theme sync,
  adjustable size, format action), Run (samples) vs Submit (hidden suite),
  submission history page `/submissions` (verdict/problem filters, own-source
  viewing), serverless judge `api/judge/run.ts` on public Judge0
  (ce.judge0.com), verdicts Accepted / Wrong Answer / Time Limit Exceeded /
  Memory Limit Exceeded / Compilation Error / Runtime Error / Pending /
  Judging / Internal Error. Submissions update stays admin-only in
  firestore.rules — the judge service user is an admin and performs verdict
  write-backs; no rule change was needed.

### The tokeninfo fix (user-reported: repeated approval prompts)
- The judge function originally verified caller ID tokens via Google's
  tokeninfo endpoint on every request. During local testing that prompted
  the user for approval on every submission, and the user denied those
  calls. The verifier was replaced with OFFLINE verification:
  `verifyJwtWithJwks` checks the RS256 signature locally against Google's
  public JWKS (fetched once per process, cached in memory, refreshed only
  on unknown `kid`), plus iss / aud / exp checks, using only node:crypto
  (no JWT library). Verification results are also cached per token hash.
  If the keys cannot be fetched, auth fails closed (401). No code in the
  repo calls tokeninfo any more (only comments mention it, as history).
- Local verification makes ZERO Google calls: no tokeninfo, no Identity
  Toolkit sign-in, no Firestore access from local scripts. The only
  network calls in `npm run verify-judge` (local mode) go to the public
  Judge0 API, which needs no credentials.

### Local verification — `npm run verify-judge` (no argument): 39/39 passed
- Offline JWT verifier unit test (local RSA key pair, locally built JWKS,
  no network): valid token verifies; wrong aud, wrong iss, expired token,
  unknown kid, tampered payload, tampered signature, and alg=none all
  rejected — 8/8.
- Verdict mapping / output normalisation: 8/8 (incl. Python SyntaxError ->
  Compilation Error and memory-limit text -> MLE).
- Submit payload shape: 5/5 — no hidden input/output strings, no stdout
  or expected_output fields in per-case entries; verdict/time/memory/score
  preserved.
- Live Judge0 scenarios on Two Sum sample 1, five scenarios x three
  languages (Python 3, C++17, Java 17): 15/15 — correct -> Accepted,
  wrong -> Wrong Answer, compile error -> Compilation Error, infinite
  loop -> Time Limit Exceeded (~1.1 s at the 1000 ms limit), runtime
  error -> Runtime Error. Judge0 language ids confirmed live: C++17 = 54,
  Python 3 = 71, Java 17 = 91.
- MLE probe: 2/2 — Python and C++ programs killed by the OOM killer
  exactly at the 256 MB limit are now reported as Memory Limit Exceeded
  (262144 KB). Judge0 has no MLE status id; detection is via the
  memory-at-limit + "Killed" heuristic plus the stderr-text check.
- `npm run typecheck` pass, `npm run build` pass, `api/judge/run.ts`
  typechecks standalone, local serve smoke test: GET /api/judge/run -> 405,
  POST without token -> 401 `{"error":"Missing sign-in token."}`.

### Still needs a PRODUCTION check (not run in this environment)
Run after deploy (parent agent): `npm run verify-judge -- https://codepath-seven-tau.vercel.app`
with the Vercel env vars `JUDGE_SERVICE_EMAIL` / `JUDGE_SERVICE_PASSWORD`
set on the project. It covers, as the admin caller:
1. Caller token verification against Google's LIVE JWKS (cold-start fetch
   + cache) — a real signed-in Run/Submit must succeed, and a forged /
   expired token must be rejected with 401.
2. Judge service sign-in + hidden-case fetch from Firestore (service user
   judge@codepath.app, admin role) — Submit must judge against the hidden
   suite without the client ever seeing hidden inputs/outputs.
3. The five scenarios end to end through the deployed function, in
   Python 3, C++17 and Java 17, with submission documents updated to the
   real verdicts (and the hidden-leak assertion on submit responses).
4. Judge-service failure behaviour: with Judge0 unreachable, the caller
   gets HTTP 502 and the submission is marked `internal-error` — never a
   fake Accepted. (Not triggered live yet.)
5. Rate limiting: 11 rapid requests from one caller -> the 11th is 429.
6. UI click-through on the deployed site: Monaco editor on a problem page,
   Run samples, Submit, and the /submissions history page in a real
   browser.

---

# Prompt 4 — Contest Management System (2026-12-02)

## What was built

- **Data model** (`src/lib/types.ts`): `Contest` now carries `lifecycle`
  (`draft` | `published` | `cancelled`), `visibility` (`public` |
  `private`), `registrationDeadline`, `bannerUrl` (URL only), `accessCodeHash`
  / `passwordHash` (SHA-256 only, never plaintext), and `contestProblems`
  (`{problemId, letter, points, order, availableAt}`); the legacy
  `problemIds` array is kept in sync. `ContestParticipant` gains `email`
  (stored at join time for CSV export). Old documents without the new
  fields are treated as published/public by the mapping code.
- **Asia/Dhaka times** (`src/lib/time.ts`): `dhakaWallToDate` converts a
  `datetime-local` wall-time string to a Date as Asia/Dhaka wall time
  (via `Intl.DateTimeFormat` with `timeZone: 'Asia/Dhaka'`), `formatDhaka`
  renders Timestamps with an explicit "(Asia/Dhaka)" label, and
  `toDatetimeLocalDhaka` formats a Timestamp back for edit forms. No
  contest time ever goes through `new Date(value)` alone.
- **Pure contest logic** (`src/lib/contests.ts`): letter assignment
  (A…Z, AA…), order/points normalisation, live display status from
  lifecycle + times (the stored `status` field is no longer trusted),
  the leaderboard computation (distinct-problem points, first Accepted
  only, in-window only; tie-break by earliest last counted Accepted),
  contest submission counting, participant CSV building, access-code
  generation (8 chars, unambiguous alphabet), SHA-256 hashing/verification
  (WebCrypto; codes case-insensitive, passwords case-sensitive),
  invitation-link building (`?code=` param), and a clipboard helper with
  a fallback.
- **Creation wizard** (`src/components/ContestWizard.tsx`): four steps —
  Details, Schedule, Problems, Access. Duration/end stay in sync;
  validation enforces end > start, deadline < start, duration ≥ 15 min.
  Save as draft / Publish on create; Save changes on edit (keeping the
  lifecycle). Editing a running contest shows a warning and requires a
  `ConfirmModal` confirmation. The generated access code is returned to
  the caller and shown exactly once — never persisted.
- **Problem picker** (`src/components/ContestProblemPicker.tsx`):
  searchable add/remove, move up/down, per-problem points, optional
  unlock time, auto letters; "Create new problem" reuses `ProblemForm`
  in a modal.
- **Admin contest dashboard** (`src/pages/AdminContestPage.tsx`,
  `/admin/contests/:id`): live status/times, participant/submission/
  accepted counts, live leaderboard + submissions monitor via
  `onSnapshot`, controls (publish, save as draft, start now, end now,
  cancel, delete, edit, regenerate access code) — destructive and
  mid-contest actions behind `ConfirmModal` — invitation link copy, and
  participant management (search, profile details, remove with
  confirmation, CSV download).
- **Admin dashboard** (`src/pages/AdminDashboard.tsx`): new Contests tab
  listing every contest with lifecycle/status badges and Manage links;
  the old basic create form is replaced by the wizard, whose success
  panel shows the invitation link and the access code once.
- **Participant contest page** (`src/pages/ContestDetailPage.tsx`,
  rewritten): banner, countdown, Dhaka times, problems with letters/
  points/unlock states, private lock screen (access code or password,
  `?code=` pre-fill, remembered unlock per session, admins bypass),
  join guards (registration deadline, ended, duplicate via the
  deterministic participant id `{contestId}_{userId}`), copy invitation
  link, and standings (full leaderboard for admins; participant list +
  own points for participants — see the limitation below).
- **Public list** (`src/pages/ContestsPage.tsx`, `LandingPage`,
  `DashboardPage`): `fetchPublicContests()` filters on
  `lifecycle == 'published'` and `visibility == 'public'` (two equality
  filters, no composite index; client-side sort by start time), so
  drafts and private contests never appear. Status filters and cards use
  the computed display status and Dhaka times.
- **Firestore rules** (`firestore.rules`, NOT yet published): drafts and
  cancelled contests admin-only; published public contests readable by
  anyone; published private contests readable by signed-in users and
  admins; pre-Prompt-4 documents without lifecycle/visibility stay
  readable by anyone (their old behaviour). Participant creation now
  requires the documented fields (contestId, displayName, email,
  joinedAt as a timestamp) plus `userId == auth.uid`. Problems, hidden
  test cases, and submissions rules are untouched.
- **Seed** (`scripts/seed.mjs`): demo contests now carry lifecycle/
  visibility/contestProblems; Weekly #12 has CP-1001 (A) + CP-1002 (B),
  Beginner Sprint has CP-1001 (A) + CP-1003 (B) + CP-1004 (C).

## Checks run (local, zero Google calls)

| Check | Command | Result |
| --- | --- | --- |
| TypeScript typecheck | `npm run typecheck` | ✅ Pass (0 errors) |
| Production build | `npm run build` | ✅ Pass |
| Preview smoke test | `vite preview` + `curl` | ✅ 200 on `/`, `/contests`, `/admin`, `/admin/contests/abc`, `/problems` |
| Offline contest checks | `npm run verify-contests` | ✅ **40/40 passed** — Dhaka conversion (10:00 wall → 04:00 UTC, exactly 6h off the naive interpretation, same +06:00 offset in Jan and Jul, round-trip, labelled formatting, malformed input → null); letters (A/B/Z/AA, sort + re-letter, points defaulting, reorder); leaderboard (duplicate Accepted counts once, tie-break, out-of-window and non-Accepted score 0, submission counts 6 in-window / 5 accepted); CSV (header, comma/quote escaping, Dhaka joined time); SHA-256 (WebCrypto digest matches node:crypto for a known code, case-insensitive code verify, wrong code rejected, case-sensitive password verify, generated-code format); display status (upcoming/running/ended/cancelled/legacy) and visibility; invitation links with/without `?code=` |

Verified by code inspection (stated, not executed live): the public
`/contests` query filters out drafts and private contests
(`fetchPublicContests`); the join flow blocks after the registration
deadline and blocks duplicates (deterministic participant id + pre-join
existence check); the wizard validates end > start and deadline < start.

## Firestore rules — NOT yet published (action needed)

Same situation as previous phases: publishing is not possible from this
environment. Publish `firestore.rules` from the Firebase console
(Firestore → Rules → paste and Publish) or with the Firebase CLI:

```bash
cd ~/workspace/codepath
firebase deploy --only firestore:rules --project codepath-3c65b
```

**Then re-run the seed** (`npm run seed`) in the same session: the demo
contests need the new `lifecycle`/`visibility`/`contestProblems` fields
backfilled, otherwise the public list query (which filters on those
fields) will not show them. Direct links to the demo contests keep
working in the meantime (the rule treats documents without the fields
as public, their old behaviour), but the list itself needs the backfill.

Until the rules are published, the live project still runs the Prompt-3
rules: drafts/private contests would be publicly readable and the
participant-create field validation would not apply, so the new
visibility behaviour must be verified after publishing.

## What is still not verified (pending rules publish + deploy + browser)

1. Publish the rules and re-run the seed (see above).
2. Browser walk-through of the complete workflow: create a contest in
   the wizard (all four steps), add problems (letters/points/order),
   publish it, copy the invitation link, join as a participant (correct
   states: log in to join, registered, registration closed, ended),
   manage it as an admin (dashboard stats, live leaderboard, start/end
   now, cancel, participant search/remove/CSV, regenerate access code).
3. Private-contest flow in the browser: private contest hidden from the
   public list, locked state on direct link, `?code=` pre-fill, wrong
   code rejected, correct code/password unlocks, join works after unlock.
4. Registration-deadline and duplicate-join guards in the browser.
5. Live `onSnapshot` updates on the admin dashboard (join from another
   session and watch the counts/leaderboard move).
6. The public-list query proof: confirm signed-out visitors can load
   `/contests` after the rules publish (the rule's `get()`-free
   equality branches must be provable from the query filters).

## Known limitations of this phase (by design)

- **The private-contest gate is enforced in the app UI, not on the
  server.** The access code / password is verified client-side by
  comparing SHA-256 hashes. A determined user with direct Firestore
  access could write a `contestParticipants` document for themselves,
  because the Firestore rule can only check `userId == auth.uid`, not
  the code. The code/password keeps casual visitors out and the
  plaintext is never stored, but this is not server-side enforcement.
  Enforcing it server-side would need a Cloud Function or a custom
  claim; neither exists in this project yet.
- **Participants do not see the full live leaderboard.** Submissions
  are readable only by their owner or an admin (an existing protection,
  deliberately untouched), so the participant contest page cannot read
  other participants' submissions. It shows the participant list plus
  the viewer's own points, with a note explaining why. Admins see the
  full live leaderboard on the contest page and on the admin contest
  dashboard. A follow-up could tag submissions with their contest and
  allow co-participants to read contest-tagged submissions — but that
  would also expose other participants' source code during the contest,
  so it needs a deliberate decision, not a quiet change.
- Registration is open until the deadline (or the contest end);
  approval-based registration is not implemented — the wizard says so.
- The banner is an image URL only; there is no upload (no Firebase
  Storage is configured in this project).
- 11 stale Pending submissions from the Prompt-3 live tests remain in
  Firestore (unrelated to this phase).

---

# Prompt 4.1 — Contest bug fixes (2026-12-03)

Three bugs found by the Prompt 4 live tests (runs 1–3, 2026-12-02/03).
Nothing was redesigned; the fixes are root-cause fixes in the existing
components.

## Bug 1 — Stale admin dashboard statistics

**Observed live:** after a participant joined a running contest and
submitted a correct solution, opening `/admin/contests/:id` showed
Registered 1 (correct) but Submissions 0 / Accepted 0 / leaderboard
0 pts. A manual reload then showed the correct values (Submissions 3
including two earlier failed attempts, Accepted 1, 100 pts). The
participant contest page showed the correct leaderboard without a
reload.

**Root cause (found by code inspection):** the admin page rendered its
stats as soon as the contest document arrived, while the submission
listeners were still in flight — and the stats were computed from the
initial empty `submissionsByChunk`, so the first paint showed 0 as if
it were the final answer. The participants listener is attached at
mount, so it usually won its race and showed the right count; the
submission listeners only attach after the contest document loads
(they depend on `problemIdsKey`), so they lost theirs. A read landing
in that window shows exactly the observed symptom: participants
correct, submissions zero. The participant contest page never had this
bug — it gates its whole render on one-time fetches completing. Two
contributing defects made it worse: the submissions listeners' error
handler was a silent `() => undefined`, so a genuinely failed listener
was indistinguishable from "no submissions" and never recovered; and
the effect wiped `submissionsByChunk` to `{}` on every run.

**Fix** (`src/pages/AdminContestPage.tsx`):
- Readiness gating: `participantsReady` / `submissionsReady` flags flip
  true only when the corresponding listener has delivered its first
  snapshot (tracked per chunk for the chunked `in` queries, via the new
  pure `chunkProblemIds` helper in `src/lib/contests.ts`). The page
  keeps its loading spinner until the contest document, the
  participants, AND every submission chunk have all reported in — so a
  0 on screen is always a real 0.
- Listener errors are surfaced in an error banner with a **Retry**
  button (re-attaches both listeners via a nonce), instead of silent
  zeros. A failed listener still marks its side ready so the page
  renders with the error instead of spinning forever.
- No full-page reload, no arbitrary delays, no polling: the existing
  `onSnapshot` infrastructure is kept and made correct.

**Not the cause (ruled out):** the listeners themselves deliver
correctly — the same queries return the right data after a reload, and
the contest page's one-time fetch of the same data was correct. No
composite index is involved (single-field `in` filters), and the
Firestore cache is in-memory only (no persistence is configured), so
there is no stale-cache path to fix.

## Bug 2 — Misleading seeded participant counts

**Observed live:** `/contests` showed "CodePath Weekly #11" with 132
participants, while its admin manage page showed Registered
participants: 0. The 132 was a seeded placeholder.

**Root cause:** `scripts/seed.mjs` wrote `participantCount: 87 / 42 /
132 / 58` into the 4 demo contest documents, `mapContest` carried the
field through, and `ContestCard` rendered it as fact. No code ever
counted real registrations for the public list.

**Fix:**
- `src/lib/queries.ts`: new `fetchContestParticipantCounts` — one
  server-side count query per contest over `contestParticipants`
  (single-field filter, no composite index). It never throws: a contest
  whose count cannot be read is omitted and its card hides the count
  rather than showing a wrong number.
- `src/components/Cards.tsx`: `ContestCard` takes the live count as an
  optional prop and renders it only when it is a real number.
- `src/pages/ContestsPage.tsx`, `src/pages/LandingPage.tsx`,
  `src/pages/DashboardPage.tsx`: fetch the live counts and pass them
  to the cards. (The admin contest list never rendered a count.)
- `src/lib/contests.ts`: new `countUniqueParticipants` — counts
  distinct `userId`s, so a duplicate registration row can never inflate
  a displayed count. Used for the displayed counts on the admin
  dashboard and the contest detail page (both previously used
  `participants.length`, which was already correct because joins use
  the deterministic document id `{contestId}_{userId}`).
- The stored field is gone: removed from the `Contest` type, from
  `mapContest`, from the wizard's create payload, and from the seed
  script. The 4 live demo documents still carry the stale field in
  Firestore, but **nothing reads it anymore**.
- **Privacy change that makes this work for signed-out visitors:**
  participant documents no longer store an email address — emails live
  only in `users/{uid}`, so a registration list can be readable for
  public contests without exposing emails. The join flow
  (`ContestDetailPage`) stops writing `email`; the admin page resolves
  emails from user profiles for search, CSV export, and display (legacy
  documents that still carry an email keep working).
- **Rules** (`firestore.rules`): `contestParticipants` reads are now
  allowed for signed-in users OR for anyone when the contest is a
  published public contest (new `isPublicContest` helper, `let`
  binding, fail-closed when the contest document is missing or lacks
  the fields). The create rule no longer requires `email`.

**Data cleanup still needed (NOT done from this environment):** the
stale `participantCount` field still sits on the 4 live demo contest
documents. It is unread and harmless, but for tidiness it can be
removed with a Firebase console field-delete on each demo contest
document (delete the `participantCount` field only — do not delete the
documents). Alternatively, leave it: no code reads it. **Before
publishing the new rules, confirm no `contestParticipants` document in
production still carries an `email` field** — the P4 test registrations
were deleted with their test contests and the demo contests have zero
registrations, so there should be none; if one exists, delete its
`email` field first, otherwise the new public-read rule would expose
it.

**Deploy order — important:** publish the rules BEFORE deploying this
code. The new join flow omits the `email` field, which the OLD rules
still require, so deploying the code first would break joining (the
create would be rejected). Old code + new rules is safe (the extra
field is allowed); new code + new rules is the intended state.

## Bug 3 — Code editor paste / indentation

**Observed live:** pasting/typing already-indented code into the
Monaco editor sometimes applied indentation twice, producing
`IndentationError` and failed submissions (two failed attempts before a
clean paste succeeded).

**Root cause (verified against the installed monaco-editor 0.58.0
source):** the editor ran with `autoIndent: 'full'` (the default) and
no explicit paste settings. Monaco re-indents pasted text through its
`AutoIndentOnPaste` contribution — but only when `autoIndentOnPaste`
is true AND `autoIndent` is `'full'`; `autoIndentOnPaste` defaults to
`false`, so a real clipboard paste was already inserted literally.
The double-indentation seen in testing came from **simulated typing,
not a clipboard paste**: the test typed a whole block
character-by-character, so each Enter auto-indented the new line and
the typed leading spaces stacked on top of it. That is normal editor
behaviour (typing spaces after an auto-indent doubles them) and no
configuration can fix it without disabling auto-indent entirely —
which the task forbids.

**Fix** (`src/lib/editorOptions.ts`, new; used by
`src/pages/ProblemDetailPage.tsx`):
- `autoIndent: 'full'` — Enter keeps auto-indenting from the language
  rules (Python `:` blocks, C++/Java brackets). Not disabled.
- `autoIndentOnPaste: false` — set explicitly (not relying on the
  default) so pasted text is inserted verbatim, with no second indent
  pass. `autoIndentOnPasteWithinString: false` likewise.
- `formatOnPaste: false`, `formatOnType: false` — explicit; a format
  pass on paste would rewrite the pasted indentation too.
- `detectIndentation: false` — Monaco no longer guesses the tab width
  from the file content and overrides the configured `tabSize`; the
  configured width (4 for Python, 2 for C++/Java) is authoritative, so
  Tab, Shift+Tab, and pasted indentation all use the same width in
  every language.
- The "Format code" button (`editor.action.formatDocument`) is
  unaffected by these options.

**Consequence for testing:** the live regression test must use a real
paste (Ctrl+V / context menu), not simulated character-by-character
typing — typing leading spaces after an auto-indent will still stack
them, in this editor as in VS Code.

## Checks run (local, zero Google calls)

| Check | Command | Result |
| --- | --- | --- |
| TypeScript typecheck | `npm run typecheck` | ✅ Pass (0 errors) |
| Production build | `npm run build` | ✅ Pass |
| Lint | `npx oxlint` | ✅ 0 errors (17 warnings, same class as pre-existing code) |
| Offline contest checks | `npm run verify-contests` | ✅ **61/61 passed** (was 40/40) — new section (g): duplicate registrations count once, empty/distinct counts, chunk splitting (0/2/11/25 problems → 0/1/2/3 chunks, ≤10 per chunk, order preserved), full-snapshot counts mirroring the live final check (2 failed + 1 Accepted → total 3, accepted 1), and per-language editor options (C++17/Python 3/Java 17: `autoIndentOnPaste: false`, `autoIndent: 'full'`, `formatOnPaste`/`formatOnType: false`, `detectIndentation: false`, tabSize 4 for Python / 2 for C++/Java) |

Verified by code inspection (stated, not executed live): every UI
surface that showed a participant count now reads live registrations
(`ContestCard` via `fetchContestParticipantCounts`; admin dashboard
and contest detail page via `countUniqueParticipants` over the live
participant list); the admin dashboard's first-load data path has no
step that can silently drop a first snapshot (readiness flags per
listener/chunk, errors surfaced with Retry); the editor options object
carries the fixed paste/indentation settings for all three languages.

## Firestore rules — NOT yet published (action needed)

Publish `firestore.rules` from the Firebase console (Firestore →
Rules → paste and Publish) or with the Firebase CLI, **BEFORE
deploying the new code** (see the deploy-order note in Bug 2 above).
The rules change is: `contestParticipants` reads for published public
contests are public; the create rule no longer requires `email`. All
other rules are unchanged.

## What is still not verified (pending rules publish + deploy + browser)

Run the Prompt 4.1 §4 regression steps live after deploy:

1. Open the admin dashboard without refreshing the browser.
2. Register a new participant for a contest.
3. Confirm that the admin dashboard immediately reflects the correct
   participant count.
4. Submit a correct solution.
5. Confirm that submission statistics update on both the admin
   dashboard and contest page.
6. Confirm that accepted submission counts are accurate.
7. Verify that Weekly #11 displays zero participants if it has no
   registrations.
8. Verify that duplicate registration does not increase participant
   counts.
9. Paste multiline indented C++ code into the editor (real paste,
   Ctrl+V — see Bug 3).
10. Confirm that indentation remains correct and the code can be
    submitted successfully.
11. End a contest early and verify that its final status and standings
    remain correct.

Also verify after the rules publish: signed-out visitors can load
`/contests` and see live participant counts (0 for the demo contests),
and joining still works (the new code omits the email field the old
rules required).

## Remaining issues

- The stale `participantCount` field still exists on the 4 live demo
  contest documents (unread, harmless — see Bug 2 cleanup note).
- The admin dashboard's first-load spinner now waits for every live
  listener; on a very slow connection the stats section shows the
  loading state longer instead of instant (possibly wrong) zeros — a
  deliberate trade-off, not a bug.
- The private-contest gate remains UI-level (unchanged from Prompt 4).

# Prompt 5 — Contestant Workspace (2026-12-03)

The dedicated participant experience during a contest: overview,
workspace, server-clock countdown, live ICPC standings, per-problem
status, and a contestant profile. Built on the Prompt 4 contest
machinery; nothing from it was redesigned.

## What was built

### Contest overview (`/contests/:id`)

- Title, description, start/end in Asia/Dhaka, live countdown,
  registration status (open until the deadline / closed / ended),
  problem count, and a **Rules** section — the admin-supplied text, or
  the built-in standard rules when the contest has none.
- A **Scoring** row states the configured mode (ICPC with 20 penalty
  minutes per wrong submission, or points) so participants see the
  rules before joining.
- Join button when registration is open; once joined and the contest
  is running (or ended), an **Enter workspace** button appears and
  problem links route into the workspace.
- Standings on the overview now come from the server-computed
  standings document (with the old client-side computation as a
  fallback), so participants finally see the full leaderboard — the
  Prompt 4 limitation is gone (see "Why standings are server-side"
  below).

### Contest workspace (`/contests/:id/workspace`)

- **Top bar:** contest name, live countdown (server clock, see
  below), Standings / My submissions tabs, Exit contest (back to the
  overview).
- **Left sidebar:** problem list A–D with per-problem status —
  Not attempted / Attempted / Accepted — from the participant's own
  submissions, plus the problem's letter, title, and points.
- **Main section:** full problem statement (statement, input/output
  format, constraints, sample test cases) via the shared
  `ProblemStatement` component.
- **Code editor:** language selector (C++17 / Python 3 / Java 17),
  Monaco editor, Run (samples) and Submit (hidden suite) — the same
  editor component the problem page uses (`ContestEditor`), so the
  behaviour is identical. Responsive: sidebar collapses to a
  horizontal problem picker on small screens.
- **Access rules:** requires sign-in; participants who have not joined
  are redirected to the overview (with a note); admins get a read-only
  view (submit disabled, banner explains why); before the start, the
  problem list is visible but the editor is locked; after the end, the
  workspace is read-only and the final standings are shown.
- Tabs: Problems / Standings / My submissions. "My submissions" lists
  the participant's own contest submissions with verdicts, language,
  time, and memory.

### Countdown — server clock, not the local clock

- `src/lib/clock.ts`: a single HEAD request to the same origin reads
  the `Date` response header and caches the offset between the
  server clock and the local clock. `useServerNow()` returns a
  ticking server-aligned time. No new dependency, no extra Firebase
  call.
- The countdown is only a display: enforcement is server-side.
  The judge function rejects contest submissions before the start
  (403) and after the end (410) using its own clock, and the
  Firestore rules enforce the same window on submission creation
  (`contestSubmissionAllowed`, `request.time` is server time).
  A participant with a skewed local clock can neither submit early
  nor late.

### Live standings — ICPC scoring

- **Scoring engine** (`src/lib/scoring.ts`, pure, tested): default
  **ICPC** — one solved count per Accepted problem; penalty = minutes
  from contest start to the first Accepted submission + 20 penalty
  minutes per wrong submission before it; unsolved problems add no
  penalty; rank by solved count first, then total penalty.
  **Compilation errors add no penalty by default** (ACM ICPC
  convention) — the engine counts only wrong-answer/runtime/time-limit
  style verdicts as penalty submissions; `compileErrorCountsAsPenalty`
  in the contest's scoring config can turn it on.
- **Configurable per contest:** `Contest.scoring = { type: 'icpc' |
  'points', penaltyPerWrongMinutes: 20, compileErrorCountsAsPenalty:
  false }`, set in the wizard's Details step (ICPC is the default;
  the old points mode is still available). `computeLeaderboard` in
  `src/lib/contests.ts` is now a thin wrapper over the same engine in
  points mode — behaviour-identical, covered by the same fixture.
- **Why standings are server-side:** Firestore rules deliberately
  deny reading other participants' submissions (that protection is
  untouched), so no client can compute the leaderboard. The judge
  function recomputes a `contestStandings/{contestId}` document after
  every judged contest submission (best-effort — a standings write
  failure never fails the submission) and clients subscribe to it live
  with `onSnapshot`. Rows carry only name, username, solved count,
  total penalty, and per-problem cells — no code, no emails.
- Standings update automatically: an Accepted submission refreshes
  the document, and every subscribed client (overview, workspace,
  admin dashboard) re-renders without a reload.

### Scoping fix (the Prompt 4.1 live-check finding — now fixed)

During the Prompt 4.1 live check, the admin dashboard's submission
counts were window-based, not contest-scoped: a Two Sum submission
made before the test contest was created counted in its totals
because it fell inside `[startAt, endAt]`. Now, everywhere —
standings engine, admin dashboard counts/monitor, contest overview
standings — **only submissions by registered participants, for the
contest's problems, inside `[startAt, endAt]` count**. Submissions
made from the plain problem page during the window still count toward
standings (Prompt 4 behaviour), because they carry no `contestId`
but are by a registered participant for a contest problem inside the
window; submissions before the contest was created, or by a
non-participant, never do.

### Contestant profile (`/profile`)

A **Contest history** section: every contest the user has joined,
with its status (running/ended/upcoming), the participant's rank,
solved count, and total penalty read from the standings document
when available, and a link into the workspace. Alongside the existing
submission statistics (total, accepted, acceptance rate).

### Judge function changes (`api/judge/run.ts`)

- Accepts an optional `contestId` in the request body (validated as
  a non-empty string; bad values are rejected 400).
- In submit mode, before judging, it fetches the contest, the
  participant document, and (for practice problems) the problem:
  404 when the contest is missing, 403 when the caller is not a
  registered participant, 403 before the start, 410 after the end.
  The gate never runs in Run mode (samples only).
- After the verdict is persisted, it recomputes the standings
  document for the contest (best-effort, logged, never fails the
  submission).
- The function is self-contained by design and carries its own
  mirror of the scoring algorithm (`buildStandingsRows`) and the
  submission gate (`validateContestSubmission`); both mirrors are
  tested with the **same fixture** as the client-side engine, so a
  drift between them shows up as a test failure.
- Submissions created from the workspace carry a `contestId` field
  (`Submission.contestId?`); plain problem-page submissions carry
  none and stay open practice.

### Firestore rules (`firestore.rules`)

- New `contestStandings/{contestId}` match: read by admins, by
  anyone when the contest is a published public contest, or by a
  registered participant; write by admins only (the judge function
  writes with its admin service account, so it is covered).
- Submission creation now also requires `contestSubmissionAllowed()`
  when a `contestId` is present: the caller is a registered
  participant and the contest is running per server time
  (`request.time`). Practice submissions (no `contestId`) are
  unaffected.
- **Deploy order:** the rules must be published before (or with)
  the code — the standings reads and the submission guard depend on
  them. Old code + new rules is safe; new code + old rules would
  show empty standings (the subscription errors, and the UI falls
  back to client-side computation) but would not break joining or
  practice submissions.

## Checks run (local, zero Google calls)

| Check | Command | Result |
| --- | --- | --- |
| TypeScript typecheck | `npm run typecheck` | ✅ Pass (0 errors) |
| Production build | `npm run build` | ✅ Pass (chunk-size warning only, pre-existing) |
| Lint | `npx oxlint` | ✅ 0 errors, 16 warnings — all pre-existing classes (e.g. setState-in-effect in AdminContestPage from Prompt 4.1); none in new files |
| Offline contest checks | `npm run verify-contests` | ✅ **81/81 passed** (was 61/61) — new section (h), 20 checks: ICPC penalty math (Alice 2 solved / penalty 50 / 300 pts, Bob CE adds no penalty = 8, Dave's pre-contest Accepted ignored = 60, ranking Alice > Bob > Dave > Carol, per-problem cells, CE opt-in → Bob 28, points-mode parity with the old `computeLeaderboard`, config defaults, `problemAttemptStatus`, clock offset) |
| Offline judge checks | `npx tsx scripts/verify-judge-local.ts` | ✅ **52/52 passed** (was 40/40) — new 12 checks: `buildStandingsRows` on the same fixture produces the same rows as the client engine, and `validateContestSubmission` gate cases (404 missing contest, 400 bad contestId, 403 not registered, 403 before start, 410 after end, allowed, 1 ms before end) |

New files: `src/lib/scoring.ts`, `src/lib/clock.ts`,
`src/components/ProblemStatement.tsx`,
`src/components/ContestEditor.tsx`,
`src/components/StandingsTable.tsx`,
`src/pages/ContestWorkspacePage.tsx`. Modified: `src/lib/types.ts`
(scoring + standings types, `Submission.contestId?`),
`src/lib/queries.ts` (standings fetch/subscribe, participations),
`src/lib/contests.ts` (`computeLeaderboard` delegates to the engine),
`src/lib/judge.ts` (`contestId` in the request),
`src/App.tsx` (workspace route), `src/pages/ContestDetailPage.tsx`
(server-clock countdown, rules section, Enter-workspace button,
standings from the standings document),
`src/pages/AdminContestPage.tsx` (StandingsTable, participant-scoped
submissions, Scoring/Rules detail rows),
`src/pages/ProfilePage.tsx` (Contest history),
`src/components/ContestWizard.tsx` (scoring select + rules textarea),
`src/pages/ProblemDetailPage.tsx` (rewritten slimmer on the shared
components), `api/judge/run.ts`, `firestore.rules`. Deleted:
`src/components/LeaderboardTable.tsx` (fully replaced by
`StandingsTable`; also removed from GitHub in a separate commit).

## Push / deploy (2026-12-03)

- Pushed to `mdismail-nub/codepath` main as **4257909**
  ("Prompt 5: Contestant Workspace — ICPC standings, server clock,
  live leaderboard, workspace UI", 75 paths), then
  **daa43ba** deleting `src/components/LeaderboardTable.tsx` from
  GitHub (snapshot pushes cannot delete files).
- Vercel: 4257909 deploy **READY**; the daa43ba deploy was still
  BUILDING when checked (it only removes a dead file, so production
  already serves the Prompt 5 code).
- Firestore rules publish: the first publish attempt was **rejected
  by the console** — a real bug in my rules file, not a transcription
  error. Firestore rules functions contain only `let` bindings and a
  single `return` expression (no `if` statements), and a path
  interpolation `$(...)` takes a single variable, not an expression.
  My `contestSubmissionAllowed` used three `if ... return` lines and
  `$(contestId + '_' + request.auth.uid)`; the `contestStandings`
  read rule had the same interpolation bug. Fixed by rewriting the
  function as a ternary over two helpers (`isRegisteredParticipant`,
  which builds the doc id in a `let` binding first, and
  `contestIsRunning`) and routing the standings read through the
  helper. The fixed file was verified against the local Firestore
  emulator (firebase-tools 15.37 + Temurin JRE 21 in `~/java`;
  emulator needs `JAVA_TOOL_OPTIONS=-Djava.net.preferIPv4Stack=true`
  and Java on PATH): rules compile clean and **11/11 behavioural
  checks passed** via REST + unsigned test JWTs — registered +
  in-window allows, unregistered / ended / upcoming / missing
  contest / submitting-as-another-user all deny (403), practice
  submissions (no `contestId`) unaffected, public standings readable
  signed-out, private standings readable only by a registered
  participant. Republish succeeded 2026-12-03 02:11 (new starred
  version in the console history), after the user completed Google
  2-Step Verification on their phone.
- Rules-fix commit: the corrected `firestore.rules` + this
  VERIFICATION.md update, pushed after the emulator verification
  (commit SHA recorded in the sync file).

## Live verification with two participant accounts (§7) — DONE 2026-12-03

Test contest **"P5 Live Check"** (`pW1IDoxyPTosgZAHvjfx`,
https://codepath-seven-tau.vercel.app/contests/pW1IDoxyPTosgZAHvjfx),
public, ICPC scoring, 02:04–03:14 Asia/Dhaka, A = Two Sum (CP-1002),
B = FizzBuzz (CP-1004). Two throwaway participants:
"P5 Alice" (codepath-p5alice@example.com) and "P5 Bob"
(codepath-p5bob@example.com). Admin created the contest; the admin
workspace check ran before the participants joined.

**Setup notes:**
- The wizard rejects a registration deadline equal to the end time
  ("The registration deadline must be before the contest starts"),
  so the deadline was left empty — the overview then states
  "Registration deadline: None — open until the contest ends", the
  same practical effect.
- Admin view-only workspace: header shows "Live now" and an "Admin
  view" badge (no separate full-width "read-only" banner); the
  Submit button is present but disabled, with the note "Admins can
  view the workspace but cannot submit — submissions are for
  registered participants."

**Bob (02:16–02:29):** registered and joined (participants 1 → 2).
Pre-join workspace gate: opening the workspace URL before joining
did NOT redirect to the overview — it showed a gate page, "Join the
contest to enter the workspace" / "P5 Live Check is running now.
Register first, then come back here to solve.", with a "Go to
contest page" button. Access is still blocked without joining; the
shape differs from the spec (gate page instead of redirect).
Workspace showed "Live now", "You: 0 solved · 0m penalty", "Ends in
56m 18s", sidebar A/B "Not attempted". Wrong Two Sum code → **Wrong
Answer** (0/100, 0/2 cases, 10 ms / 3 MB). Correct Two Sum → Run
2/2 samples, Submit **Accepted** 100/100, 2/2 cases, 11 ms / 3 MB,
top bar "You: 1 solved · 37m penalty". FizzBuzz → Run 2/2, Submit
**Accepted** 100/100, 10 ms / 3 MB, "You: 2 solved · 57m penalty".
Standings at 02:24/02:26/02:29 (no reload): **#1 Bob, 2 solved,
57m** — A "✓ 17m (Solved in 17m after 1 wrong attempt)", B "✓
20m"; 57m = (17 + 20 for the one Wrong Answer) + 20. My
submissions listed all three entries with correct verdicts.

**Alice (02:16–02:33, interrupted once and resumed):** registered
and joined first (participants became 1). Her first browser run was
interrupted after typing lines 1–2 of the solution; on resuming, the
tab was gone but the sign-in survived in the browser profile, and
she finished with **no duplicate submission**. Correct Two Sum →
Run 2/2 samples (11 ms), Submit **Accepted** 100/100, 2/2 cases,
12 ms / 3 MB (submission kA7mSXxpgqrxvVgCnJFl); sidebar A →
"Accepted", B "Not attempted". The no-leading-spaces typing +
auto-indent worked: the `if` line and `s[x] = i` each landed one
level (4 spaces) in, verified visually before running. Standings:
**#2 Alice, 1 solved, 28m** — A "✓ 28m"; Bob #1, 2 solved, 57m.
Countdown ticked live (43m 21s → 41m 1s → 40m 53s). Her top bar
read "You: 1 solved · 28m penalty".

**Finding — sidebar status refresh:** after Bob's Wrong Answer
verdict, the sidebar still read "Not attempted" until he navigated
away and back, when it became "Attempted". The verdict itself shows
immediately; the per-problem status only refreshes on navigation
(problem switch / reload), not on the verdict arriving. "Accepted"
appeared the same way (after navigating to B). Minor UX gap, not a
scoring error.

**Contest end (natural end 03:14, not the admin End-now button):**
the admin early-end task never got signed in — its sign-in approval
card timed out unanswered, so the contest ran to its scheduled end.
The End-now control itself was already proven in the Prompt 4.1
live test; it was not re-proven here. Post-end checks (Alice,
04:41): workspace shows "Ended" badge and the banner "This contest
has ended. Submissions are closed and the standings below are
final. Your submission history is preserved." Final standings
visible: #1 Bob 2 solved 57m, #2 Alice 1 solved 28m (last updated
02:32). Submit is blocked: the button is disabled (greyed out,
click refused), with the note "This contest has ended — submissions
are closed. Your history and the final standings are below." "Run
samples" remained available. The judge-side 410 was verified by the
offline judge checks (52/52), not by a live post-end submit attempt
— the UI never lets a submit reach the judge. Profile contest
history: "P5 Live Check — Joined Thu 3 Dec, 02:17 · Ended — rank
#2 — 1 solved — 28m penalty" with a "Workspace →" link; stats 1
solved / 1 submission / 100%. Submission history preserved in the
workspace ("My submissions (1)"), /submissions, and the profile.

**Cleanup — DONE 2026-12-03 04:46 (Firebase console):** the
admin-UI delete could not run — the admin password reaches a
browser task redacted, so its sign-in was blocked, and the saved
login for the site holds a wrong password. The console task deleted
exactly what the app's Delete button deletes (contest doc +
registrations; submissions stay by design) plus the standings doc:
`contests/pW1IDoxyPTosgZAHvjfx`, both `contestParticipants` docs
(`…_Ezzc2EKSyRhr63J1T0osRLWSkfu2` Alice,
`…_rli9oLrSZFeDkQXnmsawO93VdNy1` Bob),
`contestStandings/pW1IDoxyPTosgZAHvjfx`, the Auth accounts
codepath-p5alice@example.com (UID Ezzc2EKSyRhr63J1T0osRLWSkfu2) and
codepath-p5bob@example.com (UID rli9oLrSZFeDkQXnmsawO93VdNy1), and
their `users/{uid}` docs. Verified after: contests hold only the 4
demo contests, contestParticipants and contestStandings are empty,
Auth shows "1 – 3 of 3" (only judge@codepath.app,
mdismail.nub@gmail.com, mdismailpcc0@gmail.com), users holds 6 docs
(the 3 real ones + the 3 pre-existing orphaned docs — the orphan
sweep is still open). The 4 test submissions (Bob ×3, Alice ×1)
were left in place, as in the Prompt 4.1 cleanup; the 11 stale
Pending submissions from Prompt 3 are also still there.

## What is still not verified

- A genuine Ctrl+V paste of indented code in the editor (from
  Prompt 4.1): browser tooling cannot perform a real clipboard
  paste — needs md's hands for ~30 seconds (open Two Sum on the
  live site, Ctrl+V nested indented code, submit). The no-leading-
  spaces typing used in this live test worked, but that is typing,
  not a paste.
- The admin End-now button was not re-exercised in this run (its
  sign-in approval timed out); it was proven in the Prompt 4.1 live
  test. A re-check would need the admin signed in and a fresh test
  contest.
