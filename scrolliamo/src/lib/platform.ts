import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export const isNative = Capacitor.isNativePlatform()
export const isAndroidApp = isNative && Capacitor.getPlatform() === 'android'
const ua = navigator.userAgent
export const isAndroidWeb = !isNative && /Android/i.test(ua)
export const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
export const isMobile = isNative || isAndroidWeb || isIOS

export type NativeIce = { peerId: string; candidate: string; sdpMid: string | null; sdpMLineIndex: number }
export type NativeApp = { id: string; label: string }

export interface ScreenSharePlugin {
  start(opts: {
    iceServers: { urls: string[]; username?: string; credential?: string }[]
    maxSide: number
    fps: number
    maxBitrate: number
    title: string
    text: string
    stopLabel: string
  }): Promise<{ width: number; height: number }>
  createOffer(opts: { peerId: string }): Promise<{ sdp: string }>
  setAnswer(opts: { peerId: string; sdp: string }): Promise<void>
  addIceCandidate(opts: NativeIce): Promise<void>
  closePeer(opts: { peerId: string }): Promise<void>
  stop(): Promise<void>
  setPip(opts: { enabled: boolean }): Promise<void>
  keepAwake(opts: { on: boolean }): Promise<void>
  listApps(): Promise<{ apps: NativeApp[] }>
  openApp(opts: { id: string }): Promise<void>
  openUrl(opts: { url: string }): Promise<void>
  addListener(event: 'ice', cb: (e: NativeIce) => void): Promise<PluginListenerHandle>
  addListener(event: 'stopped', cb: (e: { reason: string }) => void): Promise<PluginListenerHandle>
  addListener(event: 'peerState', cb: (e: { peerId: string; state: string }) => void): Promise<PluginListenerHandle>
  addListener(event: 'pip', cb: (e: { active: boolean }) => void): Promise<PluginListenerHandle>
}

export const Native = registerPlugin<ScreenSharePlugin>('ScreenShare')

/** Can this device share its own screen? Phones can only do it from the native app. */
export const canShareScreen = isAndroidApp || (!isMobile && !!navigator.mediaDevices?.getDisplayMedia)

export async function haptic(kind: 'tap' | 'pop' | 'win' = 'tap') {
  try {
    if (isNative) {
      const { Haptics, ImpactStyle, NotificationType } = await import('@capacitor/haptics')
      if (kind === 'win') await Haptics.notification({ type: NotificationType.Success })
      else await Haptics.impact({ style: kind === 'pop' ? ImpactStyle.Medium : ImpactStyle.Light })
    } else {
      navigator.vibrate?.(kind === 'win' ? [20, 40, 30] : kind === 'pop' ? 18 : 8)
    }
  } catch {
    /* haptics are a nicety */
  }
}

export async function shareLink(text: string, url: string): Promise<'shared' | 'copied' | 'failed'> {
  try {
    if (isNative) {
      const { Share } = await import('@capacitor/share')
      await Share.share({ text, url, dialogTitle: 'Scrolliamo' })
      return 'shared'
    }
    if (navigator.share) {
      await navigator.share({ text, url })
      return 'shared'
    }
  } catch (e) {
    if ((e as Error)?.name === 'AbortError' || /cancel/i.test(String((e as Error)?.message))) return 'failed'
  }
  try {
    await navigator.clipboard.writeText(`${text} ${url}`)
    return 'copied'
  } catch {
    return 'failed'
  }
}
