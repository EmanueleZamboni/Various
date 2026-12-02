import { create } from 'zustand'
import { APK_URL, E2E, RELEASE_API, VERSION } from './config'
import { isAndroidApp, Native } from './platform'

/** The app is installed from a file, not from a store, so it checks for newer builds by itself. */
export const useUpdate = create<{ latest: string | null }>(() => ({ latest: null }))

const build = (v: string) => Number(v.split('.').pop())

export async function checkUpdate() {
  if (!isAndroidApp || E2E || !/^\d+\.\d+\.\d+$/.test(VERSION)) return
  try {
    const r = await fetch(RELEASE_API, { headers: { Accept: 'application/vnd.github+json' } })
    if (!r.ok) return
    const m = /build (\d+\.\d+\.\d+)/.exec(String((await r.json()).body ?? ''))
    if (m && build(m[1]) > build(VERSION)) useUpdate.setState({ latest: m[1] })
  } catch {
    /* offline or rate limited: try again next launch */
  }
}

export const installUpdate = () => void Native.openUrl({ url: APK_URL }).catch(() => (location.href = APK_URL))
