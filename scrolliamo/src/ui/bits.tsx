import { AnimatePresence, motion, useDragControls } from 'motion/react'
import QRCode from 'qrcode'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { gradientOf } from '../lib/game'
import { t } from '../lib/i18n'
import { haptic } from '../lib/platform'
import type { Streak } from '../lib/util'

export const spring = { type: 'spring', stiffness: 420, damping: 30 } as const
export const bouncy = { type: 'spring', stiffness: 520, damping: 18 } as const

/** Logo, name and claim, always together. */
export function Brand({ size = 36 }: { size?: number }) {
  return (
    <div className="row brand" style={{ gap: 10 }}>
      <Logo size={size} />
      <div>
        <span className="wordmark">scrolliamo</span>
        <span className="claim">{t('app.tagline')}</span>
      </div>
    </div>
  )
}

export function Logo({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ff4d8d" />
          <stop offset="0.55" stopColor="#ff8a3d" />
          <stop offset="1" stopColor="#ffc93d" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="19" fill="url(#lg)" />
      <rect x="13" y="15" width="22" height="36" rx="6.5" fill="#fff" opacity="0.55" transform="rotate(-9 24 33)" />
      <rect x="29" y="13" width="22" height="36" rx="6.5" fill="#fff" transform="rotate(9 40 31)" />
      <path d="M36.2 27.5l4.3 4.3 4.3-4.3" fill="none" stroke="#ff5a7a" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" transform="rotate(9 40 31)" />
      <path d="M36.2 34.5l4.3 4.3 4.3-4.3" fill="none" stroke="#ff8a3d" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" transform="rotate(9 40 31)" />
    </svg>
  )
}

export function Avatar(p: {
  emoji?: string
  color?: number
  size?: number
  ring?: 'online' | 'waiting' | null
  dot?: boolean
  ghost?: boolean
}) {
  const size = p.size ?? 64
  if (p.ghost)
    return (
      <div className="avatar ghost" style={{ width: size, height: size, fontSize: size * 0.42 }}>
        <span>?</span>
      </div>
    )
  return (
    <div className="avatar" style={{ width: size, height: size, fontSize: size * 0.54, background: gradientOf(p.color ?? 0) }}>
      <span>{p.emoji}</span>
      {p.ring && <i className={'ring ' + p.ring} />}
      {p.dot && <i className="dot" />}
    </div>
  )
}

export function Btn(p: {
  kind?: 'primary' | 'soft' | 'ghost' | 'danger'
  block?: boolean
  small?: boolean
  disabled?: boolean
  onClick?: () => void
  children: ReactNode
  id?: string
}) {
  return (
    <motion.button
      id={p.id}
      whileTap={{ scale: 0.94 }}
      transition={bouncy}
      disabled={p.disabled}
      className={`btn ${p.kind ?? 'primary'}${p.block ? ' block' : ''}${p.small ? ' small' : ''}`}
      onClick={() => {
        void haptic('tap')
        p.onClick?.()
      }}
    >
      {p.children}
    </motion.button>
  )
}

export function IconBtn(p: { onClick?: () => void; children: ReactNode; on?: boolean; big?: boolean; label: string; id?: string }) {
  return (
    <motion.button
      id={p.id}
      aria-label={p.label}
      whileTap={{ scale: 0.86 }}
      transition={bouncy}
      className={`icon-btn${p.on ? ' on' : ''}${p.big ? ' big' : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        void haptic('tap')
        p.onClick?.()
      }}
    >
      {p.children}
    </motion.button>
  )
}

export function StreakChip({ streak, big }: { streak: Streak; big?: boolean }) {
  const cls = streak.count === 0 ? 'cold' : streak.doneToday ? '' : 'risk'
  return (
    <span className={`streak ${cls}`} style={big ? { fontSize: 22, padding: '10px 16px 10px 12px' } : undefined}>
      <span className="flame">{streak.count > 0 && !streak.doneToday ? '⏳' : '🔥'}</span>
      <span>{streak.count}</span>
    </span>
  )
}

export function Sheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const controls = useDragControls()
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            key="backdrop"
            className="backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
          />
          <motion.div
            key="sheet"
            className="sheet"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', damping: 34, stiffness: 360 }}
            drag="y"
            dragControls={controls}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 0.7 }}
            onDragEnd={(_, info) => {
              if (info.offset.y > 110 || info.velocity.y > 600) onClose()
            }}
          >
            <div
              style={{ padding: '6px 0 2px', touchAction: 'none', cursor: 'grab' }}
              onPointerDown={(e) => controls.start(e)}
            >
              <div className="grabber" />
            </div>
            <div className="body">{children}</div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}

// Some browsers (battery saver, data saver, in-app browsers) refuse to start a video until the
// person touches the page. The first touch anywhere starts whatever is waiting.
if (typeof document !== 'undefined') {
  const kick = () => document.querySelectorAll('video').forEach((v) => v.srcObject && v.paused && void v.play().catch(() => {}))
  document.addEventListener('pointerdown', kick, true)
  document.addEventListener('touchend', kick, true)
}

export function Stream(p: {
  stream: MediaStream | null
  className?: string
  mirror?: boolean
  /** Told when real frames are on screen, and when they are not (again). */
  onPicture?: (showing: boolean, video: HTMLVideoElement) => void
  id?: string
}) {
  const ref = useRef<HTMLVideoElement>(null)
  const onPicture = useRef(p.onPicture)
  onPicture.current = p.onPicture
  useEffect(() => {
    const v = ref.current
    if (!v) return
    if (v.srcObject !== p.stream) v.srcObject = p.stream
    if (p.stream) v.play().catch(() => {})
  }, [p.stream])
  const watched = !!p.onPicture
  useEffect(() => {
    const v = ref.current
    if (!v || !watched) return
    // "playing" alone is not proof: with no data coming in, Chrome plays a 2x2 black placeholder and calls that playing.
    let last: boolean | null = null
    const check = () => {
      const showing = Math.min(v.videoWidth, v.videoHeight) >= 16 && v.readyState >= 2 && !v.paused
      if (showing === last) return
      last = showing
      onPicture.current?.(showing, v)
    }
    const events = ['playing', 'loadeddata', 'resize', 'emptied', 'pause', 'waiting']
    events.forEach((e) => v.addEventListener(e, check))
    const timer = setInterval(check, 400)
    check()
    return () => {
      events.forEach((e) => v.removeEventListener(e, check))
      clearInterval(timer)
    }
  }, [watched])
  return <video id={p.id} ref={ref} className={`${p.className ?? ''}${p.mirror ? ' mirror' : ''}`} autoPlay playsInline muted />
}

/** Plays the other person's voice. Rendered only while their mic is on. */
export function Voice({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const a = ref.current
    if (!a) return
    a.srcObject = stream
    if (!stream) return
    // Browsers (iPhone above all) may refuse sound until the person touches the page: start on the next touch.
    const onTouch = () => void a.play().catch(() => {})
    a.play().catch(() => window.addEventListener('pointerdown', onTouch, { once: true }))
    return () => window.removeEventListener('pointerdown', onTouch)
  }, [stream])
  return <audio ref={ref} autoPlay style={{ display: 'none' }} />
}

export function QR({ text }: { text: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let alive = true
    QRCode.toDataURL(text, { margin: 0, scale: 6, errorCorrectionLevel: 'M', color: { dark: '#14091c', light: '#ffffff' } })
      .then((url) => alive && setSrc(url))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [text])
  return <div className="qr">{src ? <img src={src} alt="QR" /> : <div style={{ width: 148, height: 148 }} />}</div>
}

export function Seg<T extends string>(p: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; id?: string }) {
  return (
    <div className="seg" id={p.id}>
      {p.options.map((o) => (
        <button
          key={o.value}
          data-v={o.value}
          className={o.value === p.value ? 'sel' : ''}
          onClick={() => {
            void haptic('tap')
            p.onChange(o.value)
          }}
        >
          {o.value === p.value && <motion.span layoutId={`seg-${p.id ?? 'x'}`} className="thumb" transition={spring} />}
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function CountUp({ value }: { value: number }) {
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    const start = from.current
    const delta = value - start
    if (!delta) return
    const t0 = performance.now()
    let raf = 0
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 500)
      const v = Math.round(start + delta * (1 - Math.pow(1 - k, 3)))
      setShown(v)
      if (k < 1) raf = requestAnimationFrame(step)
      else from.current = value
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value])
  return <>{shown}</>
}
