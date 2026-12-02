/**
 * Asia/Dhaka time helpers.
 *
 * Contest times are displayed AND interpreted in Asia/Dhaka, regardless of
 * the browser's own timezone. A `datetime-local` input gives a wall-time
 * string with no timezone information, so `new Date(value)` would interpret
 * it in the browser's local timezone and silently shift the contest for
 * anyone not in Dhaka. These helpers convert explicitly.
 *
 * Asia/Dhaka is UTC+06:00 year-round (no daylight saving), but the offset
 * is still derived from Intl at runtime rather than hardcoded, so the code
 * stays correct if the zone definition ever changes.
 */

export const DHAKA_TIMEZONE = 'Asia/Dhaka'

const dhakaFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: DHAKA_TIMEZONE,
  hour12: false,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

function partValue(parts: Intl.DateTimeFormatPart[], type: string): number {
  return Number(parts.find((p) => p.type === type)?.value ?? 0)
}

/** Offset of Asia/Dhaka from UTC, in milliseconds, at a given UTC instant. */
export function dhakaOffsetMs(utcMs: number): number {
  const parts = dhakaFormatter.formatToParts(new Date(utcMs))
  // The wall time in Dhaka, read back as if it were UTC.
  const wallAsUtc = Date.UTC(
    partValue(parts, 'year'),
    partValue(parts, 'month') - 1,
    partValue(parts, 'day'),
    partValue(parts, 'hour') % 24,
    partValue(parts, 'minute'),
    partValue(parts, 'second'),
  )
  return wallAsUtc - utcMs
}

/**
 * Convert a `datetime-local` wall-time string ("YYYY-MM-DDTHH:mm") to a
 * Date, interpreting the wall time as Asia/Dhaka. Returns null for an
 * empty or malformed value.
 */
export function dhakaWallToDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.trim())
  if (!match) return null
  const [, year, month, day, hour, minute] = match.map(Number)
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute)
  // Two passes so the result is exact even around a (hypothetical) offset
  // transition: the first guess fixes the offset, the second confirms it.
  let utcMs = wallAsUtc - dhakaOffsetMs(wallAsUtc)
  utcMs = wallAsUtc - dhakaOffsetMs(utcMs)
  return new Date(utcMs)
}

/** A Firestore Timestamp (or Date) formatted in Asia/Dhaka, labelled. */
export function formatDhaka(
  value: { toDate: () => Date } | Date | null | undefined,
): string {
  if (!value) return 'Date to be announced'
  const date = value instanceof Date ? value : value.toDate()
  return (
    new Intl.DateTimeFormat('en-GB', {
      timeZone: DHAKA_TIMEZONE,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date) + ' (Asia/Dhaka)'
  )
}

/** A Firestore Timestamp (or Date) as a `datetime-local` value in
 *  Asia/Dhaka wall time — for pre-filling edit forms. */
export function toDatetimeLocalDhaka(
  value: { toDate: () => Date } | Date | null | undefined,
): string {
  if (!value) return ''
  const date = value instanceof Date ? value : value.toDate()
  const parts = dhakaFormatter.formatToParts(date)
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${partValue(parts, 'year')}-${pad(partValue(parts, 'month'))}-${pad(partValue(parts, 'day'))}` +
    `T${pad(partValue(parts, 'hour') % 24)}:${pad(partValue(parts, 'minute'))}`
  )
}

/** Human countdown to a target instant, e.g. "2d 3h 4m" or "5m 12s". */
export function formatCountdown(targetMs: number, nowMs: number): string {
  const totalSeconds = Math.max(0, Math.floor((targetMs - nowMs) / 1000))
  const days = Math.floor(totalSeconds / 86400)
  const hours = Math.floor((totalSeconds % 86400) / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (days > 0) return `${days}d ${hours}h ${minutes}m`
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  return `${minutes}m ${seconds}s`
}
