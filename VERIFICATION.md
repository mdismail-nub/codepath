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
