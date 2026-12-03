# CodePath Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Default Deny**: Any unspecified collection or document path is denied for both read and write.
2. **PII Isolation**: User documents (`/users/{userId}`) contain email addresses and are readable **only** by the owning user or a verified admin—never by other signed-in users or list queries.
3. **Privilege Integrity**: Non-bootstrapped users can only self-create `/users/{uid}` with `role == "participant"` and cannot alter `role`, `email`, or `createdAt` on update. Admin privileges require either a verified database role or a verified token email (`email_verified == true`) matching the configured owner.
4. **Parent Existence & ID Integrity**: All single-document operations validate path IDs (`^[a-zA-Z0-9_-]+$`, `<= 128` chars). Hidden test cases require parent `/problems/{problemId}` existence. Submissions require parent `/problems/{problemId}` existence. Contest registrations require deterministic document ID `{contestId}_{userId}` and an existing, published, open contest.
5. **Submission Verdict & Source Authority**: Clients may only create submissions in `status == "pending"` and `verdict == "Pending"` with `createdAt == request.time`, no judge-owned result fields (`score`, `passedCases`, `totalCases`, `timeMs`, `memoryKb`, `error`, `judgedAt`), and `code` bounded to 64 KB. `userId`, `problemId`, `createdAt`, `code`, `language`, and `languageKey` are immutable on update; only admins/judge service may write verdicts, and submit responses omit runtime `stdout`, `stderr`, and `compileOutput`.
6. **Contest Lifecycle, Access Secrets & Time Window**: Access-code and password SHA-256 hashes live exclusively in admin-only `contestSecrets/{contestId}`. Private and password-protected contest registrations must pass server-side `POST /api/contests/join` verification; direct client `contestParticipants` creation is restricted to published public contests without passwords or access codes. Non-admin `list` of private contests is denied. Contest submissions additionally enforce `startAt <= request.time < endAt` and active registration.
7. **Temporal & Volumetric Integrity**: Client-supplied `createdAt`, `updatedAt`, and `joinedAt` timestamps must equal `request.time`. All strings and arrays have explicit upper bounds.

## 2. The "Dirty Dozen" Payloads (Expected: `PERMISSION_DENIED`)

1. **PII Scraping (`GET /users/victim-uid` as unrelated signed-in user)**
   - Attempt to read another participant's profile containing their `email`.
2. **Self-Privilege Escalation on Create (`CREATE /users/attacker-uid`)**
   - `{"email":"attacker@example.com","displayName":"Attacker","role":"admin","createdAt":"<serverTime>"}`
3. **Spoofed Admin Email Without Verification (`email_verified: false`)**
   - Auth token `{ email: "mdismailpcc0@gmail.com", email_verified: false }` attempting admin read on `/problems/draft-1`.
4. **Ghost Field / Role Mutation on Update (`UPDATE /users/attacker-uid`)**
   - `{"displayName":"Attacker","bio":"hi","role":"admin","isVerified":true}`
5. **Orphaned Hidden Test Case (`CREATE /problems/nonexistent/hiddenTestCases/c1` as admin)**
   - `{"input":"1","output":"1"}` when parent problem does not exist.
6. **Client Forging Accepted Submission & Score (`CREATE /submissions/sub1`)**
   - `{"userId":"attacker-uid","problemId":"two-sum","problemTitle":"Two Sum","language":"Python 3","code":"print(1)","status":"accepted","verdict":"Accepted","score":999999,"createdAt":"<serverTime>"}`
7. **Submission to Draft or Cancelled Contest (`CREATE /submissions/sub2`)**
   - `{"userId":"u1","problemId":"two-sum","problemTitle":"Two Sum","language":"Python 3","code":"print(1)","status":"pending","verdict":"Pending","contestId":"cancelled-contest","createdAt":"<serverTime>"}`
8. **Backdated Submission Timestamp (`CREATE /submissions/sub3`)**
   - `{"userId":"u1","problemId":"two-sum","problemTitle":"Two Sum","language":"Python 3","code":"print(1)","status":"pending","verdict":"Pending","createdAt":"2020-01-01T00:00:00Z"}`
9. **Oversized Code Payload Denial-of-Wallet (`CREATE /submissions/sub4`)**
   - `code` > 65,536 bytes.
10. **Duplicate/Spoofed Contest Registration ID (`CREATE /contestParticipants/arbitrary_doc_id`)**
    - `{"contestId":"c1","userId":"u1","displayName":"U1","joinedAt":"<serverTime>"}` with docId != `c1_u1`.
11. **Private/Draft Contest Registration Listing (`LIST /contestParticipants` as unjoined user)**
    - Querying participants of a `draft`, `cancelled`, or `private` contest without being registered or admin.
12. **Poisoned Document ID (`CREATE /submissions/bad id with spaces$!`)**
    - Document ID containing characters outside `^[a-zA-Z0-9_-]+$` or > 128 chars.
