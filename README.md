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
- Hidden test cases live in `problems/{id}/hiddenTestCases` and are readable/writable by admins only.
- Submissions can only be created by their owner, and only in the `pending` state.

### Problem management

- **Library** (`/problems`): table with problem ID, title, difficulty, tags, acceptance rate, submissions, and per-user solved status; search by title or ID, difficulty/topic filters, sorting, and pagination. Admins see all statuses with a status filter.
- **Detail page** (`/problems/:id`): full statement (description, input/output format, constraints), sample test cases with explanations, time/memory limits, points, and solved/attempted state. Drafts show a "not available" state to participants; admins get a preview banner with an Edit link.
- **Admin** (`/admin` → Problems tab, or `/admin/problems`): create/edit problems with validation, auto-suggested unique problem IDs (`CP-1001`…), tag chips, sample test cases, hidden test cases (paste or upload `.in`/`.out` files), publish/unpublish, and delete with a confirmation dialog.
- **Hidden-test-case boundary**: hidden cases are stored only in the admin-only `hiddenTestCases` subcollection — never on the problem document, never in a library query, and never fetched by the frontend for non-admins. The judging API likewise never returns hidden cases to participants; it only uses them server-side to judge.

### Judge engine

- **Editor** (`/problems/:id`): Monaco Editor with syntax highlighting, line numbers, formatting action, light/dark theme sync, and adjustable height (Small/Medium/Large). Language selector for C++17, Python 3, Java 17 — changing language loads that language's starter code only when the editor is empty or still holds the previous starter; your written code is never overwritten.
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
  pages/
    LandingPage.tsx   Hero, stats, upcoming contests, featured problems
    LoginPage.tsx     Real Firebase sign-in with error handling
    RegisterPage.tsx  Real Firebase sign-up (participant by default)
    DashboardPage.tsx Participant dashboard (live Firestore stats)
    ProblemsPage.tsx  Search/filter problem library
    ProblemDetailPage.tsx Problem view (full statement, samples, limits) + Monaco editor + Run/Submit
    ContestsPage.tsx  Contest listing with status filter
    ContestDetailPage.tsx Contest view + join + standings placeholder
    ProfilePage.tsx   Edit profile + submission history
    SubmissionsPage.tsx Submission history: verdict/problem filters + read-only source view
    AdminDashboard.tsx Live counts, activity, create contest
    AdminProblemsPage.tsx Admin problem list: edit, publish/unpublish, delete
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
  serve-judge.mjs     Local harness: runs api/judge/run.ts on localhost (no authenticated tests — it cannot sign in as the service user)
firestore.rules       Role-based Firestore security rules
```

## What is intentionally not built yet

- Live contest scoring and real-time standings
- Editorial content
- Email verification and password reset flows

See `VERIFICATION.md` for what was checked in this phase.
