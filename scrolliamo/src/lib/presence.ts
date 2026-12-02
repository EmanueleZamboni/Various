// Home-screen presence: who has the app open right now, and who is already sitting in our
// private room waiting. It rides on the same encrypted relays as everything else.
import { create } from 'zustand'
import * as bus from './bus'
import { inForeground } from './platform'
import { useStore } from './store'

type P = { online: Record<string, number>; waiting: Record<string, number> }
export const usePresence = create<P>(() => ({ online: {}, waiting: {} }))

const subs = new Map<string, { pair: string; off: Promise<() => void> }>()
let timer: ReturnType<typeof setInterval> | null = null
let announcing = false

function sync() {
  const { friends, me } = useStore.getState()
  if (!me) return
  for (const [id, sub] of subs) {
    if (friends[id]?.pair !== sub.pair) {
      void sub.off.then((off) => off())
      subs.delete(id)
    }
  }
  for (const f of Object.values(friends)) {
    if (subs.has(f.id)) continue
    const off = bus.subscribe('pair:' + f.pair, (m) => {
      const now = Date.now()
      if (m.t === 'here' && m.uid === f.id) usePresence.setState((s) => ({ online: { ...s.online, [f.id]: now } }))
      else if (m.t === 'hello' && (m.u as { id?: string })?.id === f.id)
        usePresence.setState((s) => ({ waiting: { ...s.waiting, [f.id]: now }, online: { ...s.online, [f.id]: now } }))
      else if (m.t === 'bye') usePresence.setState((s) => ({ waiting: { ...s.waiting, [f.id]: 0 } }))
    })
    subs.set(f.id, { pair: f.pair, off })
  }
}

function beat() {
  const { friends, me } = useStore.getState()
  if (me && announcing && inForeground()) {
    for (const f of Object.values(friends)) void bus.publish('pair:' + f.pair, { t: 'here', uid: me.id })
  }
  // Drop stale entries so the dots go grey a few seconds after someone leaves.
  const now = Date.now()
  usePresence.setState((s) => ({
    online: Object.fromEntries(Object.entries(s.online).filter(([, ts]) => now - ts < 15000)),
    waiting: Object.fromEntries(Object.entries(s.waiting).filter(([, ts]) => now - ts < 7000)),
  }))
}

export function startPresence() {
  if (timer) return
  sync()
  useStore.subscribe(sync)
  bus.useBus.subscribe((s, prev) => s.relays > prev.relays && beat())
  timer = setInterval(beat, 5000)
  beat()
}

/** Only announce "I'm here" while the home screen is showing. */
export function setAnnouncing(on: boolean) {
  announcing = on
  if (on) beat()
}
