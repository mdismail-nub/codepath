# Security Summary

This walkthrough documents the security audit, Firestore rule hardening, judge backend fixes, and authentication/data-flow fixes applied across the CodePath application.

## 1. Firestore Rules & Data Model Hardening (`/firestore.rules`)

- **Default-Deny Catch-All**: All unspecified document paths under `/databases/{database}/documents/{document=**}` are denied for both reads and writes.
- **PII Isolation (`/users/{userId}`)**:
  - User documents (which contain user `email` addresses) are readable on `get` only by the owning user (`request.auth.uid == userId`) or a verified admin (`isAdmin()`), and `list` queries are restricted to admins.
  - Self-registration requires `email == request.auth.token.email`, `role == 'participant'` (except verified bootstrapped admin `mdismailpcc0@gmail.com`), and `createdAt == request.time`.
  - Self-updates are restricted via `diff(existing()).affectedKeys().hasOnly(['displayName', 'bio'])` with immutable `role`, `email`, and `createdAt`.
- **Admin Privilege Verification**:
  - `isBootstrappedAdmin()` strictly enforces `request.auth.token.email_verified == true` alongside `request.auth.token.email == 'mdismailpcc0@gmail.com'` so an unverified account cannot claim owner privileges.
- **Hidden Test Cases & Problem Access (`/problems/{problemId}`)**:
  - Public and participant reads on `/problems/{problemId}` are gated on `status == 'published'` (admins retain full read/write access).
  - `/problems/{problemId}/hiddenTestCases/{caseId}` is strictly readable and writable by admins only, and writes verify parent problem existence via `exists(...)`.
- **Submission Verdict Authority (`/submissions/{submissionId}`)**:
  - Clients can only create submissions for themselves (`userId == request.auth.uid`) in `status == 'pending'`, `verdict == 'Pending'`, and `createdAt == request.time`, with no client-supplied judge result fields (`score`, `passedCases`, `totalCases`, `timeMs`, `memoryKb`, `error`, `judgedAt`), `code` bounded to 64 KB (`<= 65536` bytes), and an existing parent `/problems/{problemId}`.
  - Submissions tied to a `contestId` require the contest to have `lifecycle == 'published'`, an active contest window (`startAt <= request.time < endAt`), active participant registration (`contestParticipants/{contestId}_{uid}`), and `problemId in contest.problemIds`.
  - Only admins (including the server-side judge service account) can update or delete submissions, with `userId`, `problemId`, and `createdAt` locked against mutation.
- **Contest Registration & Standings Isolation**:
  - `/contestParticipants/{docId}` enforces deterministic document IDs (`{contestId}_{request.auth.uid}`), server-timestamped `joinedAt == request.time`, `lifecycle == 'published'`, and open registration deadlines (`request.time < endAt` and optional `registrationDeadline`).
  - Listing or reading registrations and `/contestStandings/{contestId}` is restricted to admins, the owning participant, public published contests, or registered participants of published private contests.
- **Path ID, URL & Volumetric Bounds**:
  - Single-document paths validate `isValidId(id)` (`^[a-zA-Z0-9_-]+$`, `1..128` chars).
  - Contest `bannerUrl` requires `https?://` scheme in rules and strict URL validation in UI.
  - All strings, lists, numbers, and timestamps across collections have explicit type and upper-bound checks.

## 2. Judge API & Server-Side Execution Hardening (`/api/judge/run.ts`, `/api/contests/join.ts`)

- **Project-Aware Firebase & Database Resolution**: Added `resolveServerFirebaseConfig` / `resolveFirebaseSettings` so overriding `VITE_FIREBASE_PROJECT_ID` (for example `codepath-3c65b`) without `VITE_FIREBASE_DATABASE_ID` targets `(default)` rather than inheriting the sandbox named database from `/firebase-applet-config.json`.
- **Submit Output Sanitization & Source/Language Binding**:
  - `validateSubmissionBinding` verifies `submission.userId`, `problemId`, `status === 'pending'`, exact `submission.code === source`, and matching `languageKey`/`language` **before** reading hidden test cases or calling Judge0.
  - `pending -> judging` claims use Firestore `currentDocument.updateTime` preconditions (fail-closed HTTP `409` on contention or replay).
  - Submit-mode responses (`buildSubmitPayload`) and persisted `submissions/{id}` error updates omit `stdout`, `stderr`, `compileOutput`, and all hidden test inputs/outputs.
- **Judge0 Resilience & Shared Rate Limiting**:
  - Added `AbortController` request timeouts, bounded transient retries (`429`, `502`, `503`, `504`), a Case 0 compilation-error fast-fail gate, and bounded concurrency (`2`).
  - Added Firestore-backed shared rate limiting (`judgeRateLimits/{sha256}`) with graceful in-memory fallback and a pre-auth per-IP burst guard.
- **Server-Side Private Contest Verification (`/api/contests/join.ts`)**:
  - Stores SHA-256 access code and password hashes in admin-only `contestSecrets/{contestId}` and verifies joins via `POST /api/contests/join` with constant-time `timingSafeEqual` comparisons and deterministic `{contestId}_{uid}` writes omitting `email`.
  - Direct client creation of `contestParticipants` for private or password-protected contests is denied by `/firestore.rules`.

## 3. Client Application, Exports & UI Hardening (`/src/*`)

- **Contest Overview, Join & Workspace (`/src/pages/ContestDetailPage.tsx`, `/src/pages/AdminContestPage.tsx`, `/src/pages/ContestWorkspacePage.tsx`, `/src/components/ContestWizard.tsx`)**:
  - Stripped `?code=` parameters immediately on load, removed `sessionStorage` bypasses and client-side hash comparisons, hid private contest problems/participants/standings until joined, and routed joins through `POST /api/contests/join`.
  - Added CodePath PDF (multi-page via `jspdf` + `jspdf-autotable`) and crisp high-DPI PNG standings exports (`src/lib/standingsExport.ts`) with Asia/Dhaka timestamps and zero private email/userId PII.
- **Google Sign-In, Redirect Safety & Recent Submissions (`/src/contexts/AuthContext.tsx`, `/src/pages/LoginPage.tsx`, `/src/pages/RegisterPage.tsx`, `/src/pages/DashboardPage.tsx`)**:
  - Validated post-auth `from` redirects as internal paths, added Google sign-in and email verification on signup, and added the `Recent Submissions` widget on `/dashboard`.
- **CSV Formula Injection & Banner URL Sanitization (`/src/lib/contests.ts`)**:
  - Prefixed CSV cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with `'` and validated `bannerUrl` against `http:`/`https:`.

---

## Local Verification Coverage

- `npm run typecheck`, `npm run lint`, and `npm run build` verify TypeScript types, linting rules, and production bundling.
- `npx eslint firestore.rules` validates Firestore rules syntax and security constraints.
- `npm run verify-contests` tests Asia/Dhaka times, problem ordering, ICPC/Points scoring, `resolveFirebaseSettings`, `handleContestJoinRequest`, and PDF/PNG standings export output.
- `npx tsx scripts/verify-judge-local.ts` exercises offline JWT verification, Judge0 retry recovery, submit secret-leak regression, source/language binding mismatches, atomic claim replay conflicts, rate limiting, and live Judge0 scenarios.

