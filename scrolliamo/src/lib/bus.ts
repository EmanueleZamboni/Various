// The "bus" is how two phones find each other: tiny encrypted messages relayed by free public
// MQTT brokers. No video ever goes through it; once the phones have exchanged connection
// details they talk directly (WebRTC).
import mqtt, { type MqttClient } from 'mqtt'
import { create } from 'zustand'
import { BROKERS } from './config'
import { deriveRoom, open, seal } from './crypto'
import { uid } from './util'

export type BusMsg = { t: string; [k: string]: unknown }
type Handler = (msg: BusMsg) => void
type Sub = { key: CryptoKey; handlers: Set<Handler> }

export const useBus = create<{ relays: number }>(() => ({ relays: 0 }))

const clients: MqttClient[] = []
const subs = new Map<string, Sub>()
const seen = new Set<string>()
const seenOrder: string[] = []

function refresh() {
  useBus.setState({ relays: clients.filter((c) => c.connected).length })
}

function ensure() {
  if (clients.length) return
  for (const url of BROKERS) {
    const c = mqtt.connect(url, {
      clientId: 'scrl_' + uid(8),
      clean: true,
      keepalive: 30,
      reconnectPeriod: 2500,
      connectTimeout: 10000,
      queueQoSZero: false,
      resubscribe: false,
    })
    c.on('connect', () => {
      for (const topic of subs.keys()) c.subscribe(topic, { qos: 0 })
      refresh()
    })
    c.on('close', refresh)
    c.on('error', () => {})
    c.on('message', (topic, payload) => void deliver(topic, payload))
    clients.push(c)
  }
}

async function deliver(topic: string, payload: Uint8Array) {
  const sub = subs.get(topic)
  if (!sub) return
  const msg = await open<BusMsg & { _id?: string }>(sub.key, payload)
  if (!msg || typeof msg.t !== 'string' || !msg._id) return
  if (seen.has(msg._id)) return // the same message arrives once per relay
  seen.add(msg._id)
  seenOrder.push(msg._id)
  if (seenOrder.length > 2000) seen.delete(seenOrder.shift()!)
  for (const h of [...sub.handlers]) {
    try {
      h(msg)
    } catch (e) {
      console.error('[bus] handler failed', e)
    }
  }
}

/** Listen on the room derived from `secret`. Returns an unsubscribe function. */
export async function subscribe(secret: string, handler: Handler): Promise<() => void> {
  ensure()
  const { topic, key } = await deriveRoom(secret)
  let sub = subs.get(topic)
  if (!sub) {
    sub = { key, handlers: new Set() }
    subs.set(topic, sub)
    for (const c of clients) if (c.connected) c.subscribe(topic, { qos: 0 })
  }
  sub.handlers.add(handler)
  return () => {
    const s = subs.get(topic)
    if (!s) return
    s.handlers.delete(handler)
    if (s.handlers.size === 0) {
      subs.delete(topic)
      for (const c of clients) if (c.connected) c.unsubscribe(topic)
    }
  }
}

export async function publish(secret: string, msg: BusMsg): Promise<void> {
  ensure()
  const { topic, key } = await deriveRoom(secret)
  const payload = await seal(key, { ...msg, _id: uid(8) })
  for (const c of clients) if (c.connected) c.publish(topic, payload as unknown as Buffer, { qos: 0 })
}
