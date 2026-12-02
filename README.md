# CodePath

A clean, fast, user-friendly competitive programming platform — built from
scratch with Vite, React, TypeScript, Tailwind CSS, React Router, and
Firebase (Auth + Cloud Firestore), with a real online judge powered by
Judge0 behind a Vercel serverless function.

## Features

- Landing page with live platform statistics, upcoming contests, and featured problems
- Real Firebase email/password authentication (no fake auth)
- Roles stored in Firestore (`users/{uid}.role`): `participant` (default) and `admin`
- Role-based route guards — participants can never reach `/admin`
- Participant dashboard with live stats from Firestore (solved, submissions, acceptance rate)
- Problem library with search, difficulty, and topic filters
- Contest listing and detail pages with a working join button
- Dedicated contestant workspace (`/contests/:id/workspace`): problem sidebar with per-problem status (Not attempted / Attempted / Accepted), full problem statement, Monaco editor with Run/Submit, live countdown from the server clock, live ICPC standings, and a My submissions tab — read-only for admins and after the contest ends
- Live ICPC standings computed server-side by the judge function after every judged contest submission (`contestStandings/{contestId}`), with per-contest scoring configuration (ICPC with 20 penalty minutes per wrong submission, compilation errors excluded by default; or points mode)
- Complete contest management: multi-step creation wizard (details, schedule in Asia/Dhaka, problems, access), problem assignment with letters/points/order/unlock times, draft/publish/cancel/start/end controls with confirmations, per-contest admin dashboard with live leaderboard and submissions monitor, participant management (search, details, remove, CSV export), and invitation links with optional access codes (hash-only storage)
- Private contests: hidden from the public list, locked behind an access code or password until unlocked; registration deadlines and duplicate-join prevention
- Problem detail pages with full statement, sample test cases, limits, and a Monaco code editor with Run (samples) and Submit (hidden suite) — real verdicts from the judge
- Real online judge: C++17, Python 3, Java 17, executed sandboxed by Judge0 via a Vercel serverless function; verdicts Accepted / Wrong Answer / Time Limit Exceeded / Memory Limit Exceeded / Compilation Error / Runtime Error
- Submission history page (`/submissions`) with verdict/problem filters and read-only source viewing
- Complete problem management: admin create/edit/publish/unpublish/delete with sample + hidden test cases, file upload, and validation
- Hidden test cases stored in an admin-only Firestore subcollection — participants can never read them, and the frontend never fetches them for non-admins
- User profile with editable display name/bio and full submission history
- Admin dashboard with live counts, recent activity, and working create-problem / create-contest forms
- Light and dark themes with a toggle, fully responsive layout

## Tech stack

| Layer | Choice |
| --- | --- |
| Build / framework | Vite + React 19 + TypeScript |
| Routing | React Router 7 |
| Styling | Tailwind CSS 4 |
| Auth | Firebase Authentication (email/password) |
| Database | Cloud Firestore |
| Code execution | Judge0 (public instance `ce.judge0.com` by default) via a self-contained Vercel serverless function (`api/judge/run.ts`) |
| Code editor | Monaco Editor (`@monaco-editor/react`) |

## Setup

### 1. Prerequisites

- Node.js 20+ and npm

### 2. Install dependencies

```bash
npm install
```

### 3. Create a Firebase project

1. Go to the [Firebase console](https://console.firebase.google.com/) and create a project.
2. In **Build → Authentication → Sign-in method**, enable **Email/Password**.
3. In **Build → Firestore Database**, create a database (production mode is fine — the rules file below locks it down).
4. In **Project settings → Your apps**, add a **Web app** and copy its config values.

### 4. Configure environment variables

```bash
cp .env.example .env
```

Fill in the values from your Firebase web app config. Never commit `.env`
(it is gitignored). `.env.example` contains placeholder values only.

### 5. Publish Firestore security rules

```bash
# From the Firebase console: Firestore → Rules → paste firestore.rules, then Publish.
# Or with the Firebase CLI:
firebase deploy --only firestore:rules
```

The rules enforce:

- Users can create only their own profile document, and only with `role: "participant"`.
- Users can update their own profile but never change their own role.
- Only admins can create/update/delete problems and contests.
- Problems are publicly readable only when `status == "published"`; drafts and unpublished problems are admin-only.
- Contests: drafts and cancelled contests are admin-only; published public contests are readable by anyone; published private contests are readable by signed-in users (invitation-link holders) and admins. The public list query filters on `lifecycle == "published"` and `visibility == "public"`, matching the rule. Documents written before Prompt 4 have no lifecycle/visibility fields and stay readable by anyone until the seed backfills them.
- Contest participants can only join as themselves (`userId == auth.uid`), with the documented fields (contestId, displayName, email, joinedAt); only the owner or an admin can remove a registration.
- Hidden test cases live in `problems/{id}/hiddenTestCases` and are readable/writable by admins only.
- Submissions can only be created by their owner, and only in the `pending` state.

### Problem management

- **Library** (`/problems`): table with problem ID, title, difficulty, tags, acceptance rate, submissions, and per-user solved status; search by title or ID, difficulty/topic filters, sorting, and pagination. Admins see all statuses with a status filter.
- **Detail page** (`/problems/:id`): full statement (description, input/output format, constraints), sample test cases with explanations, time/memory limits, points, and solved/attempted state. Drafts show a "not available" state to participants; admins get a preview banner with an Edit link.
- **Admin** (`/admin` → Problems tab, or `/admin/problems`): create/edit problems with validation, auto-suggested unique problem IDs (`CP-1001`…), tag chips, sample test cases, hidden test cases (paste or upload `.in`/`.out` files), publish/unpublish, and delete with a confirmation dialog.
- **Hidden-test-case boundary**: hidden cases are stored only in the admin-only `hiddenTestCases` subcollection — never on the problem document, never in a library query, and never fetched by the frontend for non-admins. The judging API likewise never returns hidden cases to participants; it only uses them server-side to judge.

### Contest management

- **Creation wizard** (`/admin` → Create contest, `src/components/ContestWizard.tsx`): four steps — Details (name, description, optional banner image URL), Schedule (start/end/duration, optional registration deadline), Problems (see below), Access (visibility Public/Private, optional contest password, optional access code for private contests, registration settings). Duration and end time stay in sync: changing the start or the duration recomputes the end; changing the end recomputes the duration. Validation: end after start, deadline before start, duration ≥ 15 minutes. All times are entered and interpreted as **Asia/Dhaka** wall time (`src/lib/time.ts`) — never as the browser's local timezone — and displayed with an explicit "(Asia/Dhaka)" label. The banner is a URL field only; this project has no Firebase Storage configured, so there is no upload.
- **Problems in a contest** (`src/components/ContestProblemPicker.tsx`): search the problem library and add published (or draft) problems, or create a new one via the existing `ProblemForm` in a modal. Each problem gets an auto-assigned letter (A, B, C…), editable contest points (defaulting to the problem's points), move up/down ordering, and an optional unlock time (`availableAt`) for contest-specific availability. Stored as `contestProblems` on the contest document; the legacy `problemIds` array is kept in sync. On the participant contest page, problems show their letter and points and stay locked until the contest starts and until their unlock time.
- **Lifecycle & controls** (per-contest admin dashboard, `/admin/contests/:id`): draft → publish, save as draft, edit, cancel, start now (moves start to now), end now (moves end to now), delete (removes the contest and its registrations). Every change to a running contest and every destructive action asks for confirmation through `ConfirmModal`; editing a running contest shows an explicit warning and a confirmation. Drafts are visible only to admins — never in the public list.
- **Contest dashboard** (`src/pages/AdminContestPage.tsx`): live status (computed from lifecycle + times), start/end in Asia/Dhaka, registered participant count, submission count and accepted count inside the contest window, and a live leaderboard fed by `onSnapshot` listeners on participants and submissions. The stats render only after **every** listener has delivered its first snapshot (Prompt 4.1): before that fix the first paint showed 0 as if it were the final answer, because the stats rendered as soon as the contest document arrived while the submission listeners were still in flight. A failed listener is now shown as an error with a Retry button instead of silent zeros.
- **Participant counts are always live, counted from real registrations.** Every count shown anywhere (public contest cards, landing page, participant dashboard, contest detail page, admin dashboard) comes from actual `contestParticipants` documents — via `fetchContestParticipantCounts` (server-side count queries) on the public surfaces and `countUniqueParticipants` (distinct `userId`s, so a duplicate row can never inflate the number) on the admin/detail pages. There is no stored counter field anywhere: the old seeded `participantCount` (e.g. Weekly #11: 132 with zero real registrations) is no longer written by the seed or the wizard and is not read by any code. The 4 live demo documents still carry the stale field in Firestore, but nothing reads it; it can be removed with a console field-delete if desired.
- **Leaderboard rule** (used by the admin dashboard and the participant contest page): points = sum of the contest points for each distinct problem the participant has Accepted (only the first Accepted per problem counts, and only submissions inside the contest window count). Ties break by the earliest time of the last counted Accepted submission — whoever finished their last solved problem first ranks higher.
- **Participant management** (admin contest dashboard): registered participants with search by name/email, per-participant details (profile, role, account age), removal with confirmation, and CSV download (name, email, joined time in Asia/Dhaka). Registration documents store **no email address** — emails live only in the user profile, so registration lists can be readable for public contests (which is what lets the public list show live counts to signed-out visitors) without exposing emails. Exports and search resolve the email from the profile; older documents that still carry an email keep working.
- **Invitations**: every contest has a unique URL `/contests/{id}` and a copy-invitation-link button (clipboard with a fallback). Private contests can have an 8-character access code; the invitation link can carry it as `?code=XXXX` so opening the link pre-fills it. Participants opening a shared link log in or register and then join.
- **Access codes & passwords**: only the **SHA-256 hash** is ever stored in Firestore (`accessCodeHash`, `passwordHash`). The plaintext code is shown to the admin exactly once, at creation or regeneration, and never written anywhere. Codes are case-insensitive; passwords are case-sensitive. A lost code can only be replaced by generating a new one.
- **Participant contest page** (`/contests/:id`): banner, countdown to start/end, details in Asia/Dhaka, problems with letters/points/unlock states, join with correct states (log in to join, registered, registration closed after the deadline, contest ended), and standings. Duplicate joins are prevented (participant documents use the deterministic id `{contestId}_{userId}`).

### Contest management — honest limitations

- **The private-contest gate is enforced in the app UI, not on the server.** The access code / password is verified client-side by comparing SHA-256 hashes. A determined user with direct Firestore access could write a `contestParticipants` document for themselves, because the Firestore rule can only check `userId == auth.uid`, not the code. The code/password still keeps casual visitors out and the plaintext is never stored, but this is not server-side enforcement — do not present it as such. (Enforcing it server-side would need a Cloud Function or a custom claim; neither exists in this project yet.)
- **Participants do not see the full live leaderboard.** Submissions are readable only by their owner or an admin (an existing protection, deliberately untouched), so the participant contest page cannot read other participants' submissions. It shows the participant list plus the viewer's own points, with a note explaining why. Admins see the full live leaderboard on the contest page and on the admin contest dashboard.

### Prompt 4.1 — contest bug fixes (2026-12-03)

Three bugs found by the Prompt 4 live tests, fixed without redesigning
anything (details, root causes, and the live regression checklist are in
`VERIFICATION.md` under "Prompt 4.1"):

1. **Stale admin dashboard statistics.** The dashboard rendered its
   stats as soon as the contest document arrived, while the submission
   listeners were still in flight, so the first paint showed
   Submissions 0 / Accepted 0 / 0 pts as if final. The stats now render
   only after every listener (participants + every submission chunk) has
   delivered its first snapshot, and a failed listener shows an error
   with a Retry button instead of silent zeros.
2. **Misleading seeded participant counts.** The public list showed
   Weekly #11 with 132 participants from a fabricated seeded
   `participantCount` field while it had zero real registrations. All
   counts now come from actual `contestParticipants` registrations; the
   stored field is no longer written or read anywhere. To make the live
   counts work for signed-out visitors, participant documents no longer
   store email addresses (emails live only in the user profile), and the
   rules let anyone read registrations of published public contests.
   **Deploy order matters: publish the rules BEFORE deploying this
   code** — the new join flow omits the email field, which the old
   rules still require, so code-first would break joining.
3. **Editor paste double-indentation.** Pasting is now explicitly
   verbatim (`autoIndentOnPaste: false`, `formatOnPaste: false`,
   `detectIndentation: false` in `src/lib/editorOptions.ts`) while
   Enter keeps auto-indenting (`autoIndent: 'full'`). Note: the
   double-indent seen in testing came from *simulated typing*, not a
   clipboard paste — typing leading spaces after an auto-indent stacks
   them, which no configuration can fix without disabling auto-indent.
   The live regression test must use a real paste.

### Contestant workspace — Prompt 5 (2026-12-03)

The participant experience during a contest (full details and the
local verification results are in `VERIFICATION.md` under
"Prompt 5"):

- **Workspace** (`/contests/:id/workspace`): left sidebar with the
  problem list A–D and per-problem status, main statement (I/O
  format, constraints, samples), Monaco editor with language select,
  Run and Submit, and a top bar with the contest name, live
  countdown, Standings, My submissions, and Exit. Responsive — the
  sidebar becomes a horizontal problem picker on small screens.
  Not-joined participants are redirected to the overview; admins get
  a read-only view; before the start the editor is locked; after the
  end the workspace is read-only with the final standings.
- **Countdown from the server clock.** A single HEAD request reads
  the server's `Date` header and caches the offset
  (`src/lib/clock.ts`); the countdown display is server-aligned.
  Enforcement is server-side: the judge function rejects contest
  submissions before the start (403) and after the end (410), and
  the Firestore rules enforce the same window on submission
  creation. A skewed local clock can neither submit early nor late.
- **Live ICPC standings.** The judge recomputes a
  `contestStandings/{contestId}` document after every judged contest
  submission and clients subscribe live. Scoring is ICPC by default:
  penalty = minutes from start to the first Accepted submission +
  20 minutes per wrong submission before it; unsolved problems add
  no penalty; rank by solved count, then penalty. **Compilation
  errors add no penalty by default** (ACM ICPC convention;
  configurable per contest). Points mode remains available.
  Standings are server-side because the rules deliberately deny
  reading other participants' submissions — no client could compute
  the leaderboard, and the old client-side version could only show
  the viewer their own points. The standings rows carry only name,
  username, solved count, penalty, and per-problem cells.
- **Scoring is configurable per contest** (wizard Details step):
  ICPC or points, penalty minutes per wrong submission, and whether
  compilation errors count toward penalty.
- **Participant-scoped counts everywhere.** Only submissions by
  registered participants, for the contest's problems, inside
  `[startAt, endAt]` count toward standings and admin dashboard
  statistics. This fixes the Prompt 4.1 live-check finding where a
  submission made before a test contest was created counted in its
  totals.
- **Contestant profile** (`/profile`): contest history with rank,
  solved count, and total penalty per contest, plus the existing
  submission statistics.
- **Deploy order: publish `firestore.rules` before (or with) the
  code** — the standings reads and the submission guard depend on
  the new rules. Old code + new rules is safe.

### Judge engine

- **Editor** (`/problems/:id`): Monaco Editor with syntax highlighting, line numbers, formatting action, light/dark theme sync, and adjustable height (Small/Medium/Large). Language selector for C++17, Python 3, Java 17 — changing language loads that language's starter code only when the editor is empty or still holds the previous starter; your written code is never overwritten. Pasting code inserts it verbatim — the editor never applies a second indentation pass to pasted text (`autoIndentOnPaste: false`, `formatOnPaste: false`; see `src/lib/editorOptions.ts`) — while pressing Enter keeps auto-indenting from the language rules (`autoIndent: 'full'`). Tab width is the configured one (4 for Python, 2 for C++/Java); the editor never guesses it from the file content (`detectIndentation: false`).
- **Run**: executes the code against the problem's sample test cases and shows per-sample verdict, stdout, stderr, compile output, time, and memory. No submission is created.
- **Submit**: creates a `submissions/{id}` document (`status: "pending"`), then the judge runs the code against the full hidden suite and writes back the verdict, time, memory, passed/total cases, and score. Submit responses never contain hidden test content — only pass/fail, time, and memory per case.
- **Architecture** (`api/judge/run.ts`, POST `/api/judge/run`): a self-contained Vercel function — it imports nothing from `src/` (a shared import crashed a previous project with `FUNCTION_INVOCATION_FAILED`). The flow is:
  1. Verify the caller's Firebase ID token OFFLINE: the RS256 signature is checked locally against Google's public JWKS (fetched once per process from `https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com` and cached in memory, refreshed only when a token's `kid` is unknown), plus `iss` / `aud` / `exp` checks. Verified tokens are additionally cached per token (keyed by a hash of the token, honouring `exp`, capped at 10 minutes). There is NO per-request call to Google's tokeninfo endpoint — that design prompted the user for approval on every submission during local testing, so it was replaced. If the signing keys cannot be fetched, auth fails closed (401). The offline verifier (`verifyJwtWithJwks`) is a pure function of (token, keys, project id) and is unit-tested locally with a locally generated RSA key pair — no network involved.
  2. Rate limit: 10 requests per caller per minute (429 beyond that).
  3. Validate the request (language, source ≤ 64 KB, mode, submission ownership).
  4. Sign in as the dedicated judge service user (admin role; `JUDGE_SERVICE_EMAIL` / `JUDGE_SERVICE_PASSWORD`) and read the problem + hidden test cases through the Firestore REST API with that service token. The client never sends or receives hidden tests.
  5. Execute each case on Judge0 (sandboxed, network-isolated) with the problem's time/memory limits, polling with backoff. Verdict priority: Compilation Error > Time Limit Exceeded > Memory Limit Exceeded > Runtime Error > Wrong Answer > Accepted. Accepted is only reported when stdout matches the expected output under trailing-whitespace normalisation.
  6. Submit mode updates the submission document with the verdict. If Judge0 is unreachable or judging cannot finish, the submission is marked `internal-error` and the caller gets HTTP 502 — never a fake Accepted.
- **Languages**: adding one is a one-entry change in `src/lib/languages.ts` (Judge0 id, Monaco language, starter code) plus the matching entry in `api/judge/run.ts`. Judge0 ids verified live against `https://ce.judge0.com/languages` on 2026-12-02: C++ (GCC 9.2.0) = 54, Python (3.8.1) = 71, Java (JDK 17.0.6) = 91. Judge0 CE has no separate Memory Limit Exceeded status id — MLE is detected from the status/stderr text mentioning the memory limit, plus a memory-at-limit + OOM-kill heuristic (a runtime error whose process was killed exactly at the memory limit is reported as MLE). Interpreted languages have no compile step in Judge0, so a Python `SyntaxError`/`IndentationError` (which arrives as a runtime error) is promoted to Compilation Error.
- **Judge service user**: create a Firebase user (e.g. `judge@codepath.app`), set `role: "admin"` on its `users/{uid}` document, and set `JUDGE_SERVICE_EMAIL` / `JUDGE_SERVICE_PASSWORD` in `.env` and in the Vercel project env vars. Without these, the function answers 503 (it never judges without its service identity).
- **Submissions** (`/submissions`): your own submissions with problem, language, verdict, time, date; filter by verdict and problem; expand any row to view its source code read-only. Participants can only ever read their own submissions (enforced by the Firestore rules and by the `userId` filter).

### 6. Seed demo data (optional but recommended)

```bash
npm run seed
```

This writes 8 demo problems and 4 demo contests to Firestore. Every seeded
document has `isDemo: true` and is shown in the UI with a **Demo data** badge.
The seed is idempotent — problems are upserted by slug and contests by title,
so re-running it updates the demo data instead of duplicating it. Demo
problems each carry 2 sample test cases (with explanations) and 2 hidden test
cases.

### 7. Run the app

```bash
npm run dev
```

Open http://localhost:5173.

## Creating an admin

Self-registration always creates participants. To make an admin:

1. Register an account through the app.
2. In the Firebase console, open **Firestore → users → {uid}** and set `role` to `"admin"`.
3. Log out and back in — the Admin link appears in the navigation.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the dev server |
| `npm run build` | Typecheck + production build |
| `npm run typecheck` | TypeScript check only |
| `npm run preview` | Serve the production build locally |
| `npm run seed` | Seed demo problems and contests into Firestore |
| `npm run verify-auth` | Live auth check: register/login/logout + role check with a throwaway test user (deleted afterwards) |
| `npm run verify-problems` | Live problem-management check as admin + throwaway participant: create/publish/edit/unpublish/delete, hidden-case isolation (deleted afterwards) |
| `npm run verify-contests` | Offline contest-management check: Dhaka time conversion, problem letters/order/points, leaderboard + tie-break, participant CSV, SHA-256 code/password hashing, display status / visibility. Makes NO Google calls (no tokeninfo, no sign-in, no Firestore). |
| `npm run verify-dashboard` | Live dashboard/landing query check as admin + throwaway participant (deleted afterwards) |
| `npm run verify-judge` | Judge check, local mode (default): live Judge0 execution on the public `ce.judge0.com` instance across correct / wrong-answer / compile-error / infinite-loop / runtime-error scenarios in Python 3, C++17 and Java 17, plus an MLE probe, the offline JWT verifier unit test, and a submit-payload leak assertion. Makes NO Google calls (no tokeninfo, no sign-in, no Firestore). With a base URL argument (`npm run verify-judge -- https://codepath-seven-tau.vercel.app`) it runs the full authenticated end-to-end production check instead — that mode signs in with Google services and is NOT run in the local environment. |

## Project structure

```
src/
  main.tsx            Entry point
  App.tsx             Route definitions
  index.css           Tailwind + theme + animations
  lib/
    firebase.ts       Firebase init (env vars only) + config check
    types.ts          Shared Firestore document types
    queries.ts        Firestore read helpers (all stats come from here)
    time.ts           Asia/Dhaka wall-time conversion + formatting
    contests.ts       Pure contest logic: letters, leaderboard, CSV, SHA-256 codes/passwords
    languages.ts      Judge languages: Judge0 id, Monaco id, starter code
    judge.ts          Judge API client + verdict labels
  contexts/
    AuthContext.tsx   Firebase Auth session + profile + role
    ThemeContext.tsx  Light/dark theme state
  hooks/              (reserved for future data hooks)
  components/
    Navbar.tsx        Top navigation + mobile menu + auth state
    Footer.tsx
    Layout.tsx        Page shell + container
    Button.tsx        Button + ButtonLink
    Badge.tsx         Status badges + DemoBadge
    StatCard.tsx      Stat cards, spinner, empty state
    ThemeToggle.tsx
    Cards.tsx         ProblemCard + ContestCard
    ConfigNotice.tsx  Shown when Firebase is not configured
    ProtectedRoute.tsx RequireAuth / RequireAdmin route guards
    ProblemForm.tsx   Admin create/edit form: validation, tags, sample + hidden test cases, file upload
    ConfirmModal.tsx  Styled confirmation dialog for destructive actions
    ContestWizard.tsx Contest creation/edit wizard: details, schedule, problems, access
    ContestProblemPicker.tsx Contest problem selection: letters, points, order, unlock times
    LeaderboardTable.tsx Shared contest standings table
  pages/
    LandingPage.tsx   Hero, stats, upcoming contests, featured problems
    LoginPage.tsx     Real Firebase sign-in with error handling
    RegisterPage.tsx  Real Firebase sign-up (participant by default)
    DashboardPage.tsx Participant dashboard (live Firestore stats)
    ProblemsPage.tsx  Search/filter problem library
    ProblemDetailPage.tsx Problem view (full statement, samples, limits) + Monaco editor + Run/Submit
    ContestsPage.tsx  Contest listing (published + public only) with status filter
    ContestDetailPage.tsx Contest view + private lock + join + problems + live standings
    ProfilePage.tsx   Edit profile + submission history
    SubmissionsPage.tsx Submission history: verdict/problem filters + read-only source view
    AdminDashboard.tsx Live counts, activity, contest list, create-contest wizard
    AdminProblemsPage.tsx Admin problem list: edit, publish/unpublish, delete
    AdminContestPage.tsx Per-contest admin dashboard: live stats, leaderboard, controls, participants
    NotFoundPage.tsx
api/
  judge/run.ts        Self-contained Vercel serverless judge (Judge0): offline
                      JWKS token verification (cached), rate limiting,
                      service-user Firestore reads, verdicts, submission updates
scripts/
  seed.mjs            Demo data seed (problems + contests, isDemo: true; idempotent upsert by slug/title)
  verify-auth.mjs     Live auth verification (throwaway user, deleted afterwards)
  verify-problems.mjs Live problem-management verification (admin + throwaway participant)
  verify-dashboard.mjs Live dashboard/landing verification (admin + throwaway participant)
  verify-judge.mjs    Judge verification: local mode (no Google calls) or production mode with a base URL argument
  verify-judge-local.ts  Local judge checks: live Judge0 scenarios (5 × 3 languages + MLE probe), offline JWT verifier unit test, submit-payload leak assertion
  verify-contests.mjs  Contest-management verification (local only, no Google calls)
  verify-contests-local.ts  Offline contest checks: Dhaka conversion, letters, leaderboard, CSV, SHA-256 hashing
  serve-judge.mjs     Local harness: runs api/judge/run.ts on localhost (no authenticated tests — it cannot sign in as the service user)
firestore.rules       Role-based Firestore security rules
```

## What is intentionally not built yet

- Editorial content
- Email verification and password reset flows
- Approval-based contest registration (registration is open until the deadline; the wizard says so)
- Full live standings for participants (see the limitation below)

See `VERIFICATION.md` for what was checked in this phase.
