# CodePath

A clean, fast, user-friendly competitive programming platform — built from
scratch with Vite, React, TypeScript, Tailwind CSS, React Router, and
Firebase (Auth + Cloud Firestore).

This is the **foundation phase**: visual design, real authentication,
role-based navigation, problem/contest browsing, and the admin dashboard.
The judging engine (compiling and running submitted code) is intentionally
**not** included yet — submissions are stored with status `pending` and the
architecture is ready for a judge to be added later.

## Features

- Landing page with live platform statistics, upcoming contests, and featured problems
- Real Firebase email/password authentication (no fake auth)
- Roles stored in Firestore (`users/{uid}.role`): `participant` (default) and `admin`
- Role-based route guards — participants can never reach `/admin`
- Participant dashboard with live stats from Firestore (solved, submissions, acceptance rate)
- Problem library with search, difficulty, and topic filters
- Contest listing and detail pages with a working join button
- Problem detail pages with full statement, sample test cases, limits, and a submit-solution form (stored, not yet judged)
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
- **Hidden-test-case boundary**: hidden cases are stored only in the admin-only `hiddenTestCases` subcollection — never on the problem document, never in a library query, and never fetched by the frontend for non-admins. The future judging/submission API must likewise never return hidden cases to participants; it may only use them server-side to judge.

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
    ProblemDetailPage.tsx Problem view (full statement, samples, limits) + submit-solution form
    ContestsPage.tsx  Contest listing with status filter
    ContestDetailPage.tsx Contest view + join + standings placeholder
    ProfilePage.tsx   Edit profile + submission history
    AdminDashboard.tsx Live counts, activity, create contest
    AdminProblemsPage.tsx Admin problem list: edit, publish/unpublish, delete
    NotFoundPage.tsx
scripts/
  seed.mjs            Demo data seed (problems + contests, isDemo: true; idempotent upsert by slug/title)
  verify-auth.mjs     Live auth verification (throwaway user, deleted afterwards)
  verify-problems.mjs Live problem-management verification (admin + throwaway participant)
firestore.rules       Role-based Firestore security rules
```

## What is intentionally not built yet

- Code execution / judging (submissions are stored as `pending`)
- Live contest scoring and real-time standings
- Editorial content
- Email verification and password reset flows

See `VERIFICATION.md` for what was checked in this phase.
