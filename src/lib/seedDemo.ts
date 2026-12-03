import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore'
import { db } from './firebase'
import type { Contest, Problem } from './types'

interface DemoProblemSeed {
  title: string
  slug: string
  problemCode: string
  difficulty: Problem['difficulty']
  tags: string[]
  description: string
  inputFormat: string
  outputFormat: string
  constraints: string
  sampleTestCases: Problem['sampleTestCases']
  hiddenTestCases: Array<{ input: string; output: string }>
  timeLimitMs: number
  memoryLimitMb: number
  points: number
  status: Problem['status']
  acceptanceRate: number
  totalSubmissions: number
}

const DEMO_PROBLEMS: DemoProblemSeed[] = [
  {
    title: 'Hello, CodePath',
    slug: 'hello-codepath',
    problemCode: 'CP-1001',
    difficulty: 'Easy',
    tags: ['implementation', 'beginner'],
    description:
      'Write a program that prints exactly "Hello, CodePath" followed by a newline.\n\nThis is the traditional first problem on the platform — there is no trick, just get something running and submitted.',
    inputFormat: 'There is no input.',
    outputFormat: 'Print the single line "Hello, CodePath".',
    constraints: 'None.',
    sampleTestCases: [
      {
        input: '',
        output: 'Hello, CodePath',
        explanation: 'With no input, the program prints the required greeting.',
      },
    ],
    hiddenTestCases: [
      { input: '', output: 'Hello, CodePath' },
      { input: '', output: 'Hello, CodePath' },
    ],
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 100,
    status: 'published',
    acceptanceRate: 96,
    totalSubmissions: 1240,
  },
  {
    title: 'Two Sum',
    slug: 'two-sum',
    problemCode: 'CP-1002',
    difficulty: 'Easy',
    tags: ['array', 'hash map'],
    description:
      'Given an array of integers nums and an integer target, print the two 0-based indices of the numbers that add up to target.\n\nYou may assume each input has exactly one solution, and you may not use the same element twice.',
    inputFormat:
      'Line 1: integer n\nLine 2: n space-separated integers\nLine 3: integer target',
    outputFormat: 'Print two space-separated indices.',
    constraints: '2 <= n <= 10^4',
    sampleTestCases: [
      {
        input: '4\n2 7 11 15\n9',
        output: '0 1',
        explanation: 'nums[0] + nums[1] = 2 + 7 = 9.',
      },
      {
        input: '3\n3 2 4\n6',
        output: '1 2',
        explanation: 'nums[1] + nums[2] = 2 + 4 = 6.',
      },
    ],
    hiddenTestCases: [
      { input: '2\n-1 -2\n-3', output: '0 1' },
      { input: '5\n1 2 3 4 5\n9', output: '3 4' },
    ],
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 100,
    status: 'published',
    acceptanceRate: 78,
    totalSubmissions: 3120,
  },
  {
    title: 'FizzBuzz',
    slug: 'fizzbuzz',
    problemCode: 'CP-1003',
    difficulty: 'Easy',
    tags: ['implementation', 'math'],
    description:
      'Given an integer n, print numbers 1 to n, one per line. For multiples of 3 print "Fizz", for multiples of 5 print "Buzz", and for multiples of both print "FizzBuzz".',
    inputFormat: 'A single integer n.',
    outputFormat: 'Print n lines.',
    constraints: '1 <= n <= 10^5',
    sampleTestCases: [
      {
        input: '5',
        output: '1\n2\nFizz\n4\nBuzz',
        explanation: '3 is divisible by 3 and 5 is divisible by 5.',
      },
    ],
    hiddenTestCases: [
      { input: '1', output: '1' },
      { input: '15', output: '1\n2\nFizz\n4\nBuzz\nFizz\n7\n8\nFizz\nBuzz\n11\nFizz\n13\n14\nFizzBuzz' },
    ],
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 100,
    status: 'published',
    acceptanceRate: 94,
    totalSubmissions: 2100,
  },
  {
    title: 'Valid Parentheses',
    slug: 'valid-parentheses',
    problemCode: 'CP-1004',
    difficulty: 'Medium',
    tags: ['stack', 'string'],
    description:
      'Given a string s containing only "(", ")", "{", "}", "[" and "]", print "true" if the brackets are properly nested and closed, or "false" otherwise.',
    inputFormat: 'A single line containing string s.',
    outputFormat: 'Print "true" or "false".',
    constraints: '1 <= |s| <= 10^4',
    sampleTestCases: [
      { input: '()[]{}', output: 'true', explanation: 'Every bracket closes in order.' },
      { input: '([)]', output: 'false', explanation: 'Mismatched closing order.' },
    ],
    hiddenTestCases: [
      { input: '{[]}', output: 'true' },
      { input: '(((', output: 'false' },
    ],
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    points: 200,
    status: 'published',
    acceptanceRate: 62,
    totalSubmissions: 1875,
  },
  {
    title: 'Coin Change',
    slug: 'coin-change',
    problemCode: 'CP-1005',
    difficulty: 'Medium',
    tags: ['dynamic programming'],
    description:
      'Given coin denominations and a target amount, find the fewest number of coins needed to make up that amount, or print -1 if impossible.',
    inputFormat:
      'Line 1: integer n\nLine 2: n space-separated coin values\nLine 3: integer amount',
    outputFormat: 'Print minimum coins needed or -1.',
    constraints: '1 <= n <= 12, 0 <= amount <= 10^4',
    sampleTestCases: [
      { input: '3\n1 2 5\n11', output: '3', explanation: '11 = 5 + 5 + 1.' },
      { input: '1\n2\n3', output: '-1', explanation: 'Cannot form 3 with coin 2.' },
    ],
    hiddenTestCases: [
      { input: '3\n1 2 5\n0', output: '0' },
      { input: '2\n1 3\n7', output: '3' },
    ],
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    points: 200,
    status: 'published',
    acceptanceRate: 41,
    totalSubmissions: 1120,
  },
]

export async function seedDemoContent(createdByUid: string | null): Promise<{
  problemsCount: number
  contestsCount: number
}> {
  for (const problem of DEMO_PROBLEMS) {
    const { hiddenTestCases, ...fields } = problem
    const ref = doc(db, 'problems', problem.slug)
    const existing = await getDoc(ref)
    const baseData = {
      ...fields,
      sampleTestCaseCount: problem.sampleTestCases.length,
      hiddenTestCaseCount: hiddenTestCases.length,
      isDemo: true,
      createdBy: createdByUid,
      updatedAt: serverTimestamp(),
    }
    if (existing.exists()) {
      await updateDoc(ref, baseData)
    } else {
      await setDoc(ref, {
        ...baseData,
        createdAt: serverTimestamp(),
      })
    }

    const hiddenRef = collection(db, 'problems', problem.slug, 'hiddenTestCases')
    const wantedIds = new Set(hiddenTestCases.map((_, i) => `${problem.slug}-hidden-${i + 1}`))
    const existingHidden = await getDocs(hiddenRef)
    for (const d of existingHidden.docs) {
      if (!wantedIds.has(d.id)) await deleteDoc(d.ref)
    }
    for (let i = 0; i < hiddenTestCases.length; i++) {
      await setDoc(doc(hiddenRef, `${problem.slug}-hidden-${i + 1}`), hiddenTestCases[i])
    }
  }

  const now = Date.now()
  const hour = 60 * 60 * 1000
  const day = 24 * hour

  const demoContests: Array<{
    id: string
    title: string
    description: string
    status: Contest['status']
    startAt: Date
    endAt: Date
    durationMinutes: number
    problemIds: string[]
    contestProblems: Contest['contestProblems']
  }> = [
    {
      id: 'codepath-weekly-12',
      title: 'CodePath Weekly #12',
      description:
        'A two-hour rated practice round featuring beginner and intermediate algorithmic problems.',
      status: 'upcoming',
      startAt: new Date(now + 2 * day),
      endAt: new Date(now + 2 * day + 2 * hour),
      durationMinutes: 120,
      problemIds: ['hello-codepath', 'two-sum', 'valid-parentheses'],
      contestProblems: [
        { problemId: 'hello-codepath', letter: 'A', points: 100, order: 0, availableAt: null },
        { problemId: 'two-sum', letter: 'B', points: 100, order: 1, availableAt: null },
        { problemId: 'valid-parentheses', letter: 'C', points: 200, order: 2, availableAt: null },
      ],
    },
    {
      id: 'beginner-sprint',
      title: 'Beginner Sprint',
      description: 'A friendly 90-minute warmup round — ideal for trying your first contest.',
      status: 'running',
      startAt: new Date(now - 15 * 60 * 1000),
      endAt: new Date(now + 75 * 60 * 1000),
      durationMinutes: 90,
      problemIds: ['hello-codepath', 'fizzbuzz'],
      contestProblems: [
        { problemId: 'hello-codepath', letter: 'A', points: 100, order: 0, availableAt: null },
        { problemId: 'fizzbuzz', letter: 'B', points: 100, order: 1, availableAt: null },
      ],
    },
  ]

  for (const contest of demoContests) {
    const { id, startAt, endAt, ...rest } = contest
    const ref = doc(db, 'contests', id)
    const existing = await getDoc(ref)
    const payload = {
      ...rest,
      startAt: Timestamp.fromDate(startAt),
      endAt: Timestamp.fromDate(endAt),
      lifecycle: 'published' as const,
      visibility: 'public' as const,
      registrationDeadline: null,
      bannerUrl: null,
      accessCodeHash: null,
      passwordHash: null,
      scoring: {
        type: 'icpc' as const,
        penaltyPerWrongMinutes: 20,
        compileErrorCountsAsPenalty: false,
      },
      isDemo: true,
    }
    if (existing.exists()) {
      await updateDoc(ref, payload)
    } else {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
      })
    }
  }

  await setDoc(doc(db, 'meta', 'platform'), {
    seededAt: serverTimestamp(),
    demoData: true,
    note: 'Demo problems and contests loaded from Admin Dashboard.',
  })

  return {
    problemsCount: DEMO_PROBLEMS.length,
    contestsCount: demoContests.length,
  }
}
