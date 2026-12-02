import type { Friend, FriendStats } from './store'
import { longestStreak } from './util'

export const REACTIONS = ['😂', '❤️', '🔥', '😮', '💀', '🥹'] as const

/** Both phones count the same events, so merging is "keep the larger / the union". */
export function mergeStats(a: FriendStats, b: Partial<FriendStats>): FriendStats {
  const reacts: Record<string, number> = { ...a.reacts }
  for (const [k, v] of Object.entries(b.reacts ?? {})) reacts[k] = Math.max(reacts[k] ?? 0, v)
  const ach: Record<string, number> = { ...a.ach }
  for (const [k, v] of Object.entries(b.ach ?? {})) ach[k] = Math.min(ach[k] ?? Infinity, v)
  return {
    days: Array.from(new Set([...a.days, ...(b.days ?? [])]))
      .sort()
      .slice(-400),
    secs: Math.max(a.secs, b.secs ?? 0),
    reels: Math.max(a.reels, b.reels ?? 0),
    sessions: Math.max(a.sessions, b.sessions ?? 0),
    reacts,
    syncs: Math.max(a.syncs, b.syncs ?? 0),
    swaps: Math.max(a.swaps, b.swaps ?? 0),
    far: Math.max(a.far, b.far ?? 0),
    longest: Math.max(a.longest, b.longest ?? 0),
    ach,
  }
}

export const statsOf = (f: Friend): FriendStats => ({
  days: f.days,
  secs: f.secs,
  reels: f.reels,
  sessions: f.sessions,
  reacts: f.reacts,
  syncs: f.syncs,
  swaps: f.swaps,
  far: f.far,
  longest: f.longest,
  ach: f.ach,
})

export const totalReacts = (f: FriendStats) => Object.values(f.reacts).reduce((a, b) => a + b, 0)
export const topReact = (f: FriendStats): string | null => {
  let best: string | null = null
  let n = 0
  for (const [k, v] of Object.entries(f.reacts)) if (v > n) [best, n] = [k, v]
  return best
}

export type Achievement = {
  id: string
  emoji: string
  /** Stat-based achievements unlock from numbers; event-based ones (test missing) are awarded in the moment. */
  test?: (f: FriendStats) => boolean
  /** 0..1 progress for the locked state. */
  progress?: (f: FriendStats) => number
}

const ratio = (v: number, goal: number) => Math.min(1, v / goal)
const byReels = (n: number): Pick<Achievement, 'test' | 'progress'> => ({
  test: (f) => f.reels >= n,
  progress: (f) => ratio(f.reels, n),
})
const byStreak = (n: number): Pick<Achievement, 'test' | 'progress'> => ({
  test: (f) => longestStreak(f.days) >= n,
  progress: (f) => ratio(longestStreak(f.days), n),
})

export const ACHIEVEMENTS: Achievement[] = [
  { id: 'first', emoji: '🎬', test: (f) => f.sessions >= 1 },
  { id: 'reels10', emoji: '🍿', ...byReels(10) },
  { id: 'reels100', emoji: '📼', ...byReels(100) },
  { id: 'reels500', emoji: '🌀', ...byReels(500) },
  { id: 'reels2000', emoji: '🧠', ...byReels(2000) },
  { id: 'streak3', emoji: '🔥', ...byStreak(3) },
  { id: 'streak7', emoji: '🌋', ...byStreak(7) },
  { id: 'streak30', emoji: '☄️', ...byStreak(30) },
  { id: 'streak100', emoji: '💎', ...byStreak(100) },
  { id: 'hour1', emoji: '⏰', test: (f) => f.secs >= 3600, progress: (f) => ratio(f.secs, 3600) },
  { id: 'hour10', emoji: '🛋️', test: (f) => f.secs >= 36000, progress: (f) => ratio(f.secs, 36000) },
  { id: 'marathon', emoji: '🏃', test: (f) => f.longest >= 45 * 60, progress: (f) => ratio(f.longest, 45 * 60) },
  { id: 'sync1', emoji: '⚡', test: (f) => f.syncs >= 1 },
  { id: 'sync25', emoji: '🧬', test: (f) => f.syncs >= 25, progress: (f) => ratio(f.syncs, 25) },
  { id: 'react100', emoji: '🎉', test: (f) => totalReacts(f) >= 100, progress: (f) => ratio(totalReacts(f), 100) },
  { id: 'swap5', emoji: '🤹', test: (f) => f.swaps >= 5, progress: (f) => ratio(f.swaps, 5) },
  { id: 'apart', emoji: '🌍', test: (f) => f.far >= 1 },
  { id: 'storm', emoji: '🌪️' },
  { id: 'owl', emoji: '🦉' },
]

export function newlyUnlocked(f: FriendStats): string[] {
  return ACHIEVEMENTS.filter((a) => a.test && !f.ach[a.id] && a.test(f)).map((a) => a.id)
}

export const AVATARS = ['🐼', '🦊', '🐱', '🐨', '🐧', '🦦', '🦥', '🐸', '🐙', '🦄', '🐝', '🐰', '🍓', '🍑', '🌶️', '👽', '🤖', '👻', '🌈', '⭐']
export const COLORS: [string, string][] = [
  ['#ff4d8d', '#ff8a3d'],
  ['#8b5cf6', '#ec4899'],
  ['#22d3ee', '#6366f1'],
  ['#34d399', '#06b6d4'],
  ['#fbbf24', '#f97316'],
  ['#f472b6', '#a78bfa'],
  ['#a3e635', '#22c55e'],
  ['#fb7185', '#e11d48'],
]
export const gradientOf = (color: number) => {
  const [a, b] = COLORS[((color % COLORS.length) + COLORS.length) % COLORS.length]
  return `linear-gradient(135deg, ${a}, ${b})`
}
