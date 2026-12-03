// iPhone check: a friend opens the invite link in Safari's engine (WebKit) and watches.
// The host is a normal Chromium page sharing a fake "reels feed".
// Linux WebKit is not exactly iPhone Safari, but it catches code that Safari cannot run.
const { chromium, webkit, devices } = require('playwright')
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const startBroker = require('./broker.cjs')
const fakeScreen = require('./fake-screen.cjs')

const OUT = path.join(__dirname, 'out')
fs.mkdirSync(OUT, { recursive: true })
const BASE = 'http://localhost:4173/'
const query = (hash = '') => `${BASE}?e2e=true&brokers=${encodeURIComponent(JSON.stringify(['ws://localhost:1884']))}${hash}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, what, ms = 20000) => {
  const t0 = Date.now()
  let last
  while (Date.now() - t0 < ms) {
    try {
      last = await fn()
      if (last) return last
    } catch (e) {
      last = e.message
    }
    await sleep(250)
  }
  throw new Error(`timeout waiting for ${what} (last: ${JSON.stringify(last)})`)
}
const state = (page) => page.evaluate(() => {
  const s = window.__scrl.useSession.getState()
  return { status: s.status, sharing: s.sharing }
})
// Keeps every peer connection of a page reachable, so a failure can say exactly where it got stuck.
const spy = () => {
  const Real = window.RTCPeerConnection
  if (!Real) return
  window.__pcs = []
  window.RTCPeerConnection = function (cfg) {
    const pc = new Real(cfg)
    const info = { pc, local: [], remote: [] }
    const kind = (c) => (c ? `${(c.match(/ typ (\w+)/) || [])[1] || '?'}${/\.local /.test(c) ? '(hidden name)' : ''}` : 'end')
    pc.addEventListener('icecandidate', (e) => info.local.push(kind(e.candidate && e.candidate.candidate)))
    const add = pc.addIceCandidate.bind(pc)
    pc.addIceCandidate = (c) => {
      info.remote.push(kind(c && c.candidate))
      return add(c)
    }
    window.__pcs.push(info)
    return pc
  }
  window.RTCPeerConnection.prototype = Real.prototype
  Object.assign(window.RTCPeerConnection, { generateCertificate: Real.generateCertificate })
}
const links = (page) =>
  page
    .evaluate(() =>
      (window.__pcs || []).map((i) => ({
        conn: i.pc.connectionState,
        ice: i.pc.iceConnectionState,
        gather: i.pc.iceGatheringState,
        sig: i.pc.signalingState,
        local: i.local.join(','),
        remote: i.remote.join(','),
      })),
    )
    .catch((e) => String(e.message))
const results = []
let stop = false
async function step(name, fn) {
  if (stop) return void results.push({ name, ok: false })
  const t0 = Date.now()
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`  ok   ${name} (${Date.now() - t0}ms)`)
  } catch (e) {
    results.push({ name, ok: false })
    stop = true
    console.log(`  FAIL ${name}: ${String(e.message || e).split('\n').slice(0, 6).join(' | ')}`)
  }
}

;(async () => {
  const broker = await startBroker(1884)
  const preview = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { cwd: path.join(__dirname, '..'), stdio: 'ignore' })
  await until(() => fetch(BASE).then((r) => r.ok).catch(() => false), 'preview server', 20000)

  // Desktop Chrome hides its local address behind a name that only works with a name service on the
  // network. Android does not do that, and the host here stands for an Android phone.
  const cr = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  })
  const hostCtx = await cr.newContext({ viewport: { width: 412, height: 892 } })
  await hostCtx.addInitScript(fakeScreen)
  await hostCtx.addInitScript(spy)
  const host = await hostCtx.newPage()

  // ENGINE=chromium only exists to try this script where Safari's engine is not installed.
  const wk = await (process.env.ENGINE === 'chromium' ? chromium : webkit).launch()
  const phoneCtx = await wk.newContext({ ...devices['iPhone 14'] })
  await phoneCtx.addInitScript(spy)
  const phone = await phoneCtx.newPage()
  const errors = []
  phone.on('pageerror', (e) => errors.push(e.message))
  phone.on('console', (m) => m.type() === 'error' && console.log(`    [iphone] ${m.text()}`))

  let code
  await step('host creates a room', async () => {
    await host.goto(query())
    await host.click('#ob-go')
    await host.click('#invite')
    code = await host.getAttribute('#code', 'data-code')
  })
  await step('iPhone opens the invite link: the app starts without errors', async () => {
    await phone.goto(query(`#/j/${code}`))
    await phone.waitForSelector('#ob-go', { timeout: 20000 })
    console.log('       engine:', await phone.evaluate(() => navigator.userAgent))
    console.log('       can talk directly (WebRTC):', await phone.evaluate(() => typeof RTCPeerConnection !== 'undefined'))
    await phone.waitForTimeout(500)
    await phone.screenshot({ path: path.join(OUT, 's01-iphone-onboarding.png') })
    if (errors.length) throw new Error('page errors: ' + errors.join(' / '))
    await phone.fill('#name', 'iPhone')
    await phone.click('#ob-go')
    await phone.waitForSelector('#lobby', { timeout: 15000 })
  })
  await step('iPhone and host connect', async () => {
    try {
      await until(async () => (await state(host)).status === 'connected' && (await state(phone)).status === 'connected', 'connected', 40000)
    } catch (e) {
      console.log('       host  :', JSON.stringify(await state(host)), JSON.stringify(await links(host)))
      console.log('       iphone:', JSON.stringify(await state(phone)), JSON.stringify(await links(phone)))
      await phone.screenshot({ path: path.join(OUT, 's09-iphone-not-connected.png') }).catch(() => {})
      throw e
    }
    console.log('       host  :', JSON.stringify(await links(host)))
    console.log('       iphone:', JSON.stringify(await links(phone)))
    if (await phone.$('#share')) throw new Error('an iPhone must not be offered screen sharing')
    await phone.waitForTimeout(500)
    await phone.screenshot({ path: path.join(OUT, 's02-iphone-together.png') })
  })
  await step('host shares, iPhone sees the video', async () => {
    await host.click('#share')
    await until(async () => (await state(phone)).sharing === 'peer', 'iPhone viewing', 20000)
    await until(
      () =>
        phone.evaluate(async () => {
          const v = document.querySelector('#screen-video')
          if (!v || !v.videoWidth) return false
          const t = v.currentTime
          await new Promise((r) => setTimeout(r, 800))
          return v.currentTime > t ? `${v.videoWidth}x${v.videoHeight}` : false
        }),
      'video playing on iPhone',
      30000,
    )
    await phone.waitForTimeout(600)
    await phone.screenshot({ path: path.join(OUT, 's03-iphone-watching.png') })
  })
  await step('iPhone reacts, host receives it', async () => {
    const before = await host.evaluate(() => Object.values(window.__scrl.useStore.getState().friends)[0].reacts['🔥'] || 0)
    await until(async () => {
      if (!(await phone.$('#rbar [data-emoji="🔥"]'))) {
        await phone.mouse.click(180, 300)
        await sleep(700)
      }
      return phone.click('#rbar [data-emoji="🔥"]', { timeout: 1500 }).then(() => true, () => false)
    }, 'reaction bar', 15000)
    await until(async () => (await host.evaluate(() => Object.values(window.__scrl.useStore.getState().friends)[0].reacts['🔥'] || 0)) > before, 'reaction on host', 10000)
  })
  if (errors.length) console.log('    page errors on iPhone:', errors.join(' / '))

  await wk.close()
  await cr.close()
  preview.kill()
  await broker.close()
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length ? 1 : 0)
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(2)
})
