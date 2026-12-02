const env = import.meta.env

/** Where the web version lives. Invite links point here. */
export const PUBLIC_URL: string = env.VITE_PUBLIC_URL ?? 'https://emanuelezamboni.github.io/Various/scrolliamo/'
export const APK_URL: string =
  env.VITE_APK_URL ?? 'https://github.com/EmanueleZamboni/Various/releases/download/scrolliamo/scrolliamo.apk'
/** Where the app looks for a newer build of itself. */
export const RELEASE_API = 'https://api.github.com/repos/EmanueleZamboni/Various/releases/tags/scrolliamo'
export const APP_SCHEME = 'scrolliamo'
export const APP_PACKAGE = 'app.scrolliamo'
export const VERSION: string = env.VITE_APP_VERSION ?? 'dev'

function override<T>(key: string, fallback: T): T {
  try {
    const q = new URLSearchParams(location.search).get(key)
    if (q) {
      localStorage.setItem('scrl.' + key, q)
    }
    const v = localStorage.getItem('scrl.' + key)
    if (v) return JSON.parse(v) as T
  } catch {
    /* ignore malformed overrides */
  }
  return fallback
}

/**
 * Signaling relays: free public MQTT brokers, used only to exchange encrypted connection
 * details. We talk to all of them at once so one being down does not matter.
 */
export const BROKERS: string[] = override('brokers', [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
])

/** STUN finds a direct path between the two phones. Add a TURN entry here to cover strict networks. */
export const ICE_SERVERS: RTCIceServer[] = override('ice', [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
])

export const E2E: boolean = override('e2e', false)
