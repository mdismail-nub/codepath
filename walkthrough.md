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

## 2. Judge API & Server-Side Execution Hardening (`/api/judge/run.ts`)

- **Provisioned Database Targeting**: Loaded `/firebase-applet-config.json` fallback (`projectId`, `apiKey`, `firestoreDatabaseId`) and updated all Firestore REST helpers (`firestoreGet`, `firestoreList`, `firestoreRunQuery`, `firestorePatchDocument`, `markSubmission`, `refreshContestStandings`) to target the configured database ID (`ai-studio-codepath-95ef7782-3fe5-4718-a358-9eeeee3249eb`) instead of `(default)`.
- **Pre-Execution Replay, Ownership & Lifecycle Gates**:
  - For `submit` actions, ownership (`submission.userId === uid`), replay protection (`submission.status !== 'pending'` returns HTTP `409`), and contest lifecycle/window/membership validation (`lifecycle` `'draft'`/`'cancelled'` returns HTTP `403`, time window and `problemIds` checks) are verified **before** loading hidden test cases or invoking Judge0.
  - Practice submissions/runs (`!contestId`) reject unpublished problems (`problem.status !== 'published'`) with HTTP `403` before test-case loading or code execution.
- **In-Memory Rate Limiter Pruning**: `rateLimited()` prunes expired timestamps and empty user entries from `rateMap` on every check so long-lived runtimes do not accumulate unbounded memory.

## 3. Client Application, Auth & UI Hardening (`/src/*`)

- **Google Sign-In & Profile Auto-Provisioning (`/src/contexts/AuthContext.tsx`, `/src/pages/LoginPage.tsx`, `/src/pages/RegisterPage.tsx`)**:
  - Added `signInWithGoogle()` using `GoogleAuthProvider` and `signInWithPopup`, plus `ensureUserProfile()` to auto-create `/users/{uid}` documents on first login (and upgrade the verified owner email to `role: 'admin'`).
  - Added `sendEmailVerification` upon email/password registration, `refreshProfile()` for immediate UI sync, and clear error mapping for auth provider/popup errors.
- **Firestore Client Resilience (`/src/lib/firebase.ts`, `/src/lib/queries.ts`, `/src/components/ErrorBoundary.tsx`)**:
  - Initialized Firestore with the named database ID from `/firebase-applet-config.json`, added a startup connection check (`getDocFromServer`), structured `handleFirestoreError` logging preserving error codes, and wrapped the root app in an `ErrorBoundary`.
- **CSV Formula Injection & Banner URL Sanitization (`/src/lib/contests.ts`, `/src/pages/ContestDetailPage.tsx`, `/src/components/ContestWizard.tsx`)**:
  - Prefixed CSV cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with a leading `'` in `csvEscape` to neutralize spreadsheet formula injection while preserving `—` placeholders.
  - Exported and applied `isSafeHttpUrl()` to reject `javascript:` or non-HTTP(S) `bannerUrl` values before storing or rendering `<img src>`.
- **Page & Query Fixes**:
  - Fixed Dashboard recommended problems to filter out all solved problems via `fetchUserProblemProgress(uid)` and compute live contest status.
  - Fixed Profile page infinite loading state when profile creation is pending and added length validation matching Firestore rules.
  - Fixed Contest Detail & Workspace pages to check direct participant docs (`fetchContestParticipationDoc`), gate standings listeners on authorization, and guard missing Firebase config.
  - Added an admin-only idempotent demo data loader (`/src/lib/seedDemo.ts`, `/src/pages/AdminDashboard.tsx`) to populate sample problems, hidden test cases, and contests on demand.

---

## PoC Verification

All adversarial validation cases from `/security_spec.md` are blocked by `/firestore.rules` (linted cleanly with `@firebase/eslint-plugin-security-rules` and deployed) and `/api/judge/run.ts`:

1. **PII Scraping (`GET /users/{otherUid}`)**:
   - *Attempt*: Signed-in participant queries another user's `/users/{uid}` document or lists `/users`.
   - *Result*: Blocked (`PERMISSION_DENIED`) — `/users/{userId}` `get` requires `isOwner(userId) || isAdmin()`, and `list` requires `isAdmin()`.
2. **Self-Privilege Escalation & Spoofed Unverified Admin**:
   - *Attempt*: User creates `/users/{uid}` with `role: "admin"`, mutates `role` on update, or signs in with unverified `mdismailpcc0@gmail.com`.
   - *Result*: Blocked (`PERMISSION_DENIED`) — create permits `role == 'admin'` only when `isBootstrappedAdmin()` (`email_verified == true`), and self-update restricts changed keys to `['displayName', 'bio']`.
3. **Orphaned Hidden Test Cases & Hidden Case Leakage**:
   - *Attempt*: Participant reads `/problems/{id}/hiddenTestCases/{caseId}` or admin creates a hidden case under a nonexistent problem.
   - *Result*: Blocked (`PERMISSION_DENIED`) — hidden cases require `isAdmin()` and `exists(/databases/$(database)/documents/problems/$(problemId))`.
4. **Submission Verdict Forgery, Replay & Contest Window Bypass**:
   - *Attempt*: Client submits `/submissions/{id}` with `status: "accepted"`, `score: 999999`, `code > 65536` bytes, backdated `createdAt`, or posts to `/api/judge/run` for an already-judged submission, unpublished problem, or draft/cancelled contest.
   - *Result*: Blocked — Firestore rules reject non-pending creates, oversized code, and non-`request.time` timestamps; `/api/judge/run` returns HTTP `409` on replay and `403` on draft/cancelled contests or unpublished practice problems before Judge0 execution.
5. **CSV Formula Injection & Unsafe Contest Banner URLs**:
   - *Attempt*: Exporting participant CSV with display name `=CMD(...)` or saving `bannerUrl: "javascript:alert(1)"`.
   - *Result*: Mitigated — `csvEscape` quotes and prefixes `'` before formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`); `isSafeHttpUrl` blocks non-HTTP(S) URLs in both UI and Firestore rules.
6. **Offline Logic & Build Verification**:
   - `npx eslint firestore.rules` verifies rules syntax and security constraints with zero errors.
   - `npm run verify-contests` exercises `csvEscape`, `buildParticipantCsv`, contest lifecycle, registration, and access-code hashing.
   - `npx tsx scripts/verify-judge-local.ts` exercises JWT decoding, Judge0 status mapping, payload shaping, contest window gating, and standings recalculation.
   - `npm run build` (`tsc -b && vite build`) and `npm run lint` (`oxlint`) verify full TypeScript compilation, bundling, and linting.
