import { useEffect, useRef, useState } from 'react'
import { APK_URL, VERSION } from '../lib/config'
import { ACHIEVEMENTS, topReact, totalReacts } from '../lib/game'
import { currentLang, t } from '../lib/i18n'
import { isNative } from '../lib/platform'
import { useStore } from '../lib/store'
import { closeSheet, openRoom, useUi } from '../lib/ui'
import { addDays, CODE_LEN, dayKey, fmtDuration, longestStreak, normCode, streakOf } from '../lib/util'
import { Avatar, Btn, CountUp, Seg, Sheet } from '../ui/bits'
import { ProfileEditor } from './Onboarding'

function CodeSheet() {
  const [code, setCode] = useState('')
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const id = setTimeout(() => ref.current?.focus(), 250)
    return () => clearTimeout(id)
  }, [])
  const go = (c: string) => c.length === CODE_LEN && openRoom({ kind: 'code', code: c })
  return (
    <div className="col center" style={{ gap: 18, paddingBottom: 6 }}>
      <h2 className="h2">{t('code.title')}</h2>
      <p className="muted">{t('code.sub')}</p>
      <div className="code-boxes" onClick={() => ref.current?.focus()}>
        {Array.from({ length: CODE_LEN }, (_, i) => (
          <div key={i} className={`box${i === code.length ? ' cur' : ''}`}>
            {code[i] ?? ''}
          </div>
        ))}
        <input
          id="code-input"
          ref={ref}
          value={code}
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => {
            const c = normCode(e.target.value)
            setCode(c)
            go(c)
          }}
        />
      </div>
      <Btn block disabled={code.length !== CODE_LEN} onClick={() => go(code)}>
        {t('code.join')}
      </Btn>
    </div>
  )
}

function MeSheet() {
  const me = useStore((s) => s.me)!
  const [v, setV] = useState({ name: me.name, emoji: me.emoji, color: me.color })
  const lang = currentLang()
  return (
    <div className="col" style={{ gap: 18 }}>
      <div className="center" style={{ gap: 8 }}>
        <Avatar emoji={v.emoji} color={v.color} size={92} />
      </div>
      <ProfileEditor {...v} onChange={(patch) => setV((cur) => ({ ...cur, ...patch }))} />
      <Seg
        id="lang"
        value={lang}
        options={[
          { value: 'it', label: '🇮🇹 Italiano' },
          { value: 'en', label: '🇬🇧 English' },
        ]}
        onChange={(l) => useStore.getState().setLang(l)}
      />
      <Btn
        id="me-save"
        block
        onClick={() => {
          useStore.getState().setMe({ ...me, ...v, name: v.name.trim() || me.name })
          closeSheet()
        }}
      >
        {t('me.save')}
      </Btn>
      {!isNative && (
        <a href={APK_URL} className="btn soft block" style={{ textDecoration: 'none', color: 'inherit' }}>
          {t('me.getApp')}
        </a>
      )}
      <p className="muted" style={{ fontSize: 13, textAlign: 'center' }}>
        {t('me.about')}
        <br />
        Scrolliamo {VERSION}
      </p>
    </div>
  )
}

function FriendSheet({ id }: { id: string }) {
  const f = useStore((s) => s.friends[id])
  const [sel, setSel] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  if (!f) return null
  const streak = streakOf(f.days)
  const today = dayKey()
  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6))
  const dayName = (key: string) => new Date(key + 'T12:00:00').toLocaleDateString(currentLang(), { weekday: 'narrow' })
  const top = topReact(f)
  const selected = ACHIEVEMENTS.find((a) => a.id === sel)
  const got = ACHIEVEMENTS.filter((a) => f.ach[a.id]).length
  return (
    <div>
      <div className="row" style={{ marginBottom: 16 }}>
        <Avatar emoji={f.emoji} color={f.color} size={64} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 className="h2" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {f.name}
          </h2>
          <span className="muted" style={{ fontSize: 14 }}>
            {f.sessions} {t(f.sessions === 1 ? 'fr.session1' : 'fr.sessions')}
          </span>
        </div>
      </div>
      <div className="stats">
        <div className="stat hero">
          <span style={{ fontSize: 48, lineHeight: 1 }}>{streak.count > 0 && !streak.doneToday ? '⏳' : '🔥'}</span>
          <div style={{ flex: 1 }}>
            <b>
              <CountUp value={streak.count} />
            </b>
            <span>{t('fr.streak')}</span>
          </div>
          <div style={{ textAlign: 'right' }}>
            <b style={{ fontSize: 24 }}>{longestStreak(f.days)}</b>
            <span>{t('fr.best')}</span>
          </div>
        </div>
        <div className="stat">
          <b>
            <CountUp value={f.reels} />
          </b>
          <span>🎞️ {t('fr.reels')}</span>
        </div>
        <div className="stat">
          <b>{fmtDuration(f.secs)}</b>
          <span>⏱️ {t('fr.time')}</span>
        </div>
        <div className="stat">
          <b>
            <CountUp value={totalReacts(f)} /> {top && <span style={{ fontSize: 22, color: '#fff' }}>{top}</span>}
          </b>
          <span>{t('fr.reacts')}</span>
        </div>
        <div className="stat">
          <b>
            <CountUp value={f.syncs} />
          </b>
          <span>⚡ {t('fr.syncs')}</span>
        </div>
      </div>
      <div className="section-title">{t('fr.week')}</div>
      <div className="week">
        {week.map((d) => (
          <div key={d}>
            <i className={`${f.days.includes(d) ? 'hit' : ''}${d === today ? ' today' : ''}`}>{f.days.includes(d) ? '🔥' : ''}</i>
            {dayName(d)}
          </div>
        ))}
      </div>
      <div className="section-title">
        {t('fr.trophies')} · {got}/{ACHIEVEMENTS.length}
      </div>
      <div className="trophies">
        {ACHIEVEMENTS.map((a) => {
          const unlocked = !!f.ach[a.id]
          const prog = !unlocked && a.progress ? a.progress(f) : 0
          return (
            <button key={a.id} className={`tro ${unlocked ? 'got' : 'locked'}`} onClick={() => setSel(a.id === sel ? null : a.id)}>
              <span>{a.emoji}</span>
              {!unlocked && a.progress && (
                <div className="bar">
                  <i style={{ width: `${Math.round(prog * 100)}%` }} />
                </div>
              )}
            </button>
          )
        })}
      </div>
      <div className="tro-detail" style={{ marginTop: 12 }}>
        {selected && (
          <>
            <b>
              {selected.emoji} {t('ach.' + selected.id)}
            </b>
            {t(`ach.${selected.id}.d`)}
          </>
        )}
      </div>
      <div className="col" style={{ marginTop: 10 }}>
        <Btn block onClick={() => openRoom({ kind: 'friend', friendId: f.id })}>
          {t('fr.scroll')} <span>→</span>
        </Btn>
        {confirm ? (
          <div className="col center" style={{ gap: 8 }}>
            <span className="muted" style={{ fontSize: 14 }}>
              {t('fr.removeConfirm', { name: f.name })}
            </span>
            <Btn
              kind="danger"
              small
              onClick={() => {
                closeSheet()
                useStore.getState().removeFriend(f.id)
              }}
            >
              {t('fr.remove')}
            </Btn>
          </div>
        ) : (
          <Btn kind="ghost" block onClick={() => setConfirm(true)}>
            {t('fr.remove')}
          </Btn>
        )}
      </div>
    </div>
  )
}

export function Sheets() {
  const sheet = useUi((s) => s.sheet)
  // Keep showing the last sheet while it animates out.
  const last = useRef(sheet)
  if (sheet) last.current = sheet
  const shown = sheet ?? last.current
  return (
    <Sheet open={!!sheet} onClose={closeSheet}>
      {shown?.kind === 'code' && <CodeSheet />}
      {shown?.kind === 'me' && <MeSheet />}
      {shown?.kind === 'friend' && <FriendSheet id={shown.id} />}
    </Sheet>
  )
}
