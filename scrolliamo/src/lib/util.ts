export const uid = (bytes = 16) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('')

// No look-alike characters (0/O, 1/I/L) so a code can be read out loud or typed quickly.
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const CODE_LEN = 6
export const makeCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(CODE_LEN)), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
export const normCode = (s: string) =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, CODE_LEN)

const pad = (n: number) => String(n).padStart(2, '0')
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const addDays = (key: string, n: number) => {
  const [y, m, d] = key.split('-').map(Number)
  return dayKey(new Date(y, m - 1, d + n))
}

export type Streak = { count: number; doneToday: boolean }
/** Current streak: consecutive days ending today, or ending yesterday (still alive, not yet done today). */
export function streakOf(days: string[], today = dayKey()): Streak {
  const set = new Set(days)
  let cur = set.has(today) ? today : addDays(today, -1)
  let count = 0
  while (set.has(cur)) {
    count++
    cur = addDays(cur, -1)
  }
  return { count, doneToday: set.has(today) }
}

export function longestStreak(days: string[]): number {
  const set = new Set(days)
  let best = 0
  for (const d of set) {
    if (set.has(addDays(d, -1))) continue
    let n = 0
    let cur = d
    while (set.has(cur)) {
      n++
      cur = addDays(cur, 1)
    }
    best = Math.max(best, n)
  }
  return best
}

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
export const pick = <T,>(arr: readonly T[]) => arr[Math.floor(Math.random() * arr.length)]
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export function fmtDuration(secs: number): string {
  const s = Math.floor(secs)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h > 0) return `${h}h ${pad(m)}m`
  if (m > 0) return `${m}m`
  return `${s}s`
}
export function fmtClock(secs: number): string {
  const s = Math.floor(secs)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`
}
