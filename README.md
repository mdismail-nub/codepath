# CodePath

A clean, fast, user-friendly competitive programming platform — built from
scratch with Vite, React, TypeScript, Tailwind CSS, React Router, and
Firebase (Auth + Cloud Firestore), with a real online judge powered by
Judge0 behind a Vercel serverless function.

## Features

- Landing page with live platform statistics, upcoming contests, and featured problems
- Real Firebase email/password and Google authentication (`src/contexts/AuthContext.tsx`)
- Roles stored in Firestore (`users/{uid}.role`): `participant` (default) and `admin`
- Role-based route guards — participants can never reach `/admin`
- Participant dashboard with live stats and a Recent Submissions widget (status, language, timestamp of the last 5 submissions)
- Problem library with search, difficulty, and topic filters
- Contest listing and detail pages with server-verified join (`POST /api/contests/join`)
- Dedicated contestant workspace (`/contests/:id/workspace`): problem sidebar with per-problem status (Not attempted / Attempted / Accepted), full problem statement, Monaco editor with Run/Submit, live countdown from the server clock, live ICPC standings, PDF/PNG standings export, and a My submissions tab — read-only for admins and after the contest ends
- Live ICPC standings computed server-side by the judge function after every judged contest submission (`contestStandings/{contestId}`), with per-contest scoring configuration (ICPC with 20 penalty minutes per wrong submission, compilation errors excluded by default; or points mode)
- Complete contest management: multi-step creation wizard (details, schedule in Asia/Dhaka, problems, access), problem assignment with letters/points/order/unlock times, draft/publish/cancel/start/end controls with confirmations, per-contest admin dashboard with live leaderboard (CSV + PDF/PNG export) and submissions monitor, participant management, and invitation links
- Private contests: hidden from non-admin listings, gated behind server-side access-code/password verification (`POST /api/contests/join` + admin-only `contestSecrets/{contestId}`), registration deadlines, and duplicate-join prevention
- Problem detail pages with full statement, sample test cases, limits, and a Monaco code editor with Run (samples) and Submit (hidden suite) — real verdicts from the judge without leaking hidden test cases or runtime stdout/stderr on submit
- Real online judge: C++17, Python 3, Java 17, executed sandboxed by Judge0 via a serverless endpoint (`api/judge/run.ts`) with atomic claim locks, code/language binding, bounded concurrency, retries, and timeouts
- Submission history page (`/submissions`) with verdict/problem filters and read-only source viewing
- Complete problem management: admin create/edit/publish/unpublish/delete with sample + hidden test cases, file upload, and validation
- Hidden test cases stored in an admin-only Firestore subcollection — participants can never read them, and the frontend never fetches them for non-admins
- User profile with editable display name/bio and full submission history + contest history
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

- Users can create only their own profile document, and only with `role: "participant"` (except the verified bootstrapped admin email).
- Users can update their own profile (`displayName`, `bio`) without altering `role`, `email`, or `createdAt`.
- Only admins can create/update/delete problems and contests.
- Problems are publicly readable only when `status == "published"`; drafts and unpublished problems are admin-only.
- Contests: drafts and cancelled contests are admin-only; published public contests are readable by anyone; published private contests allow signed-in document `get` (invitation link screen) while non-admin `list` of private contests is denied. Secret hashes live in admin-only `contestSecrets/{contestId}`.
- Contest participants: open public contests without a password allow direct self-registration (`{contestId}_{uid}` without `email`); private or password-protected contests require server-side verification via `POST /api/contests/join`.
- Hidden test cases live in `problems/{id}/hiddenTestCases` and are readable/writable by admins only.
- Submissions can only be created by their owner in `pending` state, with `code`, `language`, and `languageKey` immutable after creation; only admins/judge service can write verdicts.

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
- **Server-side private contest verification** (`api/contests/join.ts`): SHA-256 hashes of access codes and contest passwords are stored exclusively in admin-only `contestSecrets/{contestId}`. `POST /api/contests/join` verifies the caller's Firebase ID token offline, validates contest registration status, checks credentials in constant time, and writes `contestParticipants/{contestId}_{uid}` without exposing `email`. Direct client registration for private or password-protected contests is denied by `firestore.rules`.
- **Live standings & exports**: live server-computed `contestStandings/{contestId}` is visible to participants and admins, and can be exported from `/contests/:id`, `/contests/:id/workspace`, and `/admin/contests/:id` as **PDF** (multi-page table with CodePath header and Asia/Dhaka timestamp) or **PNG** (high-DPI image), omitting private user PII (`email`, internal `userId`). Admin participant CSV exports resolve emails from `users/{uid}` and escape spreadsheet formula triggers.

### Firebase project & database targeting

- `VITE_FIREBASE_*` overrides `firebase-applet-config.json`.
- When `VITE_FIREBASE_PROJECT_ID` is set to another Firebase project (such as production `codepath-3c65b`) without `VITE_FIREBASE_DATABASE_ID`, both client (`src/lib/firebaseConfig.ts`) and serverless endpoints (`api/judge/run.ts`, `api/contests/join.ts`) target the project's `(default)` database and never fall back to the sandbox named database in `firebase-applet-config.json`.
- Set `VITE_FIREBASE_DATABASE_ID` explicitly only when targeting a custom non-default Firestore database.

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
- **Submit**: creates a `submissions/{id}` document (`status: "pending"`), then `api/judge/run.ts` binds execution to the exact stored `code` and `languageKey`, atomically claims `pending -> judging` via Firestore `currentDocument.updateTime` precondition, runs hidden tests on Judge0 with bounded concurrency and transient retries, and returns pass/fail, verdict, time, memory, and score only — **never** `stdout`, `stderr`, `compileOutput`, or hidden test data.
- **Architecture** (`api/judge/run.ts`, POST `/api/judge/run`): a self-contained Vercel function — it imports nothing from `src/`:
  1. Verifies the caller's Firebase ID token offline against Google's public JWKS.
  2. Rate limits requests per user via shared Firestore buckets (`judgeRateLimits`, falling back gracefully if not yet indexed/published) plus a per-IP burst guard.
  3. Validates source/language binding and atomically claims `pending -> judging` before reading hidden test cases or executing code.
  4. Signs in as the dedicated judge service user (`JUDGE_SERVICE_EMAIL` / `JUDGE_SERVICE_PASSWORD`) to read problems, hidden test cases, and write verdicts / recompute `contestStandings/{contestId}`.
  5. Executes cases on Judge0 with `AbortController` timeouts, bounded retries (`429`/`502`/`503`/`504`), Case 0 CE fast-fail gate, and concurrency of `2`. If Judge0 fails, the submission is marked `internal-error` and HTTP `502` is returned — never a fake verdict.
- **Languages**: C++17 (`54`), Python 3 (`71`), Java 17 (`91`) in `src/lib/languages.ts` and `api/judge/run.ts`.
- **Judge service user**: create a Firebase user (e.g. `judge@codepath.app`), set `role: "admin"` on its `users/{uid}` document, and set `JUDGE_SERVICE_EMAIL` / `JUDGE_SERVICE_PASSWORD` in `.env` and Vercel env vars.
- **Submissions** (`/submissions`): own submissions with problem, language, verdict, time, date; filter by verdict and problem; expand any row to view source code read-only.

### 6. Seed demo data (optional)

```bash
npm run seed
```

Writes 8 demo problems and 4 demo contests (upsert by slug/title).

### 7. Run the app

```bash
npm run dev
```

Open http://localhost:3000 (Express + Vite middleware serving the SPA and `/api/*` endpoints).

## Creating an admin

Self-registration always creates participants. To make an admin:

1. Register an account through the app.
2. In the Firebase console, open **Firestore → users → {uid}** and set `role` to `"admin"`.
3. Log out and back in — the Admin link appears in the navigation.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Express + Vite dev server on port 3000 |
| `npm run start` | Start production server (`server.ts`) on port 3000 |
| `npm run build` | Typecheck + production Vite build |
| `npm run typecheck` | TypeScript check (`tsconfig.app.json`) |
| `npm run lint` | Lint check (`oxlint`) |
| `npx eslint firestore.rules` | Security rules lint (`@firebase/eslint-plugin-security-rules`) |
| `npm run verify-contests` | Offline contest, join API, config, scoring, and PDF/PNG export checks |
| `npx tsx scripts/verify-judge-local.ts` | Offline judge security checks + live Judge0 checks |
| `node --env-file=.env scripts/migrate-contests.mjs --dry-run` | Preview contest secret isolation & schema backfill (`--apply` writes changes) |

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
- Password reset flows
- Approval-based contest registration (registration is open until the deadline)

See `VERIFICATION.md` for verified checks and pending production deployment actions.
