/**
 * CodePath contest management verification (Prompt 4).
 *
 * LOCAL only — `npm run verify-contests`
 *   Runs scripts/verify-contests-local.ts: offline tests of the pure
 *   contest logic (Asia/Dhaka time conversion, problem letters/order/
 *   points, leaderboard computation + tie-break, participant CSV,
 *   SHA-256 access-code/password hashing, display status / visibility).
 *   Makes NO Google calls: no tokeninfo, no Identity Toolkit sign-in,
 *   no Firestore access, no network at all. This is the mode that runs
 *   in this environment.
 *
 * What this does NOT test (needs production): the Firestore rules
 * (draft/private visibility, participant create validation), the live
 * wizard / manage / join flows in a browser, and the onSnapshot live
 * updates. See VERIFICATION.md for the browser checklist — run it from
 * a production context (or after deploy, by the parent agent) instead.
 */
const { spawn } = await import('node:child_process')
const child = spawn('npx', ['tsx', 'scripts/verify-contests-local.ts'], {
  cwd: new URL('..', import.meta.url).pathname,
  stdio: 'inherit',
})
const code = await new Promise((resolve) => child.on('exit', resolve))
process.exit(typeof code === 'number' ? code : 1)
