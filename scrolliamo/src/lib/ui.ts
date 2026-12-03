import { create } from 'zustand'
import { APP_PACKAGE, APP_SCHEME, PUBLIC_URL } from './config'
import { emit } from './events'
import { COLORS } from './game'
import { randomIdentity, t } from './i18n'
import { isAndroidApp, Native } from './platform'
import { join, leave, type RoomRef } from './session'
import { useStore } from './store'
import { makeCode, normCode, uid } from './util'

export type SheetRef = { kind: 'code' } | { kind: 'me' } | { kind: 'friend'; id: string } | null

type Ui = { route: 'home' | 'session'; sheet: SheetRef }
export const useUi = create<Ui>(() => ({ route: 'home', sheet: null }))

export const openSheet = (sheet: SheetRef) => useUi.setState({ sheet })
export const closeSheet = () => useUi.setState({ sheet: null })

export function openRoom(room: RoomRef) {
  useUi.setState({ route: 'session', sheet: null })
  if (history.state?.scrl !== 'session') history.pushState({ scrl: 'session' }, '')
  void join(room)
}

export function closeRoom() {
  if (useUi.getState().route !== 'session') return
  useUi.setState({ route: 'home' })
  void leave()
  if (history.state?.scrl === 'session') history.back()
}

export const inviteNew = () => openRoom({ kind: 'code', code: makeCode() })

export const inviteUrl = (code: string) => `${PUBLIC_URL}#/j/${code}`
export const nudgeUrl = () => `${PUBLIC_URL}#/f/${useStore.getState().me?.id ?? ''}`

/** Understands invite links in every shape: web (#/j/CODE), app (scrolliamo://j/CODE). */
export function parseLink(url: string): RoomRef | null {
  const m = /[#/]\/?(j|f)\/([A-Za-z0-9]+)/.exec(url.replace(/^[a-z]+:\/\//i, '/'))
  if (!m) return null
  if (m[1] === 'j') {
    const code = normCode(m[2])
    return code.length === 6 ? { kind: 'code', code } : null
  }
  const friend = Object.values(useStore.getState().friends).find((f) => f.id === m[2])
  return friend ? { kind: 'friend', friendId: friend.id } : null
}

/**
 * An invite link or QR code drops you straight into the room. No sign-up step in between: a first
 * timer gets a random face and name (changeable later from the home screen).
 */
export function handleLink(url: string) {
  const room = parseLink(url)
  if (!room) return false
  const store = useStore.getState()
  if (!store.me) {
    const who = randomIdentity()
    store.setMe({ id: uid(12), name: who.name, emoji: who.emoji, color: Math.floor(Math.random() * COLORS.length) })
    emit('toast', { emoji: who.emoji, text: t('toast.autoName', { name: who.name }) })
  }
  openRoom(room)
  return true
}

/** Android browser: continue in the installed app. The browser leaves first, so its seat is free. */
/** The address that makes Android open the app in a room (and come back to this page if the app is not there). */
export function appLink(code: string) {
  const path = `j/${code}`
  const back = encodeURIComponent(`${location.origin}${location.pathname}?noapp=1#/${path}`)
  return `intent://${path}#Intent;scheme=${APP_SCHEME};package=${APP_PACKAGE};S.browser_fallback_url=${back};end`
}

export async function openInApp(code: string) {
  const url = appLink(code)
  await leave()
  useUi.setState({ route: 'home' })
  location.href = url
}

// The red "hang up" in Android's notification and on the floating window ends the call here too.
if (isAndroidApp) void Native.addListener('hangup', () => closeRoom())
