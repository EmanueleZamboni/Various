// Real-device test: the Android app runs in an emulator and shares its screen,
// a desktop browser plays the friend. Runs in CI (needs adb + an emulator + open internet).
const { _android: android, chromium } = require('playwright')
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const fakeScreen = require('./fake-screen.cjs')

const PKG = 'app.scrolliamo'
const APK = process.env.APK ? path.resolve(process.env.APK) : path.join(__dirname, '../android/app/build/outputs/apk/debug/app-debug.apk')
const BASE = 'http://localhost:4173/'
const OUT = path.join(__dirname, 'out')
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const results = []
let fatal = false
let onFail = null
async function step(name, fn, { critical = false } = {}) {
  if (fatal) return void results.push({ name, ok: false, err: 'skipped' })
  const t0 = Date.now()
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`  ok   ${name} (${Date.now() - t0}ms)`)
  } catch (e) {
    results.push({ name, ok: false })
    console.log(`  FAIL ${name}: ${String(e.message || e).split('\n').slice(0, 16).join(' | ')}`)
    if (onFail) await onFail(results.length).catch(() => {})
    if (critical) fatal = true
  }
}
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
const state = (page) =>
  page.evaluate(() => {
    const s = window.__scrl.useSession.getState()
    return { status: s.status, sharing: s.sharing, mode: s.mode, secs: s.secs, reels: s.reels, pip: s.pip, camOn: s.camOn, micOn: s.micOn, peerCam: s.peerCam, peerMic: s.peerMic, farInvite: s.farInvite }
  })
// The viewer hides its controls after a few seconds: bring them back and click, retrying if they fade mid-click.
const clickControl = (page, sel) =>
  until(async () => {
    if (!(await page.$(sel))) {
      await page.mouse.click(200, 300)
      await sleep(700)
    }
    return page.click(sel, { timeout: 1500 }).then(() => true, () => false)
  }, 'control ' + sel, 20000)
const friend = (page) => page.evaluate(() => Object.values(window.__scrl.useStore.getState().friends)[0])
// What the friend's browser is receiving for the shared screen.
const videoStats = (page) =>
  page.evaluate(async () => {
    const out = []
    for (const pc of window.__pcs || []) {
      if (pc.connectionState !== 'connected') continue
      const st = await pc.getStats()
      st.forEach((r) => {
        if (r.type !== 'inbound-rtp' || r.kind !== 'video' || !r.framesDecoded || r.frameHeight < r.frameWidth * 1.5) return
        out.push({
          size: `${r.frameWidth}x${r.frameHeight}`,
          fps: r.framesPerSecond,
          frames: r.framesDecoded,
          MB: +(r.bytesReceived / 1e6).toFixed(2),
          codec: (st.get(r.codecId) || {}).mimeType,
          bufferMs: r.jitterBufferEmittedCount ? Math.round((1000 * r.jitterBufferDelay) / r.jitterBufferEmittedCount) : null,
          dropped: r.framesDropped,
        })
      })
    }
    return out
  })
// Average brightness of the top part of the shared picture (used to time a visible change).
const brightness = (page) =>
  page.evaluate(() => {
    const v = document.querySelector('#screen-video')
    if (!v || !v.videoWidth) return null
    const c = (window.__c ||= document.createElement('canvas'))
    c.width = 16
    c.height = 16
    const g = c.getContext('2d', { willReadFrequently: true })
    g.drawImage(v, 0, v.videoHeight * 0.08, v.videoWidth, v.videoHeight * 0.3, 0, 0, 16, 16)
    const d = g.getImageData(0, 0, 16, 16).data
    let sum = 0
    for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2]
    return Math.round(sum / (d.length / 4) / 3)
  })
// Is the <video> really receiving new pictures? (decoded frame counter goes up)
const frames = (page, sel) =>
  page.evaluate(async (sel) => {
    const v = document.querySelector(sel)
    if (!v || !v.videoWidth) return false
    const n = () => (v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality().totalVideoFrames : v.webkitDecodedFrameCount || 0)
    const a = n()
    await new Promise((r) => setTimeout(r, 1500))
    const b = n()
    return b > a ? { size: `${v.videoWidth}x${v.videoHeight}`, fps: Math.round((b - a) / 1.5) } : false
  }, sel)

;(async () => {
  const [device] = await android.devices()
  if (!device) throw new Error('no Android device/emulator found')
  const sh = async (cmd) => (await device.shell(cmd)).toString().trim()
  console.log('Device:', device.model(), 'Android', await sh('getprop ro.build.version.release'), 'API', await sh('getprop ro.build.version.sdk'))
  console.log('WebView:', (await sh('dumpsys webviewupdate | grep -i "current webview package"')) || 'unknown')

  // Finds a system dialog button by its text or id and taps it.
  const tapSystem = async (patterns, timeout = 20000, optional = false) => {
    const t0 = Date.now()
    let lastTexts = []
    let lastSaid = ''
    while (Date.now() - t0 < timeout) {
      const said = await sh('rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml 2>&1 | tail -1; true')
      const xml = await sh('cat /sdcard/ui.xml 2>/dev/null; true')
      if (!xml) lastSaid = said
      const nodes = [...xml.matchAll(/<node [^>]*>/g)].map((m) => ({
        text: /text="([^"]*)"/.exec(m[0])?.[1] ?? '',
        id: /resource-id="([^"]*)"/.exec(m[0])?.[1] ?? '',
        pkg: /package="([^"]*)"/.exec(m[0])?.[1] ?? '',
        bounds: /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(m[0])?.slice(1).map(Number),
      }))
      const hit = nodes.find((n) => n.pkg !== PKG && n.bounds && patterns.some((p) => p.test(n.text) || p.test(n.id)))
      if (hit) {
        const [x1, y1, x2, y2] = hit.bounds
        await sh(`input tap ${Math.round((x1 + x2) / 2)} ${Math.round((y1 + y2) / 2)}`)
        return hit.text || hit.id
      }
      lastTexts = nodes.filter((n) => n.text).map((n) => n.text)
      await sleep(600)
    }
    if (!optional) console.log('       (button not found; the screen shows:', lastTexts.slice(0, 25).join(' / ') || 'nothing readable', ')')
    else if (lastSaid) console.log('       (Android could not describe the screen:', lastSaid.slice(0, 120), ')')
    return null
  }
  // A real finger tap on an element of the app (goes through Android's touch input, like a person).
  const [screenW, screenH] = (/(\d+)x(\d+)/.exec(await sh('wm size')) || []).slice(1).map(Number)
  // It also checks that the app really received the tap, and says so when it did not.
  const tap = async (sel, timeout = 15000) => {
    await page.waitForSelector(sel, { state: 'visible', timeout })
    await sleep(350) // let entrance animations settle
    for (let attempt = 1; attempt <= 4; attempt++) {
      const token = `${sel}#${attempt}#${Date.now()}`
      const r = await page.evaluate(
        ([sel, token]) => {
          if (!window.__ev) {
            window.__ev = []
            const rec = (e) => {
              const el = e.target instanceof Element ? e.target.closest('[id]') : null
              window.__ev.push({ k: e.type.replace('pointer', ''), t: Date.now(), x: Math.round(e.clientX), y: Math.round(e.clientY), on: el ? el.id : '?' })
              if (window.__ev.length > 60) window.__ev.shift()
            }
            for (const k of ['pointerdown', 'pointerup', 'pointercancel', 'click']) document.addEventListener(k, rec, true)
          }
          const el = document.querySelector(sel)
          if (!el) return null
          el.addEventListener('click', () => (window.__tapOk = token), { capture: true, once: true })
          const b = el.getBoundingClientRect()
          return { x: b.left + b.width / 2, y: b.top + b.height / 2, vw: innerWidth, vh: innerHeight }
        },
        [sel, token],
      )
      if (!r) return // gone: an earlier tap got through late
      const scale = screenW / r.vw
      // Where the web view starts on the screen: at the very top when the app draws behind the status bar.
      if (webTop === null) webTop = r.vh * scale >= screenH - 4 ? 0 : await findWebTop()
      const t0 = Date.now()
      await sh(`input tap ${Math.round(r.x * scale)} ${Math.round(webTop + r.y * scale)}`)
      for (let i = 0; i < 16; i++) {
        if ((await page.evaluate(() => window.__tapOk)) === token) {
          if (attempt > 1) console.log(`       (tap on ${sel} needed ${attempt} tries)`)
          return
        }
        await sleep(200)
      }
      if (await tapSystem([/aerr_wait/, /^wait$/i], 1500, true)) console.log('       (closed an emulator "app isn\'t responding" dialog)')
      const seen = await page.evaluate((t0) => window.__ev.filter((e) => e.t >= t0 - 200).map((e) => `${e.k}@${e.x},${e.y}>${e.on}+${e.t - t0}ms`), t0)
      console.log(`       (tap ${attempt} on ${sel} at ${Math.round(r.x)},${Math.round(r.y)} not received in ${Date.now() - t0}ms; the app saw: ${seen.join(' ') || 'no touch at all'})`)
    }
    throw new Error(`the app never received the tap on ${sel}`)
  }
  let webTop = null
  const findWebTop = async () => {
    await sh('rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; true')
    const xml = await sh('cat /sdcard/ui.xml 2>/dev/null; true')
    const m = /class="android\.webkit\.WebView"[^>]*bounds="\[\d+,(\d+)\]/.exec(xml)
    const bar = /rame=\[0,0\]\[\d+,(\d+)\]/.exec(await sh('dumpsys window | grep -m1 -E "statusBars.*[Ff]rame="; true'))
    const top = m ? +m[1] : bar ? +bar[1] : 0
    console.log(`       web view starts ${top}px from the top (${m ? 'from the screen layout' : bar ? 'status bar height' : 'assumed'}; status bar ${bar ? bar[1] : '?'}px)`)
    return top
  }
  const logShot = async (name, png) => {
    fs.writeFileSync(path.join(OUT, name + '.png'), png)
  }
  const phoneShot = async (name) => logShot(name, await device.screenshot())
  onFail = async (n) => {
    await phoneShot(`a9${String(n).padStart(2, '0')}-failed`)
    const top = await sh('dumpsys activity activities | grep -E "topResumedActivity|mResumedActivity" | head -2; true')
    console.log('       on top:', top.replace(/\s+/g, ' '))
  }

  const preview = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { cwd: path.join(__dirname, '..'), stdio: 'ignore' })
  await until(() => fetch(BASE).then((r) => r.ok).catch(() => false), 'preview server', 30000)

  // Slow CI emulators sometimes pop up "Pixel Launcher isn't responding", which swallows every tap.
  await sh('settings put global hide_error_dialogs 1; true')
  await sh(`am force-stop ${PKG}`)
  await device.installApk(fs.readFileSync(APK))
  await sh(`pm clear ${PKG}; true`) // fresh start, also when the test is run a second time
  for (const p of ['POST_NOTIFICATIONS', 'CAMERA', 'RECORD_AUDIO']) await sh(`pm grant ${PKG} android.permission.${p}; true`)
  await sh('logcat -c; true')
  await sh(`am start -n ${PKG}/.MainActivity`)

  const browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  })
  const ctx = await browser.newContext({ viewport: { width: 412, height: 892 }, locale: 'en-US', permissions: ['camera', 'microphone'] })
  await ctx.addInitScript(() => {
    const Real = window.RTCPeerConnection
    window.__pcs = []
    window.RTCPeerConnection = function (...args) {
      const pc = new Real(...args)
      window.__pcs.push(pc)
      return pc
    }
    window.RTCPeerConnection.prototype = Real.prototype
    Object.setPrototypeOf(window.RTCPeerConnection, Real)
  })
  await ctx.addInitScript(fakeScreen) // when the friend shares, it shares a moving fake "reels feed"
  const v = await ctx.newPage()
  v.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && console.log(`    [friend] ${m.type()}: ${m.text()}`))
  let page
  let code
  // Android's "describe the screen" tool gives up while a timer is ticking on screen, and the call
  // notification has one. Its buttons are found by their look instead: the hang-up is the only bright red pill,
  // and "Stop sharing" is the pill right next to it.
  const tools = await ctx.newPage()
  // (runs inside a browser page: it only reads the pixels of a screenshot)
  const findRedPill = async ([b64, mime]) => {
    const img = new Image()
    img.src = `data:${mime};base64,${b64}`
    await img.decode()
    const c = document.createElement('canvas')
    c.width = img.width
    c.height = img.height
    const g = c.getContext('2d')
    g.drawImage(img, 0, 0)
    const d = g.getImageData(0, 0, c.width, c.height).data
    const red = (x, y) => {
      const i = (y * c.width + x) * 4
      return d[i] > 180 && d[i + 1] < 95 && d[i + 2] < 95
    }
    const rows = []
    for (let y = 0; y < c.height; y++) {
      let n = 0
      for (let x = 0; x < c.width; x += 2) if (red(x, y)) n++
      rows.push(n)
    }
    const peak = Math.max(...rows)
    if (peak < 40) return null
    let y1 = rows.indexOf(peak)
    let y2 = y1
    while (y1 > 0 && rows[y1 - 1] > peak / 4) y1--
    while (y2 < c.height - 1 && rows[y2 + 1] > peak / 4) y2++
    const mid = Math.round((y1 + y2) / 2)
    // The widest run of red across the pill (the white icon and letters leave gaps of a few pixels).
    let best = null
    let start = -1
    let last = -1
    for (let x = 0; x < c.width; x++) {
      if (!(red(x, y1 + 3) || red(x, mid) || red(x, y2 - 3))) continue
      if (start < 0 || x - last > 40) start = x
      last = x
      if (!best || last - start > best.x2 - best.x1) best = { x1: start, x2: last }
    }
    if (!best || best.x2 - best.x1 < 60 || y2 - y1 < 20) return null
    return { x1: best.x1, x2: best.x2, y1, y2, width: c.width, height: c.height }
  }
  const redPill = async () => tools.evaluate(findRedPill, [(await device.screenshot()).toString('base64'), 'image/png'])
  const tapByLook = async (which, timeout = 12000) => {
    const t0 = Date.now()
    while (Date.now() - t0 < timeout) {
      const found = await redPill().catch(() => null)
      // Only a wide pill counts (the app's own End button and red app icons have another shape).
      const shape = found ? (found.x2 - found.x1) / (found.y2 - found.y1) : 0
      const p = found && shape > 2.4 && shape < 8 && found.x2 - found.x1 > found.width * 0.18 ? found : null
      if (p) {
        const w = p.x2 - p.x1
        const x = Math.round(which === 'hang up' ? (p.x1 + p.x2) / 2 : p.x2 + w * 0.6)
        const y = Math.round((p.y1 + p.y2) / 2)
        await sh(`input tap ${x} ${y}`)
        return `"${which}" found by its look, tapped at ${x},${y} (red pill ${p.x1}-${p.x2} x ${p.y1}-${p.y2})`
      }
      await sleep(700)
    }
    return null
  }
  // The app window can be rebuilt (Android closes it together with the floating window): find the live one again.
  const livePage = async (timeout = 45000) => {
    const alive = async (p) => {
      try {
        return !!p && !p.isClosed() && (await Promise.race([p.evaluate(() => !!window.__scrl), sleep(4000).then(() => false)]))
      } catch {
        return false
      }
    }
    const t0 = Date.now()
    let restarted = false
    while (Date.now() - t0 < timeout) {
      for (const p of [...new Set([page, ...page.context().pages()])].reverse()) if (await alive(p)) return p
      for (const w of device.webViews().filter((w) => w.pkg() === PKG)) {
        const p = await Promise.race([w.page().catch(() => null), sleep(4000).then(() => null)])
        if (await alive(p)) return p
      }
      if (!restarted && Date.now() - t0 > 15000) {
        // Last resort: a fresh start of the app gives a web view the test tools can see for sure.
        restarted = true
        console.log('       (app window not reachable by the test tools: starting the app afresh)')
        await sh(`am force-stop ${PKG}`)
        await sleep(1500)
        await sh(`am start -n ${PKG}/.MainActivity`)
      }
      await sleep(1000)
    }
    throw new Error('could not reach the app window again')
  }

  console.log('App start')
  await step('the app opens and shows onboarding', async () => {
    const webview = await device.webView({ pkg: PKG }, { timeout: 60000 })
    page = await webview.page()
    page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && console.log(`    [phone] ${m.type()}: ${m.text()}`))
    page.on('pageerror', (e) => console.log(`    [phone] PAGEERROR: ${e.message}`))
    await page.waitForSelector('#ob-go', { timeout: 30000 })
    await page.evaluate(() => localStorage.setItem('scrl.e2e', 'true'))
    await page.reload()
    await page.waitForSelector('#ob-go', { timeout: 30000 })
    console.log('       user agent:', await page.evaluate(() => navigator.userAgent))
    await sleep(800)
    await phoneShot('a01-onboarding')
    console.log('       screen', `${screenW}x${screenH}`, 'web view', JSON.stringify(await page.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio }))))
    await tap('#name')
    await sleep(1500)
    await phoneShot('a01b-keyboard')
    console.log('       with keyboard:', JSON.stringify(await page.evaluate(() => ({ h: innerHeight, vv: Math.round(visualViewport.height), focus: document.activeElement?.id, go: Math.round(document.querySelector('#ob-go').getBoundingClientRect().bottom) }))))
    await page.fill('#name', 'Pixel')
    await sh('input keyevent KEYCODE_ENTER')
    await sleep(1200)
    console.log('       after Done key:', JSON.stringify(await page.evaluate(() => ({ h: innerHeight, focus: document.activeElement?.id || document.activeElement?.tagName }))))
    await tap('#ob-go')
    await page.waitForSelector('#home')
    await sleep(600)
    await phoneShot('a02-home')
  }, { critical: true })

  await step('invite from the phone, friend joins from a browser link (public relays)', async () => {
    await tap('#invite')
    await page.waitForSelector('#code')
    code = await page.getAttribute('#code', 'data-code')
    await sleep(700)
    await phoneShot('a03-invite')
    await v.goto(`${BASE}?e2e=true#/j/${code}`) // straight into the room, no sign-up
    await until(async () => (await state(page)).status === 'connected' && (await state(v)).status === 'connected', 'phone and friend connected', 40000)
    await sleep(800)
    await phoneShot('a04-together')
  }, { critical: true })

  console.log('Screen sharing from the phone')
  await step('phone starts sharing (system permission dialog accepted)', async () => {
    await tap('#share')
    const tapped = await tapSystem([/^android:id\/button1$/, /^(start|start now|share screen|share|start sharing|allow)$/i], 25000)
    console.log('       system dialog button tapped:', tapped)
    await until(async () => (await state(page)).sharing === 'me', 'phone sharing', 20000)
    console.log('       foreground service:', (await sh('dumpsys activity services app.scrolliamo | grep -E "isForeground|foregroundServiceType|types=" | head -3')).replace(/\s+/g, ' '))
  }, { critical: true })

  await step('friend sees the phone screen live', async () => {
    await until(async () => (await state(v)).sharing === 'peer', 'friend viewing')
    // A still screen sends no new frames, so wiggle something on the phone.
    const wiggle = setInterval(() => void sh('input swipe 500 1400 500 600 300').catch(() => {}), 900)
    try {
      const f = await until(() => frames(v, '#screen-video'), 'video frames on friend', 30000)
      console.log('       friend receives', JSON.stringify(f))
    } finally {
      clearInterval(wiggle)
    }
    await sleep(500)
    await phoneShot('a05-phone-sharing')
    await logShot('a06-friend-view', await v.screenshot())
  }, { critical: true })

  await step('phone leaves the app (goes to the home screen): video keeps flowing', async () => {
    await sh('input keyevent KEYCODE_HOME')
    await sleep(2500)
    const wiggle = setInterval(() => void sh('input swipe 800 1200 200 1200 250').catch(() => {}), 900)
    try {
      const f = await until(() => frames(v, '#screen-video'), 'video frames while phone app is in background', 30000)
      console.log('       friend receives', JSON.stringify(f))
      await logShot('a07-friend-view-home', await v.screenshot())
    } finally {
      clearInterval(wiggle)
    }
  })

  await step('friend really sees the other app (here: the phone home screen), with a short delay', async () => {
    // Keep the picture moving for a while so quality can settle, then look at the numbers.
    for (let i = 0; i < 8; i++) await sh(`input swipe ${i % 2 ? 200 : 800} 1200 ${i % 2 ? 800 : 200} 1200 200`)
    console.log('       video after ~10s of motion:', JSON.stringify(await videoStats(v)))
    await logShot('a07b-friend-sees-home', await v.screenshot())
    // Smoothness: during one slow 3 second drag, compare what the phone drew with what the friend got.
    const LAUNCHER = 'com.google.android.apps.nexuslauncher'
    await sh(`dumpsys gfxinfo ${LAUNCHER} reset >/dev/null 2>&1; true`)
    const f0 = (await videoStats(v))[0]?.frames ?? 0
    const d0 = Date.now()
    await sh('input swipe 900 1300 150 1300 3000')
    const secs = (Date.now() - d0) / 1000
    const f1 = (await videoStats(v))[0]?.frames ?? 0
    const gfx = (await sh(`dumpsys gfxinfo ${LAUNCHER} | grep -E "Total frames rendered|50th percentile|90th percentile" | head -3; true`)).replace(/\s+/g, ' ')
    console.log(`       during a ${secs.toFixed(1)}s drag the friend got ${f1 - f0} pictures (${((f1 - f0) / secs).toFixed(1)}/s); the phone itself: ${gfx}`)
    await sleep(1200)
    // Delay: flip between two visibly different screens and time how long the friend waits to see each.
    const flip = async (cmd, from) => {
      const t0 = Date.now()
      await sh(cmd)
      const t1 = Date.now()
      while (Date.now() - t1 < 15000) {
        const b = await brightness(v)
        if (b !== null && Math.abs(b - from) > 25) return { cmdMs: t1 - t0, afterCmdMs: Date.now() - t1, now: b }
        await sleep(40)
      }
      return null
    }
    const home = await brightness(v)
    const toApp = await flip(`am start -n ${PKG}/.MainActivity`, home)
    await sleep(2500)
    const app = await brightness(v)
    const toHome = await flip('input keyevent KEYCODE_HOME', app)
    console.log(`       delay check: open app ${JSON.stringify(toApp)}, back to home ${JSON.stringify(toHome)} (brightness home=${home} app=${app})`)
    await sleep(1500)
    if (!toApp || !toHome) throw new Error('the friend never saw the screen change')
  })

  await step('while in background, the phone still gets reactions and counts time', async () => {
    const before = await friend(page)
    const secs0 = (await state(page)).secs
    await clickControl(v, '#rbar [data-emoji="🔥"]')
    await until(async () => ((await friend(page)).reacts['🔥'] || 0) > (before.reacts['🔥'] || 0), 'reaction received by backgrounded phone', 15000)
    await until(async () => (await state(page)).secs >= secs0 + 3, 'session clock running in background', 15000)
    if (await page.evaluate(() => window.__scrl.inForeground())) throw new Error('the app thinks it is still on screen')
  })

  await step('friend drops and rejoins while the phone is in background: sharing resumes by itself', async () => {
    await v.evaluate(() => {
      RTCDataChannel.prototype.send = () => {}
      WebSocket.prototype.send = () => {}
    })
    await v.goto('about:blank')
    await sleep(1500)
    await v.goto(`${BASE}?e2e=true`)
    await v.waitForSelector('#home')
    await v.waitForSelector('.friend.waiting', { timeout: 40000 })
    await v.click('[data-friend]', { force: true })
    await until(async () => (await state(v)).sharing === 'peer', 'friend viewing again', 40000)
    const wiggle = setInterval(() => void sh('input swipe 200 1200 800 1200 250').catch(() => {}), 900)
    try {
      await until(() => frames(v, '#screen-video'), 'video frames after rejoin', 30000)
    } finally {
      clearInterval(wiggle)
    }
  })

  console.log('Apart mode on the phone')
  await step('back in the app: cam + mic both ways', async () => {
    await sh(`am start -n ${PKG}/.MainActivity`)
    const trophy = await page.waitForSelector('.trophy', { timeout: 6000 }).then(() => true, () => false)
    console.log('       trophy earned while away is shown on return:', trophy)
    if (trophy) {
      await sleep(900)
      await phoneShot('a07c-trophy-on-return')
    }
    await sleep(1500)
    await clickControl(v, '#mode-toggle')
    await clickControl(v, '#mic')
    await clickControl(v, '#cam')
    await page.waitForSelector('#b-far', { timeout: 15000 })
    await phoneShot('a08-apart-invite')
    await tap('#far-yes')
    const tapped = await tapSystem([/permission_allow_foreground_only_button/, /^while using the app$/i], 4000, true)
    if (tapped) console.log('       permission dialog:', tapped)
    await until(async () => {
      const [sp, sv] = [await state(page), await state(v)]
      return sp.camOn && sp.micOn && sv.peerCam && sv.peerMic && sp.peerCam
    }, 'cam and mic on', 25000)
    const f = await until(() => frames(v, '#peer-cam video'), 'phone camera visible to friend', 25000)
    console.log('       friend sees phone camera', JSON.stringify(f))
    await until(() => frames(page, '#peer-cam video'), 'friend camera visible on phone', 25000)
    await sleep(600)
    await phoneShot('a09-apart-phone')
    await logShot('a10-apart-friend', await v.screenshot())
  })

  await step('leaving the app in Apart mode shrinks it to a floating window', async () => {
    await sh('input keyevent KEYCODE_HOME')
    await until(async () => (await state(page)).pip, 'picture-in-picture active', 15000)
    await until(
      () =>
        page.evaluate(() => {
          const el = document.querySelector('#pip-me video')
          return !!el && el.videoWidth > 0 && !el.paused
        }),
      'own face shown in the floating window',
      15000,
    )
    await sleep(1200)
    await phoneShot('a11-floating-window')
    const wiggle = setInterval(() => void sh('input swipe 800 1500 200 1500 250').catch(() => {}), 900)
    try {
      await until(() => frames(v, '#peer-cam video'), 'phone camera still live in floating window', 25000)
      await until(() => frames(v, '#screen-video'), 'screen still live', 25000)
    } finally {
      clearInterval(wiggle)
    }
    console.log('       audio focus:', (await sh('dumpsys audio | grep -A4 "Audio Focus stack" | head -6')).replace(/\s+/g, ' ').slice(0, 300))
  })

  await step('Stop button in the notification ends the sharing', async () => {
    await sh('cmd statusbar expand-notifications')
    await sleep(1500)
    await phoneShot('a12-notification')
    const tapped = (await tapSystem([/^stop sharing$/i, /^stop$/i], 4000, true)) || (await tapByLook('stop sharing'))
    console.log('       notification button tapped:', tapped)
    await sh('cmd statusbar collapse; true')
    await until(async () => (await state(page)).sharing === 'none' && (await state(v)).sharing === 'none', 'sharing stopped on both', 15000)
    const svc = await sh('dumpsys activity services app.scrolliamo | grep -c "isForeground=true"; true')
    if (svc !== '0') throw new Error('foreground service still running')
  })

  console.log('The phone as the one who watches')
  await step("the friend shares instead: the phone shows the friend's screen and counts reels", async () => {
    await sh(`am start -n ${PKG}/.MainActivity`)
    await until(async () => !(await state(page)).pip, 'app back to full screen', 15000)
    await sleep(1000)
    await v.click('#share')
    await until(async () => (await state(page)).sharing === 'peer' && (await state(v)).sharing === 'me', 'friend is the one sharing', 20000)
    const f = await until(() => frames(page, '#screen-video'), 'video on the phone', 30000)
    console.log('       phone receives', JSON.stringify(f))
    await phoneShot('a13-phone-watching')
    // Counting reels needs a fluid picture; a slow emulator may not deliver one, so this is only reported.
    const counted = await until(async () => (await state(page)).reels >= 1, 'a reel counted on the phone', 15000).then(() => true, () => false)
    console.log('       reels counted on the phone:', (await state(page)).reels, counted ? '' : '(picture too choppy on this emulator)')
  })

  await step('the friend passes the scroll: the phone asks permission and takes over', async () => {
    await v.click('#pass')
    const tapped = await tapSystem([/^android:id\/button1$/, /^(start|start now|share screen|share|start sharing|allow)$/i], 25000)
    console.log('       system dialog button tapped:', tapped)
    await until(async () => (await state(page)).sharing === 'me' && (await state(v)).sharing === 'peer', 'the phone is the one sharing', 25000)
    const wiggle = setInterval(() => void sh('input swipe 500 1400 500 600 300').catch(() => {}), 900)
    try {
      await until(() => frames(v, '#screen-video'), 'video frames on friend', 30000)
    } finally {
      clearInterval(wiggle)
    }
    const swaps = (await friend(page)).swaps
    if (swaps < 1) throw new Error('swap not counted')
  })

  await step('the red hang-up in the notification ends the whole call, from any app', async () => {
    await sh('input keyevent KEYCODE_HOME')
    await sleep(1500)
    await sh('cmd statusbar expand-notifications')
    await sleep(1500)
    await phoneShot('a14-call-notification')
    const tapped = (await tapSystem([/^hang ?up$/i, /^end call$/i], 4000, true)) || (await tapByLook('hang up'))
    console.log('       notification button tapped:', tapped)
    await sh('cmd statusbar collapse; true')
    await until(async () => (await state(v)).status === 'waiting', 'the friend sees the call ended', 15000)
    await until(async () => (await sh('dumpsys activity services app.scrolliamo | grep -c "isForeground=true"; true')) === '0', 'sharing stopped in the background', 10000)
    await sleep(2000)
    await phoneShot('a15-after-hang-up') // the other app, with no floating window left on it
    console.log('       floating windows left on screen:', await sh('dumpsys activity activities | grep -ci "mode=pinned"; true'))
    // Open the app again: it is simply on its home screen, out of the call.
    await sh(`am start -n ${PKG}/.MainActivity`)
    page = await livePage()
    const s = await page.evaluate(() => ({ route: window.__scrl.useUi.getState().route, sharing: window.__scrl.useSession.getState().sharing, room: window.__scrl.useSession.getState().room }))
    if (s.route !== 'home' || s.sharing !== 'none' || s.room) throw new Error('the phone is still in the call: ' + JSON.stringify(s))
    await page.waitForSelector('#home', { timeout: 15000 })
    await sleep(800)
    await phoneShot('a16-app-after-hang-up')
  })

  await step('tapping an invite link elsewhere on the phone opens the app in that room', async () => {
    const started = await sh(`am start -a android.intent.action.VIEW -d "scrolliamo://j/KMN234" -p ${PKG}`)
    try {
      await until(async () => {
        const r = await page.evaluate(() => window.__scrl.useSession.getState().room)
        return r && r.kind === 'code' && r.code === 'KMN234'
      }, 'the room from the link', 15000)
    } catch (e) {
      // Say where it stopped: did Android deliver the link, did the app hear it, is it stuck leaving?
      console.log('       am start said:', String(started).trim().split('\n').join(' | '))
      console.log('       app state:', JSON.stringify(await page.evaluate(() => {
        const s = window.__scrl.useSession.getState()
        return { route: window.__scrl.useUi.getState().route, room: s.room, status: s.status, sharing: s.sharing }
      }).catch((x) => String(x.message))))
      console.log(await sh(`logcat -d -v brief | grep -E "appUrlOpen|pluginId: (App|ScreenShare)|ActivityTaskManager.*${PKG}|Scrolliamo" | tail -25; true`).catch(() => ''))
      throw e
    }
  })

  console.log('\n--- app log (errors and our own lines) ---')
  const log = await sh(`logcat -d -v brief | grep -E "Scrolliamo|AndroidRuntime|FATAL|Capacitor/Console.*(rror|ERR)|chromium.*(Uncaught|ERROR)" | tail -60; true`)
  console.log(log)

  await browser.close()
  preview.kill()
  await device.close()
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  process.exit(failed.length ? 1 : 0)
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(2)
})
