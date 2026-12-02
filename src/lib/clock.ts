/**
 * Server clock — contest countdowns must not trust the participant's
 * local computer clock alone.
 *
 * The contest start/end timestamps are server-authored (Firestore
 * Timestamps), but `Date.now()` in the browser is whatever the local
 * machine says — a clock that is minutes off would show a wrong
 * countdown and, worse, let a participant submit after the contest
 * really ended (or lock them out early). So the countdown uses
 * server-adjusted time: once per page load, a HEAD request to the same
 * origin reads the `Date` response header (the web server's clock) and
 * the difference to the local clock is kept as the offset. The
 * authoritative enforcement still lives server-side — the judge function
 * and the Firestore rules both compare against server time — so a wrong
 * local clock can never actually extend a contest.
 *
 * If the offset fetch fails (offline, header missing), the offset stays
 * 0 and the countdown falls back to the local clock; the hook reports
 * `clockSynced: false` so the UI can say so.
 */
import { useEffect, useRef, useState } from 'react'

/** Pure offset computation, unit-tested offline. */
export function serverClockOffsetMs(serverDateMs: number, clientNowMs: number): number {
  if (!Number.isFinite(serverDateMs) || !Number.isFinite(clientNowMs)) return 0
  return serverDateMs - clientNowMs
}

let lastOffsetMs = 0
let offsetPromise: Promise<number> | null = null

/**
 * Fetch the server clock offset once (cached for the page lifetime).
 * Resolves to 0 when the server time cannot be read.
 */
export function fetchServerClockOffsetMs(): Promise<number> {
  if (!offsetPromise) {
    offsetPromise = (async () => {
      try {
        const before = Date.now()
        const response = await fetch('/', { method: 'HEAD', cache: 'no-store' })
        const dateHeader = response.headers.get('date')
        if (!dateHeader) return 0
        const serverMs = Date.parse(dateHeader)
        if (!Number.isFinite(serverMs)) return 0
        // The header was generated somewhere between the request and the
        // response: split the round-trip so the offset is centred.
        const after = Date.now()
        const offset = serverClockOffsetMs(serverMs, (before + after) / 2)
        // A wildly implausible offset (over a day) means the header or the
        // local clock is broken — fall back to local time rather than
        // showing a nonsense countdown.
        if (Math.abs(offset) > 24 * 60 * 60_000) return 0
        lastOffsetMs = offset
        return offset
      } catch {
        return 0
      }
    })()
  }
  return offsetPromise
}

/** Current time adjusted by the last known server offset (0 until the
 *  first fetch resolves). */
export function serverNowMs(): number {
  return Date.now() + lastOffsetMs
}

/**
 * Ticking server-adjusted clock for countdowns. Returns the current
 * server-adjusted time and whether the offset has been measured yet.
 */
export function useServerNow(tickMs = 1000): { nowMs: number; clockSynced: boolean } {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [clockSynced, setClockSynced] = useState(false)
  const offsetRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    void fetchServerClockOffsetMs().then((offset) => {
      if (cancelled) return
      offsetRef.current = offset
      setClockSynced(true)
      setNowMs(Date.now() + offset)
    })
    const timer = window.setInterval(() => {
      setNowMs(Date.now() + offsetRef.current)
    }, tickMs)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [tickMs])

  return { nowMs, clockSynced }
}
