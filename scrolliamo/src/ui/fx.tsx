import confetti from 'canvas-confetti'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { on, type Events } from '../lib/events'
import { ACHIEVEMENTS, REACTIONS } from '../lib/game'
import { t } from '../lib/i18n'
import { haptic, inForeground, onForeground } from '../lib/platform'
import { bouncy } from './bits'

function spawn(host: HTMLElement, r: Events['reaction']) {
  if (host.childElementCount > 60) return
  const el = document.createElement('div')
  el.className = 'p'
  el.textContent = r.emoji
  const W = host.clientWidth
  const H = host.clientHeight
  const placed = r.x != null && r.y != null
  // Mine rise on the right, theirs on the left, so you can tell who is laughing.
  const x = placed ? r.x! * W : W * ((r.mine ? 0.6 : 0.1) + Math.random() * 0.3)
  const y = placed ? r.y! * H : H - 130
  const dx = (Math.random() - 0.5) * 140
  const rise = placed ? 150 + Math.random() * 60 : H * (0.4 + Math.random() * 0.28)
  const rot = (Math.random() - 0.5) * 56
  const scale = placed ? 1.7 : 0.9 + Math.random() * 0.8
  const at = (px: number, py: number, s: number, deg: number) => `translate(${px - 22}px, ${py - 22}px) scale(${s}) rotate(${deg}deg)`
  host.appendChild(el)
  const anim = el.animate(
    [
      { transform: at(x, y, 0.2, 0), opacity: 0 },
      { transform: at(x + dx * 0.2, y - rise * 0.18, scale * 1.3, rot * 0.3), opacity: 1, offset: 0.14 },
      { transform: at(x + dx * 0.6, y - rise * 0.7, scale, rot * 0.8), opacity: 1, offset: 0.7 },
      { transform: at(x + dx, y - rise, scale * 0.8, rot), opacity: 0 },
    ],
    { duration: 1800 + Math.random() * 800, easing: 'cubic-bezier(.2,.75,.3,1)' },
  )
  anim.onfinish = () => el.remove()
}

/** Emoji that fly over the screen, plus the "in sync" flash. */
export function ReactionLayer() {
  const ref = useRef<HTMLDivElement>(null)
  const [sync, setSync] = useState<{ id: number; emoji: string } | null>(null)
  useEffect(() => on('reaction', (r) => ref.current && spawn(ref.current, r)), [])
  useEffect(
    () =>
      on('sync', (s) => {
        const id = Date.now()
        setSync({ id, emoji: s.emoji })
        const host = ref.current
        if (host) for (let i = 0; i < 14; i++) setTimeout(() => spawn(host, { emoji: s.emoji, mine: i % 2 === 0 }), i * 45)
        setTimeout(() => setSync((cur) => (cur?.id === id ? null : cur)), 1500)
      }),
    [],
  )
  return (
    <div className="fx" ref={ref}>
      <AnimatePresence>
        {sync && (
          <motion.div key={sync.id} className="sync" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <motion.div
              className="badge"
              initial={{ scale: 0.3, rotate: -14 }}
              animate={{ scale: [0.3, 1.18, 1], rotate: [-14, 5, -2] }}
              exit={{ scale: 0.6, y: -40 }}
              transition={{ duration: 0.5 }}
            >
              <span>{sync.emoji}</span>
              {t('ses.sync')}
              <span>⚡</span>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export function ReactionBar({ onReact }: { onReact: (emoji: string) => void }) {
  return (
    <div className="rbar" id="rbar">
      {REACTIONS.map((e) => (
        <motion.button key={e} data-emoji={e} whileTap={{ scale: 1.5, y: -14 }} transition={bouncy} onClick={() => onReact(e)}>
          {e}
        </motion.button>
      ))}
    </div>
  )
}

// Confetti is drawn by a background worker on its own layer, so it can never make the app (or the
// video being sent) stutter, even on a slow phone.
let fire: confetti.CreateTypes | null = null
function boom() {
  try {
    if (!fire) {
      const canvas = document.createElement('canvas')
      canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:100'
      document.body.appendChild(canvas)
      fire = confetti.create(canvas, { resize: true, useWorker: true })
    }
    void fire({ particleCount: 90, spread: 85, startVelocity: 42, ticks: 160, origin: { y: 0.22 }, colors: ['#ff4d8d', '#ff8a3d', '#ffc93d', '#8b5cf6', '#ffffff'], disableForReducedMotion: true })
  } catch {
    /* decoration only */
  }
}

type Item = { id: number; kind: 'toast'; emoji?: string; text: string } | { id: number; kind: 'trophy'; ach: string }

export function Toasts() {
  const [items, setItems] = useState<Item[]>([])
  useEffect(() => {
    let n = 0
    const push = (item: Item, ms: number) => {
      setItems((list) => [...list.slice(-2), item])
      setTimeout(() => setItems((list) => list.filter((i) => i.id !== item.id)), ms)
    }
    const offA = on('toast', (e) => push({ id: ++n, kind: 'toast', ...e }, 2800))
    const celebrate = (ach: string) => {
      push({ id: ++n, kind: 'trophy', ach }, 4200)
      void haptic('win')
      boom()
    }
    // The one who shares is usually inside another app when a trophy lands: keep it for their return.
    const waiting: string[] = []
    const offB = on('achievement', (e) => (inForeground() ? celebrate(e.id) : void waiting.push(e.id)))
    const offC = onForeground(() => waiting.splice(0).forEach((ach, i) => setTimeout(() => celebrate(ach), 600 + i * 1600)))
    return () => {
      offA()
      offB()
      offC()
    }
  }, [])
  return (
    <div className="toasts">
      <AnimatePresence>
        {items.map((i) =>
          i.kind === 'toast' ? (
            <motion.div key={i.id} layout className="toast" initial={{ y: -40, opacity: 0, scale: 0.9 }} animate={{ y: 0, opacity: 1, scale: 1 }} exit={{ y: -30, opacity: 0 }} transition={bouncy}>
              {i.emoji && <span style={{ fontSize: 20 }}>{i.emoji}</span>}
              <span>{i.text}</span>
            </motion.div>
          ) : (
            <motion.div key={i.id} layout className="trophy" data-ach={i.ach} initial={{ y: -80, opacity: 0, scale: 0.7, rotate: -4 }} animate={{ y: 0, opacity: 1, scale: 1, rotate: 0 }} exit={{ y: -60, opacity: 0, scale: 0.9 }} transition={bouncy}>
              <motion.div className="medal" animate={{ rotate: [0, -12, 12, -6, 0], scale: [1, 1.15, 1] }} transition={{ duration: 0.9, delay: 0.15 }}>
                {ACHIEVEMENTS.find((a) => a.id === i.ach)?.emoji}
              </motion.div>
              <div>
                <small>{t('ach.unlocked')}</small>
                <b>{t('ach.' + i.ach)}</b>
                <span className="muted" style={{ fontSize: 14 }}>
                  {t(`ach.${i.ach}.d`)}
                </span>
              </div>
            </motion.div>
          ),
        )}
      </AnimatePresence>
    </div>
  )
}
