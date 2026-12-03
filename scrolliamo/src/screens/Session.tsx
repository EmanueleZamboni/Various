import { Globe, Mic, MicOff, PhoneOff, Repeat2, Send, Sofa, Square, Video, VideoOff, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { APK_URL } from '../lib/config'
import { emit } from '../lib/events'
import { t } from '../lib/i18n'
import { canShareScreen, isAndroidApp, isAndroidWeb, isIOS, Native, shareLink, type NativeApp } from '../lib/platform'
import { watchReels } from '../lib/reels'
import {
  askTurn,
  declineTurn,
  dismissFarInvite,
  dismissTurn,
  passTurn,
  react,
  reelSeen,
  screenHealth,
  setCam,
  setMic,
  setMode,
  startShare,
  stopShare,
  useSession,
  type PeerUser,
} from '../lib/session'
import { useStore } from '../lib/store'
import { closeRoom, inviteUrl, nudgeUrl, openInApp } from '../lib/ui'
import { fmtClock, streakOf } from '../lib/util'
import { Avatar, bouncy, Btn, IconBtn, QR, Seg, spring, Stream, StreakChip, Voice } from '../ui/bits'
import { ReactionBar, ReactionLayer } from '../ui/fx'

const APP_ICONS: Record<string, string> = {
  'com.instagram.android': '📸',
  'com.zhiliaoapp.musically': '🎵',
  'com.ss.android.ugc.trill': '🎵',
  'com.google.android.youtube': '▶️',
  'com.facebook.katana': '👥',
  'com.snapchat.android': '👻',
}

/** The red button that ends the call. One tap, no question: coming back is one tap too. */
function EndBtn({ label }: { label?: boolean }) {
  return (
    <motion.button id="end" className={`end${label ? ' wide' : ''}`} aria-label={t('ses.end')} whileTap={{ scale: 0.9 }} transition={bouncy} onClick={closeRoom}>
      <PhoneOff size={20} />
      {label && <span>{t('ses.end')}</span>}
    </motion.button>
  )
}

function FarControls() {
  const camOn = useSession((s) => s.camOn)
  const micOn = useSession((s) => s.micOn)
  return (
    <div className="row" style={{ gap: 8 }}>
      <IconBtn id="mic" label="mic" on={micOn} onClick={() => void setMic(!micOn)}>
        {micOn ? <Mic size={20} /> : <MicOff size={20} />}
      </IconBtn>
      <IconBtn id="cam" label="camera" on={camOn} onClick={() => void setCam(!camOn)}>
        {camOn ? <Video size={20} /> : <VideoOff size={20} />}
      </IconBtn>
    </div>
  )
}

function ModeSeg() {
  const mode = useSession((s) => s.mode)
  return (
    <div className="col" style={{ width: '100%', maxWidth: 340, gap: 8 }}>
      <Seg
        id="mode"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'near', label: <><Sofa size={18} /> {t('ses.near')}</> },
          { value: 'far', label: <><Globe size={18} /> {t('ses.far')}</> },
        ]}
      />
      <span className="muted" style={{ fontSize: 14 }}>
        {t(mode === 'near' ? 'ses.nearDesc' : 'ses.farDesc')}
      </span>
    </div>
  )
}

/** Floating faces for apart mode. Drag them wherever they do not cover the good part. */
function Cams({ bounds }: { bounds: React.RefObject<HTMLDivElement | null> }) {
  const s = useSession()
  const me = useStore((st) => st.me)!
  if (s.mode !== 'far' || s.status !== 'connected' || !s.peer) return null
  return (
    <>
      <motion.div
        className="cam"
        id="peer-cam"
        drag
        dragMomentum={false}
        dragElastic={0.1}
        dragConstraints={bounds}
        initial={{ scale: 0 }}
        animate={{ scale: 1 }}
        transition={bouncy}
        style={{ width: 112, height: 112, right: 14, top: 'calc(var(--sat) + 74px)', fontSize: 54 }}
      >
        {s.peerCam && s.remoteCam ? <Stream stream={s.remoteCam} /> : <span>{s.peer.emoji}</span>}
        {!s.peerMic && (
          <span className="muted-badge">
            <MicOff size={14} />
          </span>
        )}
      </motion.div>
      {s.camOn && (
        <motion.div
          className="cam"
          id="my-cam"
          drag
          dragMomentum={false}
          dragElastic={0.1}
          dragConstraints={bounds}
          initial={{ scale: 0 }}
          animate={{ scale: 1 }}
          transition={bouncy}
          style={{ width: 70, height: 70, right: 22, top: 'calc(var(--sat) + 196px)', fontSize: 34, borderWidth: 2 }}
        >
          {s.localCam ? <Stream stream={s.localCam} mirror /> : <span>{me.emoji}</span>}
        </motion.div>
      )}
    </>
  )
}

function Banner({ children, id }: { children: ReactNode; id: string }) {
  return (
    <motion.div
      id={id}
      className="banner"
      initial={{ y: -90, opacity: 0, scale: 0.92 }}
      animate={{ y: 0, opacity: 1, scale: 1 }}
      exit={{ y: -70, opacity: 0 }}
      transition={bouncy}
    >
      {children}
    </motion.div>
  )
}

function Banners() {
  const s = useSession()
  const name = s.peer?.name ?? ''
  const ref = useRef<HTMLDivElement>(null)
  // Tell the popups (trophies, toasts) where the question cards end, so they never cover a question.
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const root = document.documentElement
    const ro = new ResizeObserver(() => root.style.setProperty('--banners', el.offsetHeight ? `${el.offsetTop + el.offsetHeight}px` : '0px'))
    ro.observe(el)
    return () => {
      ro.disconnect()
      root.style.removeProperty('--banners')
    }
  }, [])
  return (
    <div ref={ref} style={{ position: 'absolute', left: 14, right: 14, top: 'calc(var(--sat) + 70px)', zIndex: 35, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <AnimatePresence>
        {s.linkWeak && (
          <Banner key="weak" id="b-weak">
            <span className="grow">📡 {t('ses.reconnecting')}</span>
          </Banner>
        )}
        {s.turn === 'asked-by-peer' && (
          <Banner key="asked" id="b-asked">
            <span className="grow">🙋 {t('ses.turnAsked', { name })}</span>
            <Btn id="turn-no" kind="ghost" small onClick={declineTurn}>
              {t('ses.turnNo')}
            </Btn>
            <Btn id="turn-yes" small onClick={passTurn}>
              {t('ses.turnGive')}
            </Btn>
          </Banner>
        )}
        {s.turn === 'offered-to-me' && !isAndroidApp && (
          <Banner key="offered" id="b-offered">
            <span className="grow">🎉 {t('ses.turnOffered')}</span>
            <IconBtn label="close" onClick={dismissTurn}>
              <X size={18} />
            </IconBtn>
            <Btn id="turn-start" small onClick={() => void startShare()}>
              {t('ses.turnStart')}
            </Btn>
          </Banner>
        )}
        {s.farInvite && (
          <Banner key="far" id="b-far">
            <div className="col grow" style={{ gap: 10 }}>
              <span>
                🌍 {t('ses.farInvite', { name })}
                <br />
                <span className="muted" style={{ fontWeight: 500, fontSize: 14 }}>
                  {t('ses.farInviteSub')}
                </span>
              </span>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <Btn
                  id="far-yes"
                  small
                  onClick={() => {
                    void setMic(true)
                    void setCam(true)
                  }}
                >
                  {t('ses.farYes')}
                </Btn>
                <Btn id="far-mic" kind="soft" small onClick={() => void setMic(true)}>
                  {t('ses.farMic')}
                </Btn>
                <Btn kind="ghost" small onClick={dismissFarInvite}>
                  {t('ses.farNo')}
                </Btn>
              </div>
            </div>
          </Banner>
        )}
      </AnimatePresence>
    </div>
  )
}

function Duo({ peer, joined }: { peer: PeerUser | null; joined: boolean }) {
  const me = useStore((s) => s.me)!
  return (
    <div className="duo">
      <motion.div animate={{ x: joined ? 16 : 0, rotate: joined ? -8 : 0 }} transition={bouncy} style={{ zIndex: 1 }}>
        <Avatar emoji={me.emoji} color={me.color} size={104} />
      </motion.div>
      {!joined && (
        <div className="dots">
          <i />
          <i />
          <i />
        </div>
      )}
      <motion.div animate={{ x: joined ? -16 : 0, rotate: joined ? 8 : 0, scale: joined ? [1, 1.18, 1] : 1 }} transition={bouncy}>
        {peer ? <Avatar emoji={peer.emoji} color={peer.color} size={104} /> : <Avatar ghost size={104} />}
      </motion.div>
    </div>
  )
}

function Lobby() {
  const s = useSession()
  const peer = s.peer ?? s.expected
  const connected = s.status === 'connected'
  const code = s.room?.kind === 'code' ? s.room.code : null
  const fresh = code && !s.peer
  const name = peer?.name ?? ''
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      emit('toast', { emoji: '🔗', text: t('toast.copied') })
    } catch {
      /* clipboard may be blocked; the share button still works */
    }
  }
  const share = async (text: string, url: string) => {
    if ((await shareLink(text, url)) === 'copied') emit('toast', { emoji: '🔗', text: t('toast.copied') })
  }
  return (
    <div className="screen" id="lobby" data-status={s.status}>
      <div className="row">
        {connected ? (
          <EndBtn label />
        ) : (
          <IconBtn id="close" label="close" onClick={closeRoom}>
            <X size={22} />
          </IconBtn>
        )}
      </div>
      <div className="lobby">
        {s.status === 'full' ? (
          <>
            <div style={{ fontSize: 72 }}>🚪</div>
            <h2 className="h2">{t('ses.full')}</h2>
            <p className="muted">{t('ses.fullSub')}</p>
          </>
        ) : (
          <>
            <Duo peer={peer} joined={connected} />
            {connected ? (
              <>
                <motion.h1 className="h1" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={bouncy}>
                  {t('ses.together')}
                </motion.h1>
                <ModeSeg />
                {s.mode === 'far' && <FarControls />}
              </>
            ) : (
              <>
                <h2 className="h2" id="waiting-title">
                  {s.status === 'connecting' ? t('ses.connecting') : peer ? t('ses.waitingFor', { name }) : t('ses.waiting')}
                </h2>
                {s.stuck && (
                  <motion.div id="stuck" className="card" style={{ maxWidth: 330, textAlign: 'left', padding: 16 }} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={bouncy}>
                    <b>📡 {t('ses.stuck')}</b>
                    <div className="muted" style={{ fontSize: 14, marginTop: 6 }}>
                      {t('ses.stuckSub')}
                    </div>
                  </motion.div>
                )}
                {fresh && (
                  <motion.div className="col center" style={{ gap: 14 }} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }}>
                    <QR text={inviteUrl(code)} />
                    <button className="codechips" id="code" data-code={code} onClick={() => void copy(inviteUrl(code))}>
                      {code.split('').map((c, i) => (
                        <span key={i}>{c}</span>
                      ))}
                    </button>
                    <span className="muted" style={{ fontSize: 14, maxWidth: 280 }}>
                      {t('inv.sub')}
                    </span>
                  </motion.div>
                )}
              </>
            )}
          </>
        )}
      </div>
      <div className="dock" style={{ gap: 10 }}>
        {s.status === 'full' ? (
          <Btn block kind="soft" onClick={closeRoom}>
            {t('ses.back')}
          </Btn>
        ) : connected ? (
          <>
            {canShareScreen ? (
              <>
                <Btn id="share" block disabled={s.shareBusy} onClick={() => void startShare()}>
                  📱 {t('ses.share')}
                </Btn>
                <span className="muted" style={{ fontSize: 13, textAlign: 'center' }}>
                  {t('ses.shareHint', { name })}
                </span>
              </>
            ) : (
              <div className="card col center" id="cant-share" style={{ gap: 10, padding: 16 }}>
                <span className="muted" style={{ fontSize: 14 }}>
                  {isIOS ? t('ses.cantShare.ios', { name }) : t('ses.cantShare.android')}
                </span>
                {s.peer?.canShare && <b>{t('ses.waitShare', { name })}</b>}
                {isAndroidWeb && (
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                    {code && (
                      <Btn id="open-app" small onClick={() => void openInApp(code)}>
                        {t('ses.openApp')}
                      </Btn>
                    )}
                    <a className="btn soft small" href={APK_URL} style={{ textDecoration: 'none', color: 'inherit' }}>
                      {t('ses.getApp')}
                    </a>
                  </div>
                )}
              </div>
            )}
            <ReactionBar onReact={react} />
          </>
        ) : fresh ? (
          <Btn id="send-link" block onClick={() => void share(t('inv.msg', { code }), inviteUrl(code))}>
            <Send size={20} /> {t('inv.share')}
          </Btn>
        ) : (
          <Btn id="nudge" block kind="soft" onClick={() => void share(t('inv.nudge'), code ? inviteUrl(code) : nudgeUrl())}>
            <Send size={20} /> {t('ses.nudge')}
          </Btn>
        )}
      </div>
    </div>
  )
}

function Sharing() {
  const s = useSession()
  const [apps, setApps] = useState<NativeApp[]>([])
  useEffect(() => {
    if (isAndroidApp) void Native.listApps().then((r) => setApps(r.apps)).catch(() => {})
  }, [])
  const peer = s.peer
  return (
    <div className="screen" id="sharing">
      <div className="row">
        <EndBtn label />
        <span className="pill" style={{ paddingLeft: 14 }}>
          <i className="live-dot" /> {t('ses.live')} <span className="num muted">{fmtClock(s.secs)}</span>
        </span>
      </div>
      <div className="lobby">
        <div style={{ position: 'relative', width: 150, height: 150, display: 'grid', placeItems: 'center' }}>
          {[0, 1, 2].map((i) => (
            <motion.i
              key={i}
              style={{ position: 'absolute', inset: 20, borderRadius: '50%', border: '2px solid rgba(255,77,141,.7)' }}
              animate={{ scale: [1, 1.7], opacity: [0.8, 0] }}
              transition={{ repeat: Infinity, duration: 2.4, delay: i * 0.8, ease: 'easeOut' }}
            />
          ))}
          {peer && <Avatar emoji={peer.emoji} color={peer.color} size={104} />}
        </div>
        <h2 className="h2" style={{ maxWidth: 320 }}>
          {t('ses.liveHint', { name: peer?.name ?? '' })}
        </h2>
        {apps.length > 0 && (
          <div className="apps">
            {apps.slice(0, 6).map((a) => (
              <motion.button key={a.id} whileTap={{ scale: 0.92 }} transition={bouncy} onClick={() => void Native.openApp({ id: a.id })}>
                <b>{APP_ICONS[a.id] ?? '📱'}</b>
                {a.label}
              </motion.button>
            ))}
          </div>
        )}
        <div className="statrow">
          <span className="chip">🎞️ {s.reels}</span>
          <span className="chip">⚡ {s.syncs}</span>
        </div>
        {s.mode === 'far' && <FarControls />}
      </div>
      <div className="dock" style={{ gap: 10 }}>
        <div className="row">
          {peer?.canShare && (
            <div style={{ flex: 1 }}>
              <Btn id="pass" kind="soft" block onClick={passTurn}>
                <Repeat2 size={20} /> {t('ses.pass')}
              </Btn>
            </div>
          )}
          <div style={{ flex: peer?.canShare ? 'none' : 1 }}>
            <Btn id="stop" kind="danger" block onClick={() => void stopShare()}>
              <Square size={16} fill="currentColor" /> {t('ses.stop')}
            </Btn>
          </div>
        </div>
        <ReactionBar onReact={react} />
      </div>
    </div>
  )
}

function Viewing() {
  const s = useSession()
  const friend = useStore((st) => (s.friendId ? st.friends[s.friendId] : undefined))
  const [chrome, setChrome] = useState(true)
  const [ready, setReady] = useState(false)
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  // No picture yet? First offer a tap (some browsers need one), then say what is wrong.
  const [slow, setSlow] = useState(0)
  const [health, setHealth] = useState<{ state: string; kb: number; frames: number; codec: string } | null>(null)
  useEffect(() => {
    if (ready) return setSlow(0)
    const a = setTimeout(() => setSlow(1), 2500)
    const b = setTimeout(() => setSlow(2), 10000)
    return () => {
      clearTimeout(a)
      clearTimeout(b)
    }
  }, [ready])
  useEffect(() => {
    if (ready || slow < 2) return
    const read = () => void screenHealth().then(setHealth)
    read()
    const timer = setInterval(read, 2500)
    return () => clearInterval(timer)
  }, [ready, slow])
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastTap = useRef(0)
  const tapTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const poke = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setChrome(false), 6000)
  }
  useEffect(() => {
    poke()
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current)
      if (tapTimer.current) clearTimeout(tapTimer.current)
    }
  }, [])
  useEffect(() => (video ? watchReels(video, reelSeen) : undefined), [video])

  // Keep the watching phone awake.
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null
    const grab = () =>
      (navigator as Navigator & { wakeLock?: { request: (k: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock
        ?.request('screen')
        .then((l) => (lock = l))
        .catch(() => {})
    void grab()
    const onVis = () => !document.hidden && void grab()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      void lock?.release().catch(() => {})
    }
  }, [])

  const onTap = (e: React.PointerEvent<HTMLDivElement>) => {
    const now = Date.now()
    const rect = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - rect.left) / rect.width
    const y = (e.clientY - rect.top) / rect.height
    if (now - lastTap.current < 300) {
      // Double tap: a heart right where you tapped, like you would on the reel itself.
      if (tapTimer.current) clearTimeout(tapTimer.current)
      lastTap.current = 0
      react('❤️', x, y)
      return
    }
    lastTap.current = now
    tapTimer.current = setTimeout(() => {
      setChrome((c) => !c)
      poke()
    }, 300)
  }

  const peer = s.peer
  return (
    <div className="stage" id="viewing">
      <div style={{ position: 'absolute', inset: 0 }} onPointerUp={onTap}>
        <Stream
          id="screen-video"
          className="screen-video"
          stream={s.remoteScreen}
          onPicture={(showing, v) => {
            setReady(showing)
            if (showing) setVideo(v)
          }}
        />
      </div>
      {!ready && (
        <div className="center" id="no-picture" data-slow={slow} style={{ position: 'absolute', inset: 0, gap: 14, padding: 28, pointerEvents: 'none' }}>
          <motion.div animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 1, ease: 'linear' }} style={{ width: 44, height: 44, borderRadius: '50%', border: '4px solid rgba(255,255,255,.2)', borderTopColor: '#ff4d8d' }} />
          <span className="muted">{t('ses.loading')}</span>
          {slow >= 1 && (
            <div style={{ pointerEvents: 'auto' }}>
              <Btn id="tap-play" small kind="soft" onClick={() => void document.querySelector<HTMLVideoElement>('#screen-video')?.play().catch(() => {})}>
                ▶ {t('ses.tapPlay')}
              </Btn>
            </div>
          )}
          {slow >= 2 && health && (
            <div className="card" id="why" style={{ maxWidth: 320, padding: 14, fontSize: 14 }}>
              {health.state === 'connected' && health.kb > 0 ? t('ses.noShow') : t('ses.noLink')}
              <div className="muted num" style={{ fontSize: 11, marginTop: 8 }}>
                {health.state} · {health.kb} kB · {health.frames} f{health.codec ? ` · ${health.codec}` : ''}
              </div>
            </div>
          )}
        </div>
      )}
      {/* Always on screen, even when the other controls fade away. */}
      <div style={{ position: 'absolute', left: 14, top: 'calc(var(--sat) + 12px)', zIndex: 30 }}>
        <EndBtn />
      </div>
      <AnimatePresence>
        {chrome && (
          <motion.div className="chrome" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} onPointerDown={poke}>
            <div className="shade-top" />
            <div className="shade-bottom" />
            <div className="row" style={{ position: 'relative' }}>
              <div style={{ width: 46, height: 46, flex: 'none', pointerEvents: 'none' }} />
              {peer && (
                <span className="pill">
                  <Avatar emoji={peer.emoji} color={peer.color} size={34} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 110 }}>{peer.name}</span>
                  <i className="live-dot" />
                  <span className="num muted">{fmtClock(s.secs)}</span>
                </span>
              )}
              <div className="grow" />
              {friend && <StreakChip streak={streakOf(friend.days)} />}
            </div>
            <div className="grow" style={{ pointerEvents: 'none' }} />
            <div className="row" style={{ position: 'relative', marginBottom: 10, gap: 8 }}>
              {canShareScreen && (
                <Btn id="my-turn" kind="soft" small disabled={s.turn === 'asked-by-me'} onClick={askTurn}>
                  🙋 {s.turn === 'asked-by-me' ? t('ses.turnWaiting', { name: peer?.name ?? '' }) : t('ses.myTurn')}
                </Btn>
              )}
              <span className="chip" id="reels">
                🎞️ {s.reels}
              </span>
              <div className="grow" />
              {s.mode === 'far' && <FarControls />}
              <IconBtn id="mode-toggle" label="mode" on={s.mode === 'far'} onClick={() => setMode(s.mode === 'far' ? 'near' : 'far')}>
                {s.mode === 'far' ? <Globe size={20} /> : <Sofa size={20} />}
              </IconBtn>
            </div>
            <div style={{ position: 'relative' }}>
              <ReactionBar onReact={react} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** What shows inside the small floating window while you scroll in another app. */
function PipView() {
  const s = useSession()
  return (
    <div className="pipview" id="pip">
      {s.peerCam && s.remoteCam ? <Stream stream={s.remoteCam} className="them" /> : <span className="p">{s.peer?.emoji ?? '👀'}</span>}
      {/* Your own face too, like in any video call: you want to see what you are sending. */}
      {s.camOn && s.localCam && (
        <div className="me" id="pip-me">
          <Stream stream={s.localCam} mirror />
        </div>
      )}
      <ReactionLayer />
    </div>
  )
}

export function Session() {
  const sharing = useSession((s) => s.sharing)
  const pip = useSession((s) => s.pip)
  const peerMic = useSession((s) => s.peerMic)
  const remoteAudio = useSession((s) => s.remoteAudio)
  const bounds = useRef<HTMLDivElement>(null)
  // Pop-up messages stay below the top row: the red End button must never be covered.
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--topbar', '56px')
    return () => void root.style.removeProperty('--topbar')
  }, [])
  return (
    <motion.div
      ref={bounds}
      id="session"
      data-sharing={sharing}
      style={{ position: 'absolute', inset: 0 }}
      initial={{ opacity: 0, x: 30 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 30 }}
      transition={spring}
    >
      {pip ? (
        <PipView />
      ) : (
        <>
          {sharing === 'peer' ? <Viewing /> : sharing === 'me' ? <Sharing /> : <Lobby />}
          <Cams bounds={bounds} />
          <Banners />
          <ReactionLayer />
        </>
      )}
      {peerMic && <Voice stream={remoteAudio} />}
    </motion.div>
  )
}
