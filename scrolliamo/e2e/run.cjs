// End-to-end test: two simulated phones (A and B) go through the whole product.
// Usage: npm run build && node e2e/run.cjs            (local relay)
//        REAL_RELAYS=1 node e2e/run.cjs               (public relays, needs open internet)
const { chromium } = require('playwright')
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const startBroker = require('./broker.cjs')
const fakeScreen = require('./fake-screen.cjs')

const OUT = path.join(__dirname, 'out')
fs.mkdirSync(OUT, { recursive: true })
const REAL = !!process.env.REAL_RELAYS
const BASE = 'http://localhost:4173/'
const query = (hash = '') =>
  `${BASE}?e2e=true${REAL ? '' : '&brokers=' + encodeURIComponent(JSON.stringify(['ws://localhost:1884']))}${hash}`

const results = []
const ONLY = process.env.ONLY // run just the (self-contained) steps whose name holds this text
async function step(name, fn) {
  if (ONLY && !name.includes(ONLY)) return
  const t0 = Date.now()
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`  ok   ${name} (${Date.now() - t0}ms)`)
  } catch (e) {
    results.push({ name, ok: false, err: String(e.message || e).split('\n')[0] })
    console.log(`  FAIL ${name}: ${String(e.message || e).split('\n').slice(0, 3).join(' | ')}`)
  }
}
const state = (page) => page.evaluate(() => {
  const s = window.__scrl.useSession.getState()
  return { status: s.status, sharing: s.sharing, mode: s.mode, secs: s.secs, reels: s.reels, syncs: s.syncs, peer: s.peer && s.peer.name, turn: s.turn, camOn: s.camOn, micOn: s.micOn, peerCam: s.peerCam, peerMic: s.peerMic, friendId: s.friendId, hasScreen: !!s.remoteScreen, hasCam: !!s.remoteCam }
})
const friends = (page) => page.evaluate(() => Object.values(window.__scrl.useStore.getState().friends))
const until = async (fn, what, ms = 15000) => {
  const t0 = Date.now()
  let last
  while (Date.now() - t0 < ms) {
    try {
      last = await fn()
      if (last) return last
    } catch (e) {
      last = e.message
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`timeout waiting for ${what} (last: ${JSON.stringify(last)})`)
}
const playing = (page, sel) =>
  page.evaluate(async (sel) => {
    const v = document.querySelector(sel)
    if (!v || !v.videoWidth) return false
    const t = v.currentTime
    await new Promise((r) => setTimeout(r, 400))
    return v.currentTime > t ? `${v.videoWidth}x${v.videoHeight}` : false
  }, sel)
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png') })
// The viewer hides its controls after a few seconds; bring them back if needed.
const showChrome = async (page) => {
  await page.waitForTimeout(600)
  if (!(await page.$('.chrome'))) {
    await page.mouse.click(200, 300)
    await page.waitForSelector('.chrome')
    await page.waitForTimeout(350)
  }
}

;(async () => {
  const broker = REAL ? null : await startBroker(1884)
  console.log('relay ready')
  const preview = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { cwd: path.join(__dirname, '..'), stdio: 'ignore' })
  await until(() => fetch(BASE).then((r) => r.ok).catch(() => false), 'preview server', 20000)

  console.log('app served')
  const browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  })
  const mk = async (label, locale) => {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 892 }, deviceScaleFactor: 1, locale, permissions: ['camera', 'microphone'] })
    await ctx.addInitScript(fakeScreen)
    // Keep every connection reachable, so a test can break one on purpose.
    await ctx.addInitScript(() => {
      const Real = window.RTCPeerConnection
      window.__pcs = []
      window.RTCPeerConnection = function (cfg) {
        const pc = new Real(cfg)
        window.__pcs.push(pc)
        return pc
      }
      window.RTCPeerConnection.prototype = Real.prototype
    })
    const page = await ctx.newPage()
    page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning' || process.env.VERBOSE) && console.log(`    [${label}] ${m.type()}: ${m.text()}`))
    page.on('pageerror', (e) => console.log(`    [${label}] PAGEERROR: ${e.message}`))
    return { ctx, page }
  }
  const A = await mk('A', 'it-IT')
  const B = await mk('B', 'en-US')
  const a = A.page
  const b = B.page
  let code = ''

  console.log('Onboarding and invite')
  await step('A: onboarding shows, pick a profile', async () => {
    await a.goto(query())
    await a.waitForSelector('#ob-go')
    await a.fill('#name', 'Ema')
    await shot(a, '01-onboarding')
    await a.click('#ob-go')
    await a.waitForSelector('#home')
    await a.waitForTimeout(600)
    await shot(a, '02-home-empty')
  })
  await step('A: invite creates a room with a code', async () => {
    await a.click('#invite')
    await a.waitForSelector('#code')
    code = await a.getAttribute('#code', 'data-code')
    if (!/^[A-Z2-9]{6}$/.test(code)) throw new Error('bad code ' + code)
    await a.waitForTimeout(700)
    await shot(a, '03-waiting-room')
  })
  let bName = ''
  await step('B: opens the invite link (the same one the QR holds) and lands straight in the room, no sign-up', async () => {
    await b.goto(query('#/j/' + code))
    await b.waitForSelector('#session')
    if (await b.$('#ob-go')) throw new Error('a sign-up screen got in the way')
    bName = await b.evaluate(() => window.__scrl.useStore.getState().me.name)
    if (!bName) throw new Error('no name was given to the newcomer')
    await b.waitForTimeout(500)
    await shot(b, '04-joined-by-link')
  })
  await step('A and B connect directly', async () => {
    await until(async () => (await state(a)).status === 'connected' && (await state(b)).status === 'connected', 'both connected', 25000)
    const sa = await state(a)
    const sb = await state(b)
    if (sa.peer !== bName || sb.peer !== 'Ema') throw new Error(`names: ${sa.peer}/${sb.peer}`)
    // Pop-up messages are on screen right now: none may sit on the red End button.
    await b.evaluate(() => window.__scrl.emit('toast', { emoji: '👀', text: 'Just checking' }))
    await b.waitForSelector('.toast')
    await b.waitForTimeout(600)
    const over = await b.evaluate(() => {
      const q = document.querySelector('#end').getBoundingClientRect()
      return [...document.querySelectorAll('.trophy, .toast')].map((el) => el.getBoundingClientRect()).filter((r) => r.top < q.bottom && r.bottom > q.top && r.left < q.right && r.right > q.left).length
    })
    await shot(b, '04b-end-stays-free')
    if (over) throw new Error(`${over} popup(s) cover the End button`)
    await a.waitForTimeout(400)
    await shot(a, '05-together')
  })
  await step('both saved each other as friends with the same private key', async () => {
    const fa = await until(async () => (await friends(a))[0], 'friend on A')
    const fb = await until(async () => (await friends(b))[0], 'friend on B')
    if (fa.pair !== fb.pair || fa.pair.length !== 64) throw new Error('pair mismatch')
  })

  console.log('Together mode: screen sharing')
  await step('A shares the screen, B sees live video', async () => {
    await a.click('#share')
    await until(async () => (await state(a)).sharing === 'me', 'A sharing')
    await until(async () => (await state(b)).sharing === 'peer', 'B viewing')
    const dims = await until(() => playing(b, '#screen-video'), 'video playing on B', 20000)
    console.log('       video on B:', dims)
    await a.waitForTimeout(500)
    await shot(a, '06-sharing')
    await shot(b, '07-viewing')
  })
  await step('reactions fly on both phones', async () => {
    await b.click('#rbar [data-emoji="😂"]')
    await until(() => a.evaluate(() => document.querySelectorAll('.fx .p').length > 0), 'emoji on A')
    await a.click('#rbar [data-emoji="🔥"]')
    await until(() => b.evaluate(() => document.querySelectorAll('.fx .p').length > 0), 'emoji on B')
  })
  await step('same emoji at the same time = sync moment', async () => {
    await a.waitForTimeout(3200)
    await a.click('#rbar [data-emoji="❤️"]')
    await b.click('#rbar [data-emoji="❤️"]')
    await until(async () => (await state(a)).syncs === 1 && (await state(b)).syncs === 1, 'sync on both')
    await b.waitForTimeout(350)
    await shot(b, '08-sync')
    await until(() => b.evaluate(() => !!document.querySelector('.trophy[data-ach="sync1"]')), 'sync trophy toast')
    await shot(b, '09-trophy')
  })
  await step('double tap on the video sends a heart', async () => {
    const before = (await friends(a))[0].reacts['❤️'] || 0
    await b.mouse.dblclick(200, 400)
    await until(async () => ((await friends(a))[0].reacts['❤️'] || 0) > before, 'heart counted on A')
  })
  await step('reels are counted on both phones', async () => {
    await until(async () => (await state(b)).reels >= 2 && (await state(a)).reels >= 2, 'reels >= 2', 15000)
    const real = await a.evaluate(() => window.__fakeReel())
    const sb = await state(b)
    console.log(`       detected ${sb.reels} of ~${real - 1} swipes`)
    if (sb.reels > real + 1) throw new Error(`over-counting: ${sb.reels} vs ${real}`)
  })

  console.log('Passing the scroll')
  await step('B asks for the scroll, A passes it, B becomes the sharer', async () => {
    await showChrome(b)
    await b.click('#my-turn')
    await a.waitForSelector('#b-asked')
    await shot(a, '10-turn-request')
    await a.click('#turn-yes')
    await b.waitForSelector('#b-offered')
    await b.click('#turn-start')
    await until(async () => (await state(b)).sharing === 'me' && (await state(a)).sharing === 'peer', 'roles swapped')
    await until(() => playing(a, '#screen-video'), 'video playing on A', 20000)
    const f = (await friends(a))[0]
    if (f.swaps < 1) throw new Error('swap not counted')
  })

  console.log('Apart mode: camera and microphone')
  await step('A switches to Apart, B is invited and accepts', async () => {
    await showChrome(a)
    await a.click('#mode-toggle')
    await a.click('#mic')
    await a.click('#cam')
    await b.waitForSelector('#b-far')
    // A trophy lands at this very moment: it must sit below the question, never on top of it.
    await b.evaluate(() => {
      window.__scrl.emit('achievement', { id: 'owl' })
      window.__scrl.emit('toast', { emoji: '👀', text: 'Just checking' })
    })
    await b.waitForSelector('.trophy[data-ach="owl"]', { timeout: 4000 })
    await b.waitForTimeout(900)
    const over = await b.evaluate(() => {
      const q = document.querySelector('#b-far').getBoundingClientRect()
      return [...document.querySelectorAll('.trophy, .toast')].map((el) => el.getBoundingClientRect()).filter((r) => r.top < q.bottom && r.bottom > q.top).length
    })
    await shot(b, '11-apart-invite')
    if (over) throw new Error(`${over} popup(s) cover the camera question`)
    await b.click('#far-yes')
    await until(async () => {
      const [sa, sb] = [await state(a), await state(b)]
      return sa.camOn && sa.micOn && sb.camOn && sb.micOn && sa.peerCam && sb.peerCam && sa.peerMic && sb.peerMic
    }, 'cam+mic on both')
  })
  await step('faces are live on both phones', async () => {
    await until(() => playing(a, '#peer-cam video'), 'B face on A', 15000)
    await until(() => playing(b, '#peer-cam video'), 'A face on B', 15000)
    await until(() => playing(a, '#my-cam video'), 'own face on A')
    await a.waitForTimeout(500)
    await shot(a, '12-apart-viewing')
    await shot(b, '13-apart-sharing')
  })
  await step('voice is flowing in both directions', async () => {
    const level = (page) =>
      page.evaluate(async () => {
        const stream = window.__scrl.useSession.getState().remoteAudio
        if (!stream) return 0
        const ctx = new AudioContext()
        const an = ctx.createAnalyser()
        ctx.createMediaStreamSource(stream).connect(an)
        const buf = new Uint8Array(an.fftSize)
        let peak = 0
        for (let i = 0; i < 12; i++) {
          await new Promise((r) => setTimeout(r, 100))
          an.getByteTimeDomainData(buf)
          for (const v of buf) peak = Math.max(peak, Math.abs(v - 128))
        }
        await ctx.close()
        return peak
      })
    await until(async () => (await level(a)) > 2, 'audio from B on A', 12000)
    await until(async () => (await level(b)) > 2, 'audio from A on B', 12000)
  })

  console.log('Stats, streak and trophies')
  await step('the floating window (Android, while in another app) shows the friend and your own face', async () => {
    // At this point B is the one sharing, with the camera on. The real window is made by Android;
    // here the same view is drawn in a window of that shape.
    await b.setViewportSize({ width: 270, height: 360 })
    await b.evaluate(() => window.__scrl.useSession.setState({ pip: true }))
    await until(() => playing(b, '#pip video.them'), 'friend in the floating window', 10000)
    await until(() => playing(b, '#pip-me video'), 'own face in the floating window', 10000)
    await b.waitForTimeout(300)
    await shot(b, '13b-floating-window')
    await b.evaluate(() => window.__scrl.useSession.setState({ pip: false }))
    await b.setViewportSize({ width: 412, height: 892 })
  })
  await step('30 seconds together counts as a session and starts the streak', async () => {
    await until(async () => (await state(a)).secs >= 31, '31s of scrolling', 45000)
    const today = await a.evaluate(() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` })
    for (const page of [a, b]) {
      const f = await until(async () => { const x = (await friends(page))[0]; return x.sessions === 1 && x.days.includes(today) && x.ach.first && x.far === 1 ? x : null }, 'session recorded')
      if (f.secs < 25) throw new Error('seconds not saved: ' + f.secs)
    }
  })
  await step('back to Together turns cameras off', async () => {
    await showChrome(a)
    await a.click('#mode-toggle')
    await until(async () => { const [sa, sb] = [await state(a), await state(b)]; return sa.mode === 'near' && sb.mode === 'near' && !sa.camOn && !sb.camOn && !sb.micOn }, 'cams off')
  })

  console.log('Leaving, friends list, coming back')
  await step('B stops and leaves, A goes back to waiting', async () => {
    await b.click('#stop')
    await until(async () => (await state(a)).sharing === 'none', 'A sees share stopped')
    await b.waitForTimeout(400)
    await shot(b, '13c-end-button')
    await b.click('#end') // one tap on the red button, no question asked
    await b.waitForSelector('#home')
    await until(async () => (await state(a)).status === 'waiting', 'A waiting')
    await b.waitForTimeout(700)
    await shot(b, '14-home-friend')
  })
  await step('A stayed in the room opened with the code: B sees "waiting for you" and one tap brings B back', async () => {
    await b.waitForSelector('.friend.waiting', { timeout: 15000 })
    await b.click('[data-friend]', { force: true })
    await until(async () => (await state(a)).status === 'connected' && (await state(b)).status === 'connected', 'back together', 25000)
    await b.click('#end')
    await b.waitForSelector('#home')
    await until(async () => (await state(a)).status === 'waiting', 'A waiting again')
    await a.click('#close')
    await a.waitForSelector('#home')
    await b.waitForSelector('.friend:not(.waiting)', { timeout: 15000 })
  })
  await step('friend stats sheet shows streak and trophies', async () => {
    await b.click('[data-friend] .icon-btn')
    await b.waitForSelector('.stat.hero')
    await b.waitForTimeout(900)
    await shot(b, '15-friend-stats')
    const streak = await b.evaluate(() => document.querySelector('.stat.hero b').textContent.trim())
    if (streak !== '1') throw new Error('streak shown: ' + streak)
    await b.mouse.click(200, 40)
    await b.waitForTimeout(500)
  })
  await step('A waits in the private room, B sees "waiting for you" on home', async () => {
    await a.click('[data-friend]')
    await b.waitForSelector('.friend.waiting', { timeout: 15000 })
    await b.waitForTimeout(500)
    await shot(b, '16-home-waiting')
  })
  await step('one tap on the friend reconnects, streak and stats survive', async () => {
    await b.click('[data-friend]', { force: true }) // the card pulses, so it never counts as "still"
    await until(async () => (await state(a)).status === 'connected' && (await state(b)).status === 'connected', 'reconnected in private room', 25000)
    const fa = (await friends(a))[0]
    const fb = (await friends(b))[0]
    if (fa.pair !== fb.pair) throw new Error('pair changed')
    if (fa.reels !== fb.reels || fa.syncs !== fb.syncs) throw new Error(`stats diverged: ${fa.reels}/${fb.reels} ${fa.syncs}/${fb.syncs}`)
  })
  let b2
  await step('B drops without warning mid-session, comes back, and the video resumes by itself', async () => {
    await a.click('#share')
    await until(() => playing(b, '#screen-video'), 'video before the drop', 20000)
    // Go away with no goodbye (messages muted first): like a phone losing signal.
    await b.evaluate(() => {
      RTCDataChannel.prototype.send = () => {}
      WebSocket.prototype.send = () => {}
    })
    await b.close()
    b2 = await B.ctx.newPage()
    await b2.goto(query())
    await b2.waitForSelector('#home')
    await until(async () => (await state(a)).status === 'waiting' && (await state(a)).sharing === 'me', 'A noticed the drop and kept sharing', 45000)
    await b2.waitForSelector('.friend.waiting', { timeout: 15000 })
    await b2.click('[data-friend]', { force: true })
    await until(async () => (await state(b2)).sharing === 'peer', 'B viewing again', 25000)
    await until(() => playing(b2, '#screen-video'), 'video after coming back', 20000)
  })
  await step('only the picture link breaks (chat still up): the watcher asks again and the picture comes back', async () => {
    const before = await a.evaluate(() => {
      const pcs = window.__pcs
      pcs[pcs.length - 1].close() // the newest connection on the sharer is the one carrying the screen
      return pcs.length
    })
    await until(() => a.evaluate((n) => window.__pcs.length > n, before), 'the sharer sending the picture again', 40000)
    await until(() => playing(b2, '#screen-video'), 'picture back on the watcher', 20000)
    if ((await state(a)).status !== 'connected' || (await state(b2)).status !== 'connected') throw new Error('the chat link should never have dropped')
  })
  await step('two phones on networks that block direct links get a clear hint instead of spinning forever', async () => {
    // Force "no usable path" on both sides.
    const blocked = () => {
      const Real = window.RTCPeerConnection
      window.RTCPeerConnection = function (cfg) {
        return new Real({ ...cfg, iceServers: [], iceTransportPolicy: 'relay' })
      }
      window.RTCPeerConnection.prototype = Real.prototype
    }
    const X = await mk('X', 'en-US')
    const Y = await mk('Y', 'en-US')
    await X.ctx.addInitScript(blocked)
    await Y.ctx.addInitScript(blocked)
    await X.page.goto(query())
    await X.page.click('#ob-go')
    await X.page.click('#invite')
    const code = await X.page.getAttribute('#code', 'data-code')
    await Y.page.goto(query(`#/j/${code}`))
    await X.page.waitForSelector('#stuck', { timeout: 60000 })
    await Y.page.waitForSelector('#stuck', { timeout: 20000 })
    await X.page.waitForTimeout(500)
    await shot(Y.page, '17-stuck')
    await X.ctx.close()
    await Y.ctx.close()
  })
  await step('the picture cannot get through (only that link is blocked): the watcher is told why and can hang up', async () => {
    const P = await mk('P', 'en-US')
    const Q = await mk('Q', 'en-US')
    // On the watcher, every connection after the first (the call itself) is made unusable.
    await Q.ctx.addInitScript(() => {
      const Spy = window.RTCPeerConnection
      let n = 0
      window.RTCPeerConnection = function (cfg) {
        return new Spy(n++ === 0 ? cfg : { ...cfg, iceServers: [], iceTransportPolicy: 'relay' })
      }
      window.RTCPeerConnection.prototype = Spy.prototype
    })
    await P.page.goto(query())
    await P.page.click('#ob-go')
    await P.page.click('#invite')
    const code = await P.page.getAttribute('#code', 'data-code')
    await Q.page.goto(query(`#/j/${code}`))
    await until(async () => (await state(P.page)).status === 'connected' && (await state(Q.page)).status === 'connected', 'P and Q connected', 25000)
    await P.page.click('#share')
    await Q.page.waitForSelector('#viewing')
    const seen = () =>
      Q.page.evaluate(async () => ({
        viewing: !!document.querySelector('#viewing'),
        slow: document.querySelector('#no-picture')?.getAttribute('data-slow') ?? 'gone',
        health: await window.__scrl.session.screenHealth(),
        sharing: window.__scrl.useSession.getState().sharing,
        status: window.__scrl.useSession.getState().status,
        video: (() => {
          const v = document.querySelector('#screen-video')
          return v ? `${v.videoWidth}x${v.videoHeight} paused=${v.paused} ready=${v.readyState}` : 'none'
        })(),
      }))
    await Q.page.waitForSelector('#tap-play', { timeout: 8000 }).catch(async (e) => {
      throw new Error(`${e.message.split('\n')[0]} | ${JSON.stringify(await seen())}`)
    })
    await Q.page.waitForSelector('#why', { timeout: 20000 }).catch(async (e) => {
      throw new Error(`${e.message.split('\n')[0]} | ${JSON.stringify(await seen())}`)
    })
    await Q.page.waitForTimeout(400)
    await shot(Q.page, '18-no-picture')
    if ((await state(Q.page)).status !== 'connected') throw new Error('the call itself should still be up')
    await Q.page.click('#end')
    await Q.page.waitForSelector('#home')
    await until(async () => (await state(P.page)).status === 'waiting', 'P sees Q left')
    await P.ctx.close()
    await Q.ctx.close()
  })
  await step('the sharer sends its addresses before its video offer (as the Android app does): the picture still arrives', async () => {
    const P = await mk('P', 'en-US')
    const Q = await mk('Q', 'en-US')
    // The sharer behaves like the phone app: addresses first, offer a moment later,
    // and (like the app with a browser that hides its addresses) it cannot use what the watcher sends back.
    await P.ctx.addInitScript(() => {
      const Spy = window.RTCPeerConnection
      let n = 0
      window.RTCPeerConnection = function (cfg) {
        const pc = new Spy(cfg)
        if (n++ > 0) pc.addIceCandidate = () => Promise.resolve()
        return pc
      }
      window.RTCPeerConnection.prototype = Spy.prototype
      const send = RTCDataChannel.prototype.send
      RTCDataChannel.prototype.send = function (data) {
        if (typeof data === 'string' && data.startsWith('{"t":"so"')) setTimeout(() => send.call(this, data), 700)
        else send.call(this, data)
      }
    })
    await P.page.goto(query())
    await P.page.click('#ob-go')
    await P.page.click('#invite')
    const code = await P.page.getAttribute('#code', 'data-code')
    await Q.page.goto(query(`#/j/${code}`))
    await until(async () => (await state(P.page)).status === 'connected' && (await state(Q.page)).status === 'connected', 'P and Q connected', 25000)
    await P.page.click('#share')
    await Q.page.waitForSelector('#viewing')
    await until(
      () =>
        Q.page.evaluate(() => {
          const v = document.querySelector('#screen-video')
          return !!v && v.videoWidth >= 16 && !v.paused && !document.querySelector('#no-picture')
        }),
      'the picture on the watcher',
      8000,
    ).catch(async (e) => {
      throw new Error(`${e.message} | ${JSON.stringify(await Q.page.evaluate(() => window.__scrl.session.screenHealth()))}`)
    })
    await P.ctx.close()
    await Q.ctx.close()
  })
  await step('Android browser: the link goes straight into the room, and "Open in the app" carries the room code', async () => {
    const H = await mk('H', 'en-US')
    const ctx = await browser.newContext({
      viewport: { width: 412, height: 892 },
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    })
    const g = await ctx.newPage()
    const said = []
    g.on('console', (m) => said.push(m.text()))
    g.on('requestfailed', (r) => said.push(r.url()))
    g.on('request', (r) => said.push(r.url()))
    await H.page.goto(query())
    await H.page.click('#ob-go')
    await H.page.click('#invite')
    const code = await H.page.getAttribute('#code', 'data-code')
    await g.goto(query(`#/j/${code}`))
    await g.waitForSelector('#session')
    if (await g.$('#landing')) throw new Error('a page asking about the app got in the way')
    await until(async () => (await state(H.page)).status === 'connected' && (await state(g)).status === 'connected', 'host and Android browser connected', 25000)
    await g.waitForSelector('#open-app')
    await g.waitForTimeout(400)
    await shot(g, '19-android-browser')
    // The address handed to Android: the app, the room code, and the way back to this very room if the app is missing.
    const link = await g.evaluate((c) => window.__scrl.appLink(c), code)
    const back = decodeURIComponent((link.match(/S\.browser_fallback_url=([^;]+)/) || [])[1] || '')
    if (!link.startsWith(`intent://j/${code}#Intent;scheme=scrolliamo;package=app.scrolliamo;`)) throw new Error('app address: ' + link)
    if (!back.endsWith(`?noapp=1#/j/${code}`)) throw new Error('way back lost the room: ' + back)
    await g.click('#open-app')
    // The browser gives up its seat first, then asks Android for the app.
    await until(async () => (await state(H.page)).status === 'waiting', 'the browser left the room for the app', 15000)
    await until(() => said.some((x) => x.includes(`intent://j/${code}`)), 'the jump to the app', 8000)
    await ctx.close()
    await H.ctx.close()
  })
  await step('a third person cannot enter a full room', async () => {
    const C = await mk('C', 'en-US')
    const fa = (await friends(a))[0]
    await C.page.goto(query())
    await C.page.click('#ob-go')
    // Forge a join attempt on the same private room.
    await C.page.evaluate((pair) => {
      const { useStore, session } = window.__scrl
      useStore.getState().upsertFriend({ id: 'x', name: 'X', emoji: '👻', color: 0, pair, addedAt: 0, lastAt: 0, days: [], secs: 0, reels: 0, sessions: 0, reacts: {}, syncs: 0, swaps: 0, far: 0, longest: 0, ach: {} })
      void session.join({ kind: 'friend', friendId: 'x' })
    }, fa.pair)
    await until(async () => (await state(C.page)).status === 'full', 'C told the room is full')
    if ((await state(a)).status !== 'connected') throw new Error('A was disturbed')
    await C.ctx.close()
  })

  await browser.close()
  preview.kill()
  if (broker) await broker.close()
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(2)
})
