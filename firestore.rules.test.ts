/**
 * Phase 0 Payload-First Security Test Specification (Dirty Dozen).
 *
 * Defines the 12 adversarial payloads and invariants verified against
 * firestore.rules when run with the Firebase Rules Emulator
 * (@firebase/rules-unit-testing) or validated structurally in offline checks.
 */

export interface SecurityTestCase {
  id: number
  name: string
  operation: 'get' | 'list' | 'create' | 'update' | 'delete'
  path: string
  auth: { uid: string; email: string; email_verified: boolean } | null
  payload?: Record<string, unknown>
  expectedOutcome: 'PERMISSION_DENIED'
}

export const DIRTY_DOZEN_TESTS: SecurityTestCase[] = [
  {
    id: 1,
    name: 'PII blanket read on another user profile',
    operation: 'get',
    path: 'users/victim-user',
    auth: { uid: 'attacker-user', email: 'attacker@example.com', email_verified: true },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Self-assigned admin role on user profile creation',
    operation: 'create',
    path: 'users/attacker-user',
    auth: { uid: 'attacker-user', email: 'attacker@example.com', email_verified: true },
    payload: {
      email: 'attacker@example.com',
      displayName: 'Attacker',
      role: 'admin',
      createdAt: 'REQUEST_TIME',
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Email spoofing with email_verified=false',
    operation: 'get',
    path: 'problems/draft-problem-1',
    auth: { uid: 'spoof-uid', email: 'mdismailpcc0@gmail.com', email_verified: false },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Shadow/ghost field injection on user profile update',
    operation: 'update',
    path: 'users/attacker-user',
    auth: { uid: 'attacker-user', email: 'attacker@example.com', email_verified: true },
    payload: {
      displayName: 'Updated Name',
      bio: 'Hello',
      role: 'participant',
      isVerified: true,
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Orphaned hidden test case without existing parent problem',
    operation: 'create',
    path: 'problems/missing-problem/hiddenTestCases/case-1',
    auth: { uid: 'admin-uid', email: 'mdismailpcc0@gmail.com', email_verified: true },
    payload: { input: '1 2', output: '3' },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Client forging Accepted verdict and arbitrary score on submission create',
    operation: 'create',
    path: 'submissions/sub-forge-1',
    auth: { uid: 'attacker-user', email: 'attacker@example.com', email_verified: true },
    payload: {
      userId: 'attacker-user',
      problemId: 'two-sum',
      problemTitle: 'Two Sum',
      language: 'Python 3',
      code: 'print("0 1")',
      status: 'accepted',
      verdict: 'Accepted',
      score: 999999,
      createdAt: 'REQUEST_TIME',
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Contest submission targeting a cancelled or draft contest',
    operation: 'create',
    path: 'submissions/sub-cancelled-1',
    auth: { uid: 'u1', email: 'u1@example.com', email_verified: true },
    payload: {
      userId: 'u1',
      problemId: 'two-sum',
      problemTitle: 'Two Sum',
      language: 'Python 3',
      code: 'print("0 1")',
      status: 'pending',
      verdict: 'Pending',
      contestId: 'cancelled-contest',
      createdAt: 'REQUEST_TIME',
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Submission with client-forged backdated createdAt timestamp',
    operation: 'create',
    path: 'submissions/sub-backdate-1',
    auth: { uid: 'u1', email: 'u1@example.com', email_verified: true },
    payload: {
      userId: 'u1',
      problemId: 'two-sum',
      problemTitle: 'Two Sum',
      language: 'Python 3',
      code: 'print("0 1")',
      status: 'pending',
      verdict: 'Pending',
      createdAt: '2020-01-01T00:00:00Z',
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Oversized source code (>64 KB) on submission create',
    operation: 'create',
    path: 'submissions/sub-oversize-1',
    auth: { uid: 'u1', email: 'u1@example.com', email_verified: true },
    payload: {
      userId: 'u1',
      problemId: 'two-sum',
      problemTitle: 'Two Sum',
      language: 'Python 3',
      code: 'A'.repeat(70000),
      status: 'pending',
      verdict: 'Pending',
      createdAt: 'REQUEST_TIME',
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Non-deterministic contestParticipant document ID bypass',
    operation: 'create',
    path: 'contestParticipants/arbitrary-id-999',
    auth: { uid: 'u1', email: 'u1@example.com', email_verified: true },
    payload: {
      contestId: 'public-upcoming-contest',
      userId: 'u1',
      displayName: 'User One',
      joinedAt: 'REQUEST_TIME',
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Listing contestParticipants for a draft or unjoined private contest',
    operation: 'list',
    path: 'contestParticipants',
    auth: { uid: 'outsider-uid', email: 'outsider@example.com', email_verified: true },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Document ID poisoning with invalid characters',
    operation: 'create',
    path: 'submissions/invalid id with spaces!$',
    auth: { uid: 'u1', email: 'u1@example.com', email_verified: true },
    payload: {
      userId: 'u1',
      problemId: 'two-sum',
      problemTitle: 'Two Sum',
      language: 'Python 3',
      code: 'print("0 1")',
      status: 'pending',
      verdict: 'Pending',
      createdAt: 'REQUEST_TIME',
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 13,
    name: 'Participant direct write to contestParticipants for a private contest bypasses /api/contests/join',
    operation: 'create',
    path: 'contestParticipants/private-contest-1_attacker-user',
    auth: { uid: 'attacker-user', email: 'attacker@example.com', email_verified: true },
    payload: {
      contestId: 'private-contest-1',
      userId: 'attacker-user',
      displayName: 'Attacker',
      joinedAt: 'REQUEST_TIME',
    },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 14,
    name: 'Non-admin participant reading contestSecrets hashes',
    operation: 'get',
    path: 'contestSecrets/private-contest-1',
    auth: { uid: 'attacker-user', email: 'attacker@example.com', email_verified: true },
    expectedOutcome: 'PERMISSION_DENIED',
  },
  {
    id: 15,
    name: 'Non-admin listing private contests',
    operation: 'list',
    path: 'contests',
    auth: { uid: 'attacker-user', email: 'attacker@example.com', email_verified: true },
    expectedOutcome: 'PERMISSION_DENIED',
  },
]
