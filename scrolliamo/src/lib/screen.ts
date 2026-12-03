// Screen sharing has two sides:
//  - a publisher (the phone being scrolled): native capture in the Android app, getDisplayMedia on desktop
//  - a viewer: a plain receive-only WebRTC connection, works in any browser
import { ICE_SERVERS } from './config'
import { isAndroidApp, Native } from './platform'

export type IceJson = { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }

/** Texts for Android's notification while sharing: what it says and what its buttons are called. */
export type ShareLabels = { title: string; text: string; stopLabel: string; endLabel: string; person: string }

export interface ScreenPublisher {
  /** Asks the user for permission and starts capturing. Rejects if the user says no. */
  start(labels: ShareLabels): Promise<void>
  createOffer(peerId: string): Promise<string>
  setAnswer(peerId: string, sdp: string): Promise<void>
  addIce(peerId: string, ice: IceJson): Promise<void>
  closePeer(peerId: string): void
  stop(): Promise<void>
  onIce: (peerId: string, ice: IceJson) => void
  /** Capture ended on its own (user tapped the system "stop" control). */
  onEnded: () => void
}

const MAX_BITRATE = 3_000_000

class WebPublisher implements ScreenPublisher {
  onIce: (peerId: string, ice: IceJson) => void = () => {}
  onEnded: () => void = () => {}
  private stream: MediaStream | null = null
  private pcs = new Map<string, { pc: RTCPeerConnection; pending: IceJson[]; ready: boolean }>()

  async start() {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30, max: 30 } }, audio: false })
    const track = stream.getVideoTracks()[0]
    track.contentHint = 'motion'
    track.addEventListener('ended', () => {
      if (this.stream === stream) {
        this.stream = null
        this.onEnded()
      }
    })
    this.stream = stream
  }

  async createOffer(peerId: string) {
    if (!this.stream) throw new Error('not sharing')
    this.closePeer(peerId)
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    const entry = { pc, pending: [] as IceJson[], ready: false }
    this.pcs.set(peerId, entry)
    pc.onicecandidate = (e) => e.candidate && this.onIce(peerId, e.candidate.toJSON() as IceJson)
    const sender = pc.addTrack(this.stream.getVideoTracks()[0], this.stream)
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    try {
      const params = sender.getParameters()
      params.encodings = params.encodings?.length ? params.encodings : [{}]
      params.encodings[0].maxBitrate = MAX_BITRATE
      params.encodings[0].maxFramerate = 30
      await sender.setParameters(params)
    } catch {
      /* some browsers reject parameter changes before negotiation; defaults are fine */
    }
    return pc.localDescription!.sdp
  }

  async setAnswer(peerId: string, sdp: string) {
    const entry = this.pcs.get(peerId)
    if (!entry) return
    await entry.pc.setRemoteDescription({ type: 'answer', sdp })
    entry.ready = true
    for (const ice of entry.pending.splice(0)) await entry.pc.addIceCandidate(ice).catch(() => {})
  }

  async addIce(peerId: string, ice: IceJson) {
    const entry = this.pcs.get(peerId)
    if (!entry) return
    if (!entry.ready) entry.pending.push(ice)
    else await entry.pc.addIceCandidate(ice).catch(() => {})
  }

  closePeer(peerId: string) {
    this.pcs.get(peerId)?.pc.close()
    this.pcs.delete(peerId)
  }

  async stop() {
    for (const id of [...this.pcs.keys()]) this.closePeer(id)
    const s = this.stream
    this.stream = null
    s?.getTracks().forEach((t) => t.stop())
  }
}

class NativePublisher implements ScreenPublisher {
  onIce: (peerId: string, ice: IceJson) => void = () => {}
  onEnded: () => void = () => {}
  private wired = false

  private async wire() {
    if (this.wired) return
    this.wired = true
    await Native.addListener('ice', (e) =>
      this.onIce(e.peerId, { candidate: e.candidate, sdpMid: e.sdpMid, sdpMLineIndex: e.sdpMLineIndex }),
    )
    await Native.addListener('stopped', () => this.onEnded())
  }

  async start(labels: ShareLabels) {
    await this.wire()
    await Native.start({
      iceServers: ICE_SERVERS.map((s) => ({
        urls: Array.isArray(s.urls) ? s.urls : [s.urls],
        username: s.username,
        credential: s.credential as string | undefined,
      })),
      maxSide: 720,
      fps: 30,
      maxBitrate: MAX_BITRATE,
      ...labels,
    })
  }
  async createOffer(peerId: string) {
    return (await Native.createOffer({ peerId })).sdp
  }
  async setAnswer(peerId: string, sdp: string) {
    await Native.setAnswer({ peerId, sdp })
  }
  async addIce(peerId: string, ice: IceJson) {
    await Native.addIceCandidate({
      peerId,
      candidate: ice.candidate,
      sdpMid: ice.sdpMid,
      sdpMLineIndex: ice.sdpMLineIndex ?? 0,
    })
  }
  closePeer(peerId: string) {
    void Native.closePeer({ peerId }).catch(() => {})
  }
  async stop() {
    await Native.stop()
  }
}

export const createPublisher = (): ScreenPublisher => (isAndroidApp ? new NativePublisher() : new WebPublisher())

/** Receive side: turns a screen offer into a live MediaStream. */
export class ScreenViewer {
  private pc: RTCPeerConnection
  private pending: IceJson[] = []
  private ready = false
  constructor(
    private onStream: (stream: MediaStream) => void,
    onIce: (ice: IceJson) => void,
    private onState: (state: RTCPeerConnectionState) => void,
  ) {
    this.pc = new RTCPeerConnection({ iceServers: ICE_SERVERS })
    this.pc.onicecandidate = (e) => e.candidate && onIce(e.candidate.toJSON() as IceJson)
    this.pc.ontrack = (e) => {
      try {
        // Show frames as soon as they arrive: for scrolling together, low delay beats smoothness.
        const r = e.receiver as RTCRtpReceiver & { playoutDelayHint?: number; jitterBufferTarget?: number }
        r.playoutDelayHint = 0
        r.jitterBufferTarget = 0
      } catch {
        /* optional tuning */
      }
      this.onStream(e.streams[0] ?? new MediaStream([e.track]))
    }
    this.pc.onconnectionstatechange = () => this.onState(this.pc.connectionState)
  }

  async accept(sdp: string): Promise<string> {
    await this.pc.setRemoteDescription({ type: 'offer', sdp })
    this.ready = true
    for (const ice of this.pending.splice(0)) await this.pc.addIceCandidate(ice).catch(() => {})
    const answer = await this.pc.createAnswer()
    await this.pc.setLocalDescription(answer)
    return this.pc.localDescription!.sdp
  }

  async addIce(ice: IceJson) {
    if (!this.ready) this.pending.push(ice)
    else await this.pc.addIceCandidate(ice).catch(() => {})
  }

  get state(): RTCPeerConnectionState {
    return this.pc.connectionState
  }

  /** Where the picture is stuck, if it is: no link, no data, or data that cannot be shown. */
  async health(): Promise<{ state: string; kb: number; frames: number; codec: string }> {
    const out = { state: this.pc.connectionState as string, kb: 0, frames: 0, codec: '' }
    try {
      const stats = await this.pc.getStats()
      stats.forEach((r) => {
        if (r.type !== 'inbound-rtp' || r.kind !== 'video') return
        out.kb = Math.round((r.bytesReceived ?? 0) / 1024)
        out.frames = r.framesDecoded ?? 0
        const c = r.codecId ? stats.get(r.codecId) : null
        out.codec = String(c?.mimeType ?? '').replace('video/', '')
      })
    } catch {
      /* stats are only used to explain a problem */
    }
    return out
  }

  close() {
    this.pc.ontrack = null
    this.pc.onconnectionstatechange = null
    this.pc.close()
  }
}
