import { AnimatePresence } from 'motion/react'
import { useEffect } from 'react'
import { E2E } from './lib/config'
import { emit } from './lib/events'
import { inForeground, isNative } from './lib/platform'
import { startPresence } from './lib/presence'
import * as session from './lib/session'
import { useStore } from './lib/store'
import { checkUpdate, useUpdate } from './lib/update'
import { appLink, closeRoom, closeSheet, handleLink, useUi } from './lib/ui'
import { Onboarding } from './screens/Onboarding'
import { Home } from './screens/Home'
import { Session } from './screens/Session'
import { Sheets } from './screens/Sheets'
import { Toasts } from './ui/fx'

export function App() {
  const me = useStore((s) => s.me)
  const lang = useStore((s) => s.lang)
  const route = useUi((s) => s.route)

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

  // Once the profile exists: start showing who is around.
  useEffect(() => {
    if (!me) return
    startPresence()
    void checkUpdate()
  }, [me])

  return (
    <div className="app" key={lang ?? 'auto'}>
      <div className="bg" />
      <AnimatePresence mode="wait" initial={false}>
        {!me ? (
          <Onboarding key="onboarding" />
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
  ;(window as unknown as Record<string, unknown>).__scrl = { session, useSession: session.useSession, useStore, useUi, useUpdate, inForeground, emit, appLink }
}
