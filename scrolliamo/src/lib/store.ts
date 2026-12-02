import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type Me = { id: string; name: string; emoji: string; color: number }

export type FriendStats = {
  /** Local calendar days (YYYY-MM-DD) on which we scrolled together. Drives the streak. */
  days: string[]
  secs: number
  reels: number
  sessions: number
  reacts: Record<string, number>
  syncs: number
  swaps: number
  far: number
  longest: number
  /** Unlocked achievements: id -> timestamp. */
  ach: Record<string, number>
}

export type Friend = {
  id: string
  name: string
  emoji: string
  color: number
  /** Secret shared only by the two of us; it is the key to our private room. */
  pair: string
  addedAt: number
  lastAt: number
} & FriendStats

export const emptyStats = (): FriendStats => ({
  days: [],
  secs: 0,
  reels: 0,
  sessions: 0,
  reacts: {},
  syncs: 0,
  swaps: 0,
  far: 0,
  longest: 0,
  ach: {},
})

type Store = {
  me: Me | null
  friends: Record<string, Friend>
  lang: 'it' | 'en' | null
  setMe: (me: Me) => void
  setLang: (lang: 'it' | 'en') => void
  upsertFriend: (f: Friend) => void
  patchFriend: (id: string, fn: (f: Friend) => Partial<Friend>) => void
  removeFriend: (id: string) => void
}

export const useStore = create<Store>()(
  persist(
    (set) => ({
      me: null,
      friends: {},
      lang: null,
      setMe: (me) => set({ me }),
      setLang: (lang) => set({ lang }),
      upsertFriend: (f) => set((s) => ({ friends: { ...s.friends, [f.id]: f } })),
      patchFriend: (id, fn) =>
        set((s) => {
          const f = s.friends[id]
          return f ? { friends: { ...s.friends, [id]: { ...f, ...fn(f) } } } : s
        }),
      removeFriend: (id) =>
        set((s) => {
          const friends = { ...s.friends }
          delete friends[id]
          return { friends }
        }),
    }),
    { name: 'scrolliamo.v1', version: 1 },
  ),
)
