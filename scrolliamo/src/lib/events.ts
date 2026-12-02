export type Events = {
  reaction: { emoji: string; mine: boolean; x?: number; y?: number }
  sync: { emoji: string }
  achievement: { id: string; friendId: string }
  toast: { text: string; emoji?: string }
}

type Fn<K extends keyof Events> = (e: Events[K]) => void
const map = new Map<keyof Events, Set<Fn<never>>>()

export function on<K extends keyof Events>(type: K, fn: Fn<K>): () => void {
  let set = map.get(type)
  if (!set) map.set(type, (set = new Set()))
  set.add(fn as Fn<never>)
  return () => set.delete(fn as Fn<never>)
}

export function emit<K extends keyof Events>(type: K, e: Events[K]) {
  map.get(type)?.forEach((fn) => (fn as Fn<K>)(e))
}
