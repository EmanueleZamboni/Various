// Signaling goes through public relays, so everything is encrypted with a key that only
// people holding the room secret (invite code or friend pair secret) can derive.
const enc = new TextEncoder()
const dec = new TextDecoder()

export type RoomKeys = { topic: string; key: CryptoKey }
const cache = new Map<string, Promise<RoomKeys>>()

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

export function deriveRoom(secret: string): Promise<RoomKeys> {
  let p = cache.get(secret)
  if (!p) {
    p = (async () => {
      const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits'])
      const bits = new Uint8Array(
        await crypto.subtle.deriveBits(
          { name: 'PBKDF2', salt: enc.encode('scrolliamo/v1'), iterations: 60000, hash: 'SHA-256' },
          base,
          512,
        ),
      )
      const key = await crypto.subtle.importKey('raw', bits.slice(32, 64), 'AES-GCM', false, ['encrypt', 'decrypt'])
      return { topic: 'scrl1/' + hex(bits.slice(0, 12)), key }
    })()
    cache.set(secret, p)
  }
  return p
}

export async function seal(key: CryptoKey, obj: unknown): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))))
  const out = new Uint8Array(12 + ct.length)
  out.set(iv)
  out.set(ct, 12)
  return out
}

export async function open<T = unknown>(key: CryptoKey, data: Uint8Array): Promise<T | null> {
  try {
    const buf = new Uint8Array(data) // normalise Buffer/subarray views
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12))
    return JSON.parse(dec.decode(pt)) as T
  } catch {
    return null
  }
}

export async function sha256Hex(s: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))))
}
