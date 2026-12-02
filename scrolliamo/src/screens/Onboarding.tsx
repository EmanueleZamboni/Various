import { motion } from 'motion/react'
import { useState } from 'react'
import { AVATARS, COLORS, gradientOf } from '../lib/game'
import { randomIdentity, t } from '../lib/i18n'
import { haptic } from '../lib/platform'
import { useStore } from '../lib/store'
import { uid } from '../lib/util'
import { Avatar, bouncy, Btn, Logo } from '../ui/bits'

export function ProfileEditor(p: { name: string; emoji: string; color: number; onChange: (v: { name?: string; emoji?: string; color?: number }) => void }) {
  return (
    <div className="col" style={{ gap: 16 }}>
      <input
        id="name"
        className="field"
        value={p.name}
        maxLength={18}
        placeholder={t('ob.name')}
        onChange={(e) => p.onChange({ name: e.target.value })}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        enterKeyHint="done"
        autoComplete="off"
        style={{ textAlign: 'center' }}
      />
      <div className="swatches">
        {COLORS.map((_, i) => (
          <button
            key={i}
            className={i === p.color ? 'sel' : ''}
            style={{ background: gradientOf(i) }}
            onClick={() => {
              void haptic('tap')
              p.onChange({ color: i })
            }}
          />
        ))}
      </div>
      <div className="grid-pick">
        {AVATARS.map((e) => (
          <motion.button
            key={e}
            whileTap={{ scale: 0.8 }}
            transition={bouncy}
            className={e === p.emoji ? 'sel' : ''}
            onClick={() => {
              void haptic('tap')
              p.onChange({ emoji: e })
            }}
          >
            {e}
          </motion.button>
        ))}
      </div>
    </div>
  )
}

export function Onboarding({ joining }: { joining: boolean }) {
  const [seed] = useState(randomIdentity)
  const [v, setV] = useState({ name: seed.name, emoji: seed.emoji, color: Math.floor(Math.random() * COLORS.length) })
  const done = () => useStore.getState().setMe({ id: uid(12), name: v.name.trim() || seed.name, emoji: v.emoji, color: v.color })
  return (
    <motion.div className="screen" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, scale: 0.96 }}>
      <div className="row" style={{ justifyContent: 'center', gap: 10 }}>
        <Logo size={34} />
        <span className="wordmark">scrolliamo</span>
      </div>
      <div className="scroll">
        <div className="center" style={{ padding: '22px 0 20px', gap: 14 }}>
          <motion.div key={v.emoji + v.color} initial={{ scale: 0.6, rotate: -18 }} animate={{ scale: 1, rotate: 0 }} transition={bouncy}>
            <Avatar emoji={v.emoji} color={v.color} size={116} />
          </motion.div>
          <h1 className="h1">{t('ob.title')}</h1>
          <p className="muted" style={{ maxWidth: 300 }}>
            {t('ob.sub')}
          </p>
        </div>
        <ProfileEditor {...v} onChange={(patch) => setV((cur) => ({ ...cur, ...patch }))} />
      </div>
      <div className="dock">
        <Btn id="ob-go" block onClick={done}>
          {joining ? t('ob.join') : t('ob.go')} <span>→</span>
        </Btn>
      </div>
    </motion.div>
  )
}
