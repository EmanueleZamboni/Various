import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { APK_URL, APP_PACKAGE, APP_SCHEME, E2E } from './lib/config'
import { t } from './lib/i18n'
import { inForeground, isAndroidWeb, isNative } from './lib/platform'
import { startPresence } from './lib/presence'
import * as session from './lib/session'
import { useStore } from './lib/store'
import { checkUpdate, useUpdate } from './lib/update'
import { closeRoom, closeSheet, handleLink, openRoom, useUi } from './lib/ui'
import { Onboarding } from './screens/Onboarding'
import { Home } from './screens/Home'
import { Session } from './screens/Session'
import { Sheets } from './screens/Sheets'
import { Btn, Logo } from './ui/bits'
import { Toasts } from './ui/fx'

/** Android browser + invite link: offer the app first, because only the app can share a screen. */
function Landing({ onWeb }: { onWeb: () => void }) {
  const path = location.hash.replace(/^#\/?/, '')
  const fallback = encodeURIComponent(location.href.split('#')[0].split('?')[0] + '?noapp=1' + location.hash)
  const intent = `intent://${path}#Intent;scheme=${APP_SCHEME};package=${APP_PACKAGE};S.browser_fallback_url=${fallback};end`
  return (
    <motion.div className="screen center" id="landing" style={{ gap: 16 }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <Logo size={84} />
      <h1 className="h1">{t('land.title')}</h1>
      <p className="muted" style={{ maxWidth: 300 }}>
        {t('land.sub')}
      </p>
      <div className="col" style={{ width: '100%', marginTop: 12 }}>
        <a className="btn primary block" href={intent} style={{ textDecoration: 'none' }}>
          {t('land.open')}
        </a>
        <a className="btn soft block" href={APK_URL} style={{ textDecoration: 'none', color: 'inherit' }}>
          {t('land.get')}
        </a>
        <Btn id="land-web" kind="ghost" block onClick={onWeb}>
          {t('land.web')}
        </Btn>
      </div>
    </motion.div>
  )
}

export function App() {
  const me = useStore((s) => s.me)
  const lang = useStore((s) => s.lang)
  const route = useUi((s) => s.route)
  const pending = useUi((s) => s.pending)
  const [landing, setLanding] = useState(
    () => isAndroidWeb && /#\/?[jf]\//.test(location.hash) && !/noapp=1/.test(location.search) && !E2E,
  )

  // Links: the address bar on the web, deep links in the app.
  useEffect(() => {
    if (handleLink(location.href)) history.replaceState(null, '', location.pathname + location.search)
    const onHash = () => handleLink(location.href) && history.replaceState(null, '', location.pathname + location.search)
    const onPop = () => {
      if (useUi.getState().sheet) closeSheet()
      else if (useUi.getState().route === 'session') closeRoom()
    }
    window.addEventListener('hashchange', onHash)
    window.addEventListener('popstate', onPop)
    let off: (() => void) | undefined
    if (isNative) {
      void import('@capacitor/app').then(async ({ App: CapApp }) => {
        const launch = await CapApp.getLaunchUrl()
        if (launch?.url) handleLink(launch.url)
        const a = await CapApp.addListener('appUrlOpen', (e) => handleLink(e.url))
        const b = await CapApp.addListener('backButton', () => {
          const ui = useUi.getState()
          if (ui.sheet) closeSheet()
          else if (ui.route === 'session') closeRoom()
          else void CapApp.minimizeApp()
        })
        off = () => {
          void a.remove()
          void b.remove()
        }
      })
    }
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('popstate', onPop)
      off?.()
    }
  }, [])

  // Once the profile exists: go where the invite pointed, and start showing who is around.
  useEffect(() => {
    if (!me) return
    startPresence()
    void checkUpdate()
    const p = useUi.getState().pending
    if (p && !landing) openRoom(p)
  }, [me, landing])

  return (
    <div className="app" key={lang ?? 'auto'}>
      <div className="bg">
        <i className="blob a" />
        <i className="blob b" />
        <i className="blob c" />
      </div>
      <AnimatePresence mode="wait" initial={false}>
        {landing ? (
          <Landing key="landing" onWeb={() => setLanding(false)} />
        ) : !me ? (
          <Onboarding key="onboarding" joining={!!pending} />
        ) : route === 'session' ? (
          <Session key="session" />
        ) : (
          <Home key="home" />
        )}
      </AnimatePresence>
      {me && <Sheets />}
      <Toasts />
    </div>
  )
}

if (E2E) {
  ;(window as unknown as Record<string, unknown>).__scrl = { session, useSession: session.useSession, useStore, useUi, useUpdate, inForeground }
}
