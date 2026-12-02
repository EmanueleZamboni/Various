import { BarChart3, Download, Keyboard, Plus } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect } from 'react'
import { gradientOf } from '../lib/game'
import { t } from '../lib/i18n'
import { setAnnouncing, usePresence } from '../lib/presence'
import { useStore, type Friend } from '../lib/store'
import { inviteNew, openRoom, openSheet } from '../lib/ui'
import { installUpdate, useUpdate } from '../lib/update'
import { addDays, dayKey, streakOf } from '../lib/util'
import { Avatar, bouncy, Btn, IconBtn, Logo, StreakChip } from '../ui/bits'

function lastLine(f: Friend): string {
  if (!f.days.length) return t('home.never')
  const last = f.days[f.days.length - 1]
  const today = dayKey()
  if (last === today) return t('home.today')
  if (last === addDays(today, -1)) return t('home.keep')
  const n = Math.round((new Date(today).getTime() - new Date(last).getTime()) / 86400000)
  return t('home.daysAgo', { n })
}

function FriendCard({ f, index }: { f: Friend; index: number }) {
  const waiting = usePresence((s) => !!s.waiting[f.id])
  const online = usePresence((s) => !!s.online[f.id])
  const streak = streakOf(f.days)
  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 26, scale: 0.96 }}
      animate={waiting ? { opacity: 1, y: 0, scale: [1, 1.025, 1] } : { opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={waiting ? { scale: { repeat: Infinity, duration: 1.2 }, default: bouncy } : { ...bouncy, delay: index * 0.05 }}
    >
      <motion.div
        role="button"
        data-friend={f.id}
        whileTap={{ scale: 0.97 }}
        className={`card friend${waiting ? ' waiting' : ''}`}
        onClick={() => openRoom({ kind: 'friend', friendId: f.id })}
      >
        <div className="glow" style={{ background: gradientOf(f.color) }} />
        <Avatar emoji={f.emoji} color={f.color} size={62} ring={waiting ? 'waiting' : null} dot={online && !waiting} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="name">{f.name}</div>
          <div className="sub">{waiting ? t('home.waiting') : online ? t('home.online') : lastLine(f)}</div>
        </div>
        {waiting ? (
          <span className="btn primary small" style={{ minHeight: 40 }}>
            {t('home.join')}
          </span>
        ) : (
          <StreakChip streak={streak} />
        )}
        {!waiting && (
          <IconBtn label="stats" onClick={() => openSheet({ kind: 'friend', id: f.id })}>
            <BarChart3 size={20} />
          </IconBtn>
        )}
      </motion.div>
    </motion.div>
  )
}

export function Home() {
  const me = useStore((s) => s.me)!
  const friends = useStore((s) => s.friends)
  const waiting = usePresence((s) => s.waiting)
  const update = useUpdate((s) => s.latest)
  const list = Object.values(friends).sort(
    (a, b) => Number(!!waiting[b.id]) - Number(!!waiting[a.id]) || b.lastAt - a.lastAt || b.addedAt - a.addedAt,
  )
  useEffect(() => {
    setAnnouncing(true)
    return () => setAnnouncing(false)
  }, [])
  return (
    <motion.div className="screen" id="home" initial={{ opacity: 0, x: -24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }} transition={{ duration: 0.22 }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 20 }}>
        <div className="row" style={{ gap: 10 }}>
          <Logo size={36} />
          <span className="wordmark">scrolliamo</span>
        </div>
        <motion.button id="me" whileTap={{ scale: 0.88 }} transition={bouncy} onClick={() => openSheet({ kind: 'me' })}>
          <Avatar emoji={me.emoji} color={me.color} size={46} />
        </motion.button>
      </div>
      {list.length > 0 && (
        <h1 className="h1" style={{ marginBottom: 16 }}>
          {t('home.title')}
        </h1>
      )}
      <div className="scroll">
        {list.length === 0 ? (
          <div className="center" style={{ height: '100%', gap: 14, paddingBottom: 30 }}>
            <div style={{ position: 'relative', height: 130, width: 190 }}>
              <motion.div style={{ position: 'absolute', left: 10, top: 16 }} animate={{ y: [0, -9, 0], rotate: [-8, -4, -8] }} transition={{ repeat: Infinity, duration: 3.2, ease: 'easeInOut' }}>
                <Avatar emoji={me.emoji} color={me.color} size={92} />
              </motion.div>
              <motion.div style={{ position: 'absolute', right: 10, top: 28 }} animate={{ y: [0, 8, 0] }} transition={{ repeat: Infinity, duration: 3.6, ease: 'easeInOut' }}>
                <Avatar ghost size={84} />
              </motion.div>
            </div>
            <h1 className="h1">{t('home.empty.title')}</h1>
            <p className="muted" style={{ maxWidth: 280 }}>
              {t('home.empty.sub')}
            </p>
          </div>
        ) : (
          <div className="col">
            <AnimatePresence initial>
              {list.map((f, i) => (
                <FriendCard key={f.id} f={f} index={i} />
              ))}
            </AnimatePresence>
          </div>
        )}
      </div>
      <div className="dock">
        {update && (
          <motion.button id="update" className="banner" style={{ width: '100%' }} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} whileTap={{ scale: 0.97 }} onClick={installUpdate}>
            <span style={{ fontSize: 22 }}>✨</span>
            <span style={{ flex: 1, textAlign: 'left' }}>{t('home.update')}</span>
            <span className="btn primary small" style={{ minHeight: 40 }}>
              <Download size={16} /> {t('home.updateGo')}
            </span>
          </motion.button>
        )}
        <Btn id="invite" block onClick={inviteNew}>
          <Plus size={22} strokeWidth={3} /> {t('home.invite')}
        </Btn>
        <Btn id="have-code" kind="ghost" block onClick={() => openSheet({ kind: 'code' })}>
          <Keyboard size={18} /> {t('home.haveCode')}
        </Btn>
      </div>
    </motion.div>
  )
}
