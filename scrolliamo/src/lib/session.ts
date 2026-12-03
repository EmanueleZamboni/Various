// The session engine: finds the other person, keeps a direct connection to them, and runs
// everything that happens while two people scroll together (screen, cam/mic, reactions, stats).
import { create } from 'zustand'
import * as bus from './bus'
import { ICE_SERVERS } from './config'
import { sha256Hex } from './crypto'
import { emit } from './events'
import { mergeStats, newlyUnlocked, statsOf } from './game'
import { t } from './i18n'
import { canShareScreen, haptic, isAndroidApp, Native } from './platform'
import { createPublisher, ScreenViewer, type IceJson, type ScreenPublisher } from './screen'
import { emptyStats, useStore, type Friend, type FriendStats } from './store'
import { dayKey, uid } from './util'

export type RoomRef = { kind: 'code'; code: string } | { kind: 'friend'; friendId: string }
export type PeerUser = { id: string; name: string; emoji: string; color: number }
export type PeerInfo = PeerUser & { peerId: string; canShare: boolean }
export type Mode = 'near' | 'far'

export type SessionState = {
  room: RoomRef | null
  /** waiting = alone in the room; connecting = found them, setting up; connected = direct link is up. */
  status: 'idle' | 'waiting' | 'connecting' | 'connected' | 'full'
  /** Who we expect in a friend room, shown while waiting. */
  expected: PeerUser | null
  peer: PeerInfo | null
  friendId: string | null
  linkWeak: boolean
  /** Two attempts in a row could not link the phones: their networks probably block direct connections. */
  stuck: boolean
  mode: Mode
  sharing: 'none' | 'me' | 'peer'
  shareBusy: boolean
  remoteScreen: MediaStream | null
  localCam: MediaStream | null
  remoteCam: MediaStream | null
  remoteAudio: MediaStream | null
  camOn: boolean
  micOn: boolean
  peerCam: boolean
  peerMic: boolean
  farInvite: boolean
  turn: null | 'asked-by-peer' | 'asked-by-me' | 'offered-to-me'
  secs: number
  reels: number
  syncs: number
  pip: boolean
}

const initial: SessionState = {
  room: null,
  status: 'idle',
  expected: null,
  peer: null,
  friendId: null,
  linkWeak: false,
  stuck: false,
  mode: 'near',
  sharing: 'none',
  shareBusy: false,
  remoteScreen: null,
  localCam: null,
  remoteCam: null,
  remoteAudio: null,
  camOn: false,
  micOn: false,
  peerCam: false,
  peerMic: false,
  farInvite: false,
  turn: null,
  secs: 0,
  reels: 0,
  syncs: 0,
  pip: false,
}

export const useSession = create<SessionState>(() => initial)
const get = useSession.getState
const set = useSession.setState

type Link = {
  peerId: string
  cid: string
  pc: RTCPeerConnection
  dc: RTCDataChannel | null
  alive: boolean
  /** Which room this peer was found in: connection details go back the same way. */
  via: string
  remoteSet: boolean
  pendingIce: RTCIceCandidateInit[]
  nonce: string
  audioTx?: RTCRtpTransceiver
  videoTx?: RTCRtpTransceiver
  downTimer: ReturnType<typeof setTimeout> | null
  queue: Promise<void>
}

type Data = { t: string; [k: string]: any }

let generation = 0
let myPeerId = ''
let secret = ''
let unsub: (() => void) | null = null
// A room opened with a code also listens on the private room of the two friends once they know
// each other, so coming back with one tap on the friend's card finds whoever stayed inside.
let pairSecret = ''
let pairUnsub: (() => void) | null = null
let helloTimer: ReturnType<typeof setInterval> | null = null
let tickTimer: ReturnType<typeof setInterval> | null = null
let orphanTimer: ReturnType<typeof setTimeout> | null = null
let turnTimer: ReturnType<typeof setTimeout> | null = null
let link: Link | null = null
let lastAttemptAt = 0
let failedAttempts = 0
const earlyIce = new Map<string, RTCIceCandidateInit[]>()

let publisher: ScreenPublisher | null = null
let mySid = ''
let viewer: ScreenViewer | null = null
let viewerSid = ''
// The picture travels on its own link. If that link alone breaks, the watcher asks for it again.
let viewerRetries = 0
/** Addresses of a screen link whose offer has not arrived yet (the phone app sends them the instant it has them). */
let earlyScreenIce: { sid: string; c: IceJson }[] = []
let viewerTimer: ReturnType<typeof setTimeout> | null = null

let camTrack: MediaStreamTrack | null = null
let micTrack: MediaStreamTrack | null = null

let pendingSecs = 0
let farCounted = false
let recentReacts: number[] = []
let lastMine: { e: string; at: number } | null = null
let lastTheirs: { e: string; at: number } | null = null
let lastSyncAt = 0

const meUser = (): PeerUser => {
  const me = useStore.getState().me!
  return { id: me.id, name: me.name, emoji: me.emoji, color: me.color }
}

// ───────────────────────── joining / leaving ─────────────────────────

export async function join(room: RoomRef) {
  await leave()
  failedAttempts = 0
  const { me, friends } = useStore.getState()
  if (!me) return
  const gen = ++generation
  myPeerId = uid(6)
  let expected: PeerUser | null = null
  if (room.kind === 'friend') {
    const f = friends[room.friendId]
    if (!f) return
    secret = 'pair:' + f.pair
    expected = { id: f.id, name: f.name, emoji: f.emoji, color: f.color }
  } else {
    secret = 'code:' + room.code
  }
  set({ ...initial, room, status: 'waiting', expected, friendId: room.kind === 'friend' ? room.friendId : null })
  const mine = secret
  const off = await bus.subscribe(mine, (m) => onBus(m, mine))
  if (gen !== generation) return off()
  unsub = off
  startHello()
  tickTimer = setInterval(onTick, 1000)
}

export async function leave() {
  generation++
  if (link?.alive) send({ t: 'bye' })
  if (unsub) for (const r of rooms()) void bus.publish(r, { t: 'bye', from: myPeerId })
  stopHello()
  if (tickTimer) clearInterval(tickTimer)
  tickTimer = null
  dropLink(false)
  await stopCapture()
  stopLocalMedia()
  unsub?.()
  unsub = null
  pairUnsub?.()
  pairUnsub = null
  secret = ''
  pairSecret = ''
  earlyIce.clear()
  farCounted = false
  recentReacts = []
  lastMine = lastTheirs = null
  set({ ...initial })
  syncNative()
}

function startHello() {
  stopHello()
  void sendHello()
  helloTimer = setInterval(() => {
    if (link?.alive) return stopHello()
    void sendHello()
  }, 2500)
}
function stopHello() {
  if (helloTimer) clearInterval(helloTimer)
  helloTimer = null
}
const rooms = () => (pairSecret && pairSecret !== secret ? [secret, pairSecret] : [secret])
const sendHello = (re = false) =>
  Promise.all(rooms().map((r) => bus.publish(r, { t: 'hello', from: myPeerId, u: meUser(), cs: canShareScreen, re })))

async function alsoListenOnPair(pair: string) {
  const room = 'pair:' + pair
  if (get().room?.kind !== 'code' || pairSecret === room) return
  pairUnsub?.()
  pairUnsub = null
  pairSecret = room
  const gen = generation
  const off = await bus.subscribe(room, (m) => onBus(m, room))
  if (gen !== generation || pairSecret !== room) return off()
  pairUnsub = off
}

// As soon as a relay comes online, announce ourselves instead of waiting for the next tick.
bus.useBus.subscribe((s, prev) => {
  if (s.relays > prev.relays && unsub && !link) void sendHello()
})

// ───────────────────────── finding each other (via relays) ─────────────────────────

function onBus(m: bus.BusMsg, via: string) {
  if (m.from === myPeerId) return
  if (m.t === 'hello') onHello(m as any, via)
  else if (m.t === 'sig' && m.to === myPeerId) void onSig(m as any, via)
  else if (m.t === 'bye' && link?.peerId === m.from) peerLeft()
  else if (m.t === 'full' && m.to === myPeerId && !link?.alive) set({ status: 'full' })
}

function onHello(m: { from: string; u: PeerUser; cs: boolean; re?: boolean }, via: string) {
  const s = get()
  if (link && link.peerId !== m.from) {
    const samePerson = s.peer?.id === m.u.id
    if (link.alive && !samePerson) {
      void bus.publish(via, { t: 'full', from: myPeerId, to: m.from })
      return
    }
    dropLink(true) // same person came back with a fresh session (or the old attempt is dead)
  }
  if (link && link.peerId === m.from) {
    if (link.alive || Date.now() - lastAttemptAt < 8000) return
    dropLink(true)
  }
  set({ peer: { peerId: m.from, ...m.u, canShare: m.cs } })
  // Exactly one side makes the call, chosen by comparing ids so both agree without talking.
  if (myPeerId < m.from) void startOffer(m.from, via)
  else if (!m.re) void sendHello(true)
}

function newLink(peerId: string, cid: string, via: string): Link {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
  const l: Link = {
    peerId,
    cid,
    via,
    pc,
    dc: null,
    alive: false,
    remoteSet: false,
    pendingIce: earlyIce.get(cid) ?? [],
    nonce: uid(16),
    downTimer: null,
    queue: Promise.resolve(),
  }
  earlyIce.delete(cid)
  pc.onicecandidate = (e) => {
    if (e.candidate && link === l) sendSig(l, 'ice', e.candidate.toJSON())
  }
  pc.ontrack = (e) => {
    if (link !== l) return
    if (e.track.kind === 'video') set({ remoteCam: new MediaStream([e.track]) })
    else set({ remoteAudio: new MediaStream([e.track]) })
  }
  pc.onconnectionstatechange = () => {
    if (link !== l) return
    const st = pc.connectionState
    if (st === 'failed' || st === 'closed') dropLink(true)
    else if (st === 'disconnected') {
      set({ linkWeak: true })
      if (l.downTimer) clearTimeout(l.downTimer)
      l.downTimer = setTimeout(() => {
        if (link === l && pc.connectionState !== 'connected') dropLink(true)
      }, 7000)
    } else if (st === 'connected') {
      if (l.downTimer) clearTimeout(l.downTimer)
      set({ linkWeak: false })
    }
  }
  link = l
  lastAttemptAt = Date.now()
  set({ status: 'connecting' })
  setTimeout(() => {
    if (link === l && !l.alive) dropLink(true)
  }, 15000)
  return l
}

const sendSig = (l: Link, k: 'offer' | 'answer' | 'ice', d: unknown) =>
  bus.publish(l.via, { t: 'sig', from: myPeerId, to: l.peerId, cid: l.cid, k, d })

async function startOffer(peerId: string, via: string) {
  const l = newLink(peerId, uid(4), via)
  wireDc(l, l.pc.createDataChannel('app'))
  // Audio and video slots exist from the start, so turning cam/mic on later needs no renegotiation.
  l.audioTx = l.pc.addTransceiver('audio', { direction: 'sendrecv' })
  l.videoTx = l.pc.addTransceiver('video', { direction: 'sendrecv' })
  try {
    await l.pc.setLocalDescription(await l.pc.createOffer())
    if (link !== l) return
    await sendSig(l, 'offer', { sdp: l.pc.localDescription!.sdp, u: meUser(), cs: canShareScreen })
  } catch (e) {
    console.error('[session] offer failed', e)
    if (link === l) dropLink(true)
  }
}

async function onSig(m: { from: string; cid: string; k: string; d: any }, via: string) {
  if (m.k === 'ice') {
    if (link && link.cid === m.cid) {
      if (link.remoteSet) await link.pc.addIceCandidate(m.d).catch(() => {})
      else link.pendingIce.push(m.d)
    } else {
      // Relays do not guarantee order: a candidate can overtake its own offer.
      const list = earlyIce.get(m.cid) ?? []
      list.push(m.d)
      earlyIce.set(m.cid, list)
      if (earlyIce.size > 20) earlyIce.delete(earlyIce.keys().next().value!)
    }
    return
  }
  if (m.k === 'answer') {
    const l = link
    if (!l || l.cid !== m.cid || l.remoteSet) return
    try {
      await l.pc.setRemoteDescription({ type: 'answer', sdp: m.d.sdp })
      l.remoteSet = true
      for (const c of l.pendingIce.splice(0)) await l.pc.addIceCandidate(c).catch(() => {})
    } catch (e) {
      console.error('[session] answer failed', e)
      if (link === l) dropLink(true)
    }
    return
  }
  if (m.k === 'offer') {
    if (link) {
      if (link.cid === m.cid) return
      if (link.alive && link.peerId !== m.from && get().peer?.id !== m.d.u?.id) return
      dropLink(false)
    }
    if (m.d.u) set({ peer: { peerId: m.from, ...m.d.u, canShare: !!m.d.cs } })
    const l = newLink(m.from, m.cid, via)
    l.pc.ondatachannel = (e) => wireDc(l, e.channel)
    try {
      await l.pc.setRemoteDescription({ type: 'offer', sdp: m.d.sdp })
      if (link !== l) return
      l.remoteSet = true
      for (const tx of l.pc.getTransceivers()) {
        tx.direction = 'sendrecv'
        if (tx.receiver.track.kind === 'audio') l.audioTx = tx
        else l.videoTx = tx
      }
      for (const c of l.pendingIce.splice(0)) await l.pc.addIceCandidate(c).catch(() => {})
      await l.pc.setLocalDescription(await l.pc.createAnswer())
      if (link !== l) return
      await sendSig(l, 'answer', { sdp: l.pc.localDescription!.sdp })
    } catch (e) {
      console.error('[session] answering failed', e)
      if (link === l) dropLink(true)
    }
  }
}

function wireDc(l: Link, dc: RTCDataChannel) {
  l.dc = dc
  const up = () => {
    if (link !== l || l.alive) return
    l.alive = true
    failedAttempts = 0
    set({ stuck: false })
    void onLinkUp(l)
  }
  dc.onopen = up
  dc.onclose = () => {
    if (link === l) dropLink(true)
  }
  dc.onmessage = (e) => {
    if (link !== l) return
    let m: Data
    try {
      m = JSON.parse(e.data)
    } catch {
      return
    }
    // One message at a time, in order: several handlers are async.
    l.queue = l.queue.then(() => onData(l, m)).catch((err) => console.error('[session] message failed', m?.t, err))
  }
  if (dc.readyState === 'open') up()
}

function send(m: Data) {
  if (link?.alive && link.dc?.readyState === 'open') link.dc.send(JSON.stringify(m))
}

async function onLinkUp(l: Link) {
  stopHello()
  if (orphanTimer) clearTimeout(orphanTimer)
  orphanTimer = null
  set({ status: 'connected', linkWeak: false })
  void haptic('pop')
  if (camTrack) void l.videoTx?.sender.replaceTrack(camTrack).catch(() => {})
  if (micTrack) void l.audioTx?.sender.replaceTrack(micTrack).catch(() => {})
  const peerUserId = get().peer?.id
  const f = peerUserId ? useStore.getState().friends[peerUserId] : undefined
  const known = f ? await sha256Hex(f.pair) : null
  if (link !== l) return
  const s = get()
  send({
    t: 'hi',
    u: meUser(),
    cs: canShareScreen,
    nonce: l.nonce,
    known,
    mode: s.mode,
    sharing: s.sharing === 'me',
    cam: s.camOn,
    mic: s.micOn,
  })
  syncNative()
}

function dropLink(restart: boolean) {
  const l = link
  if (!l) return
  link = null
  if (!l.alive && restart && ++failedAttempts >= 2) set({ stuck: true })
  if (l.downTimer) clearTimeout(l.downTimer)
  flushSecs()
  try {
    l.pc.onconnectionstatechange = null
    l.pc.ontrack = null
    if (l.dc) l.dc.onclose = null
    l.dc?.close()
    l.pc.close()
  } catch {
    /* already closed */
  }
  viewer?.close()
  viewer = null
  earlyScreenIce = []
  publisher?.closePeer(l.peerId)
  const s = get()
  set({
    remoteScreen: null,
    remoteCam: null,
    remoteAudio: null,
    peerCam: false,
    peerMic: false,
    linkWeak: false,
    turn: null,
    sharing: s.sharing === 'peer' ? 'none' : s.sharing,
  })
  if (restart && unsub) {
    set({ status: 'waiting' })
    startHello()
    // Keep capturing for a minute in case it was just a network blip, then stop on our own.
    if (s.sharing === 'me' && !orphanTimer) orphanTimer = setTimeout(() => void stopShare(), 60000)
  }
  syncNative()
}

function peerLeft() {
  const name = get().peer?.name
  if (name) emit('toast', { emoji: '👋', text: t('toast.left', { name }) })
  if (get().sharing === 'me') void stopShare()
  dropLink(true)
}

// ───────────────────────── messages on the direct link ─────────────────────────

async function onData(l: Link, m: Data) {
  switch (m.t) {
    case 'hi':
      return onHi(l, m)
    case 'st': {
      const id = get().friendId
      if (id && m.s) {
        useStore.getState().patchFriend(id, (f) => mergeStats(statsOf(f), m.s as FriendStats))
        checkAchievements(id)
      }
      return
    }
    case 're':
      emit('reaction', { emoji: String(m.e), mine: false, x: m.x, y: m.y })
      noteReact(String(m.e), false)
      return
    case 'reel':
      return bumpReel()
    case 'mode':
      set({ mode: m.m === 'far' ? 'far' : 'near', farInvite: m.m === 'far' && !get().camOn && !get().micOn })
      if (m.m !== 'far') stopLocalMedia()
      return syncNative()
    case 'media':
      return set({ peerCam: !!m.cam, peerMic: !!m.mic })
    case 'share':
      viewerRetries = 0
      if (m.on) {
        if (get().sharing === 'me') {
          await stopCapture()
          bump((f) => ({ swaps: f.swaps + 1 }))
        }
        set({ sharing: 'peer', turn: null })
      } else if (get().sharing === 'peer') {
        viewer?.close()
        viewer = null
        set({ sharing: 'none', remoteScreen: null })
      }
      return syncNative()
    case 'so': {
      viewer?.close()
      viewerSid = String(m.sid)
      const sid = viewerSid
      const watch = (ms: number) => {
        if (viewerTimer) clearTimeout(viewerTimer)
        viewerTimer = setTimeout(() => {
          if (viewer !== v || v.state === 'connected' || viewerRetries >= 4) return
          viewerRetries++
          send({ t: 'sr', sid })
        }, ms)
      }
      const v = new ScreenViewer(
        (stream) => viewer === v && set({ remoteScreen: stream }),
        (ice) => send({ t: 'si', sid, c: ice }),
        (state) => {
          if (viewer !== v) return
          if (state === 'connected') viewerRetries = 0
          else if (state === 'failed') watch(0)
          else if (state === 'disconnected') watch(4000)
        },
      )
      viewer = v
      for (const e of earlyScreenIce.splice(0)) if (e.sid === sid) void v.addIce(e.c)
      watch(9000)
      set({ sharing: 'peer' })
      const sdp = await v.accept(String(m.sdp))
      if (viewer === v) send({ t: 'sa', sid, sdp })
      return
    }
    case 'sr':
      // The watcher lost the picture (or never got it): send it again on a fresh link.
      if (m.sid === mySid && get().sharing === 'me') await offerScreen()
      return
    case 'sa':
      if (m.sid === mySid) await publisher?.setAnswer(l.peerId, String(m.sdp))
      return
    case 'si':
      if (m.sid === mySid && get().sharing === 'me') await publisher?.addIce(l.peerId, m.c as IceJson)
      else if (m.sid === viewerSid) await viewer?.addIce(m.c as IceJson)
      else {
        // They overtook their offer. Dropping them left the watcher blind to the sharer's real addresses:
        // a call that works with a black screen. Keep them for the offer that follows.
        earlyScreenIce.push({ sid: String(m.sid), c: m.c as IceJson })
        if (earlyScreenIce.length > 40) earlyScreenIce.shift()
      }
      return
    case 'turn':
      if (m.a === 'ask' && get().sharing === 'me') {
        set({ turn: 'asked-by-peer' })
        void haptic('pop')
      } else if (m.a === 'offer') {
        set({ turn: 'offered-to-me' })
        void haptic('pop')
        if (isAndroidApp) void startShare()
      } else if (m.a === 'no') {
        set({ turn: null })
        emit('toast', { emoji: '🙅', text: t('toast.turnNo', { name: get().peer?.name ?? '' }) })
      }
      return
    case 'bye':
      return peerLeft()
  }
}

async function onHi(l: Link, m: Data) {
  const u = m.u as PeerUser
  const store = useStore.getState()
  const me = store.me!
  const existing = store.friends[u.id]
  const myKnown = existing ? await sha256Hex(existing.pair) : null
  // Keep our private room if we both still hold the same secret, otherwise agree on a fresh one.
  const pair =
    existing && m.known && m.known === myKnown
      ? existing.pair
      : await sha256Hex(['pair', ...[l.nonce, String(m.nonce)].sort(), ...[me.id, u.id].sort()].join('|'))
  if (link !== l) return
  const friend: Friend = {
    ...(existing ?? { ...emptyStats(), addedAt: Date.now() }),
    id: u.id,
    name: u.name,
    emoji: u.emoji,
    color: u.color,
    pair,
    lastAt: Date.now(),
  }
  store.upsertFriend(friend)
  void alsoListenOnPair(pair)
  if (!existing) emit('toast', { emoji: '🫶', text: t('toast.friendAdded', { name: u.name }) })

  const s = get()
  let sharing = s.sharing
  if (m.sharing && sharing === 'me') {
    // Both think they are sharing (can happen after a reconnect): the caller side keeps it.
    if (myPeerId > l.peerId) {
      await stopCapture()
      sharing = 'peer'
    }
  } else if (m.sharing) sharing = 'peer'
  const mode: Mode = m.mode === 'far' || s.mode === 'far' ? 'far' : 'near'
  set({
    peer: { peerId: l.peerId, ...u, canShare: !!m.cs },
    friendId: u.id,
    peerCam: !!m.cam,
    peerMic: !!m.mic,
    sharing,
    mode,
    farInvite: mode === 'far' && s.mode !== 'far' && !s.camOn && !s.micOn,
  })
  send({ t: 'st', s: statsOf(friend) })
  if (sharing === 'me') {
    send({ t: 'share', on: true })
    await offerScreen()
  }
  syncNative()
}

// ───────────────────────── screen sharing ─────────────────────────

function ensurePublisher(): ScreenPublisher {
  if (!publisher) {
    publisher = createPublisher()
    publisher.onIce = (peerId, ice) => {
      if (link?.peerId === peerId) send({ t: 'si', sid: mySid, c: ice })
    }
    publisher.onEnded = () => {
      if (get().sharing !== 'me') return
      set({ sharing: 'none' })
      send({ t: 'share', on: false })
      syncNative()
    }
  }
  return publisher
}

async function offerScreen() {
  const l = link
  if (!l?.alive || !publisher) return
  mySid = uid(4)
  const sid = mySid
  try {
    const sdp = await publisher.createOffer(l.peerId)
    if (link === l && mySid === sid) send({ t: 'so', sid, sdp })
  } catch (e) {
    console.error('[session] screen offer failed', e)
  }
}

export async function startShare() {
  const s = get()
  if (!link?.alive || s.shareBusy || s.sharing === 'me' || !canShareScreen) return
  set({ shareBusy: true })
  try {
    await ensurePublisher().start({
      title: t('notif.title'),
      text: t('notif.text', { name: s.peer?.name ?? '' }),
      stopLabel: t('notif.stop'),
      endLabel: t('notif.end'),
      person: s.peer?.name ?? 'Scrolliamo',
    })
    if (!link?.alive) return void (await stopCapture())
    if (get().sharing === 'peer') {
      viewer?.close()
      viewer = null
      bump((f) => ({ swaps: f.swaps + 1 }))
    }
    set({ sharing: 'me', remoteScreen: null, turn: null })
    send({ t: 'share', on: true })
    await offerScreen()
    void haptic('win')
  } catch (e) {
    const msg = String((e as Error)?.message ?? e)
    console.warn('[session] share not started:', msg)
    if (!/denied|cancel|abort|notallowed|permission/i.test(msg + (e as Error)?.name)) {
      emit('toast', { emoji: '😵', text: t('toast.shareFailed') })
    }
  } finally {
    set({ shareBusy: false })
    syncNative()
  }
}

async function stopCapture() {
  const p = publisher
  if (!p) return
  try {
    // Leaving a room (or jumping to another one from an invite link) must never wait forever on the
    // phone's capture machinery.
    await Promise.race([p.stop(), new Promise((r) => setTimeout(r, 2500))])
  } catch {
    /* nothing to stop */
  }
  if (get().sharing === 'me') set({ sharing: 'none' })
}

export async function stopShare() {
  if (get().sharing !== 'me') return
  await stopCapture()
  send({ t: 'share', on: false })
  syncNative()
}

/** Watcher: where the picture is stuck, when it does not show up. */
export const screenHealth = () => viewer?.health() ?? Promise.resolve(null)

/** Viewer: "can I scroll now?" */
export function askTurn() {
  if (get().sharing !== 'peer' || !canShareScreen) return
  send({ t: 'turn', a: 'ask' })
  set({ turn: 'asked-by-me' })
  if (turnTimer) clearTimeout(turnTimer)
  turnTimer = setTimeout(() => get().turn === 'asked-by-me' && set({ turn: null }), 20000)
}

/** Sharer: hand the scroll to the other person (also the answer to their request). */
export function passTurn() {
  set({ turn: null })
  send({ t: 'turn', a: 'offer' })
}

export function declineTurn() {
  set({ turn: null })
  send({ t: 'turn', a: 'no' })
}

export function dismissTurn() {
  set({ turn: null })
}

// ───────────────────────── cam / mic (apart mode) ─────────────────────────

export function setMode(mode: Mode) {
  if (get().mode === mode) return
  set({ mode, farInvite: false })
  send({ t: 'mode', m: mode })
  if (mode === 'near') stopLocalMedia()
  syncNative()
}

const sendMedia = () => send({ t: 'media', cam: get().camOn, mic: get().micOn })

export async function setCam(on: boolean) {
  set({ farInvite: false })
  if (on === get().camOn) return
  if (on) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 480 }, frameRate: { ideal: 24 } },
      })
      camTrack = stream.getVideoTracks()[0]
      set({ localCam: stream, camOn: true })
      const sender = link?.videoTx?.sender
      if (sender) {
        await sender.replaceTrack(camTrack)
        try {
          const p = sender.getParameters()
          p.encodings = p.encodings?.length ? p.encodings : [{}]
          p.encodings[0].maxBitrate = 400_000
          await sender.setParameters(p)
        } catch {
          /* optional tuning */
        }
      }
    } catch (e) {
      console.warn('[session] camera unavailable', e)
      emit('toast', { emoji: '📷', text: t('toast.noCam') })
    }
  } else {
    camTrack?.stop()
    camTrack = null
    set({ localCam: null, camOn: false })
    void link?.videoTx?.sender.replaceTrack(null).catch(() => {})
  }
  sendMedia()
  syncNative()
}

export async function setMic(on: boolean) {
  set({ farInvite: false })
  if (on === get().micOn) return
  if (on) {
    try {
      // Noise suppression stays off on purpose: it would also erase the reel's sound,
      // which reaches the other person through this microphone.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
      })
      micTrack = stream.getAudioTracks()[0]
      set({ micOn: true })
      await link?.audioTx?.sender.replaceTrack(micTrack)
    } catch (e) {
      console.warn('[session] microphone unavailable', e)
      emit('toast', { emoji: '🎙️', text: t('toast.noMic') })
    }
  } else {
    micTrack?.stop()
    micTrack = null
    set({ micOn: false })
    void link?.audioTx?.sender.replaceTrack(null).catch(() => {})
  }
  sendMedia()
  syncNative()
}

export function dismissFarInvite() {
  set({ farInvite: false })
}

function stopLocalMedia() {
  camTrack?.stop()
  micTrack?.stop()
  camTrack = micTrack = null
  void link?.videoTx?.sender.replaceTrack(null).catch(() => {})
  void link?.audioTx?.sender.replaceTrack(null).catch(() => {})
  if (get().camOn || get().micOn) {
    set({ localCam: null, camOn: false, micOn: false })
    sendMedia()
  }
}

// ───────────────────────── native niceties ─────────────────────────

let nativeWired = false
function syncNative() {
  if (!isAndroidApp) return
  if (!nativeWired) {
    nativeWired = true
    void Native.addListener('pip', (e) => set({ pip: e.active }))
  }
  const s = get()
  // While sharing in apart mode, leaving the app shrinks it to a floating window with the other face.
  void Native.setPip({ enabled: s.sharing === 'me' && s.mode === 'far' && !!link?.alive, endLabel: t('notif.end') }).catch(() => {})
  void Native.keepAwake({ on: s.sharing === 'peer' }).catch(() => {})
}

// ───────────────────────── reactions, stats, achievements ─────────────────────────

export function react(emoji: string, x?: number, y?: number) {
  send({ t: 're', e: emoji, x, y })
  emit('reaction', { emoji, mine: true, x, y })
  void haptic('tap')
  noteReact(emoji, true)
}

function noteReact(emoji: string, mine: boolean) {
  if (!link?.alive) return
  bump((f) => ({ reacts: { ...f.reacts, [emoji]: (f.reacts[emoji] ?? 0) + 1 } }))
  const now = Date.now()
  recentReacts = recentReacts.filter((ts) => now - ts < 30000)
  recentReacts.push(now)
  if (recentReacts.length >= 15) award('storm')
  const other = mine ? lastTheirs : lastMine
  if (other && other.e === emoji && now - other.at < 2500 && now - lastSyncAt > 3000) {
    lastSyncAt = now
    set({ syncs: get().syncs + 1 })
    bump((f) => ({ syncs: f.syncs + 1 }))
    emit('sync', { emoji })
    void haptic('win')
  }
  if (mine) lastMine = { e: emoji, at: now }
  else lastTheirs = { e: emoji, at: now }
}

/** Called by the viewer's reel detector. */
export function reelSeen() {
  if (!link?.alive || get().sharing !== 'peer') return
  send({ t: 'reel' })
  bumpReel()
}

function bumpReel() {
  set({ reels: get().reels + 1 })
  bump((f) => ({ reels: f.reels + 1 }))
}

function onTick() {
  const s = get()
  if (!link?.alive || s.sharing === 'none' || !s.friendId) return
  const secs = s.secs + 1
  set({ secs })
  pendingSecs++
  if (secs === 30) {
    // Half a minute together counts as a real session and keeps the streak alive.
    bump((f) => ({ sessions: f.sessions + 1 }))
    if (new Date().getHours() < 5) award('owl')
  }
  if (secs >= 30 && s.mode === 'far' && !farCounted) {
    farCounted = true
    bump((f) => ({ far: f.far + 1 }))
  }
  if (pendingSecs >= 5 || secs === 30) flushSecs()
}

function flushSecs() {
  if (!pendingSecs) return
  const add = pendingSecs
  pendingSecs = 0
  const secs = get().secs
  const today = dayKey()
  bump((f) => ({
    secs: f.secs + add,
    longest: Math.max(f.longest, secs),
    lastAt: Date.now(),
    days: secs >= 30 && !f.days.includes(today) ? [...f.days, today] : f.days,
  }))
}

function bump(fn: (f: Friend) => Partial<Friend>) {
  const id = get().friendId
  if (!id) return
  useStore.getState().patchFriend(id, fn)
  checkAchievements(id)
}

function checkAchievements(friendId: string) {
  const f = useStore.getState().friends[friendId]
  if (!f) return
  const ids = newlyUnlocked(f)
  if (!ids.length) return
  const now = Date.now()
  useStore.getState().patchFriend(friendId, (x) => ({ ach: { ...x.ach, ...Object.fromEntries(ids.map((i) => [i, now])) } }))
  for (const id of ids) emit('achievement', { id, friendId })
}

function award(id: string) {
  const friendId = get().friendId
  const f = friendId ? useStore.getState().friends[friendId] : null
  if (!f || !friendId || f.ach[id]) return
  useStore.getState().patchFriend(friendId, (x) => ({ ach: { ...x.ach, [id]: Date.now() } }))
  emit('achievement', { id, friendId })
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    flushSecs()
    if (link?.alive) send({ t: 'bye' })
  })
}
