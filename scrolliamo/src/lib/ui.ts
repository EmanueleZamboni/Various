import { create } from 'zustand'
import { PUBLIC_URL } from './config'
import { join, leave, type RoomRef } from './session'
import { useStore } from './store'
import { makeCode, normCode } from './util'

export type SheetRef = { kind: 'code' } | { kind: 'me' } | { kind: 'friend'; id: string } | null

type Ui = { route: 'home' | 'session'; sheet: SheetRef; pending: RoomRef | null }
export const useUi = create<Ui>(() => ({ route: 'home', sheet: null, pending: null }))

export const openSheet = (sheet: SheetRef) => useUi.setState({ sheet })
export const closeSheet = () => useUi.setState({ sheet: null })

export function openRoom(room: RoomRef) {
  useUi.setState({ route: 'session', sheet: null, pending: null })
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

/** Open a room now, or remember it until the profile exists. */
export function handleLink(url: string) {
  const room = parseLink(url)
  if (!room) return false
  if (useStore.getState().me) openRoom(room)
  else useUi.setState({ pending: room })
  return true
}
