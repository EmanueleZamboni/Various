// Installs the exact APK that gets published and checks that it starts and stays up.
// (The long test uses the debug build, because only that one lets the test look inside the app.)
const { _android: android } = require('playwright')
const fs = require('fs')
const path = require('path')

const PKG = 'app.scrolliamo'
const APK = path.resolve(process.env.RELEASE_APK || 'apks/scrolliamo.apk')
const OUT = path.join(__dirname, 'out')
fs.mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const [device] = await android.devices()
  if (!device) throw new Error('no Android device/emulator found')
  const sh = async (cmd) => (await device.shell(cmd)).toString().trim()
  await sh(`am force-stop ${PKG}; true`)
  try {
    await device.installApk(fs.readFileSync(APK))
  } catch (e) {
    if (/NO_MATCHING_ABIS/.test(String(e.message))) {
      console.log('Published APK: this emulator cannot run phone-only (ARM) builds, start check skipped.')
      return process.exit(0)
    }
    throw e
  }
  console.log('Published APK installed over the test build:', (await sh(`dumpsys package ${PKG} | grep -E "versionName|versionCode" | head -2`)).replace(/\s+/g, ' '))
  await sh(`pm clear ${PKG}; true`)
  await sh('logcat -c; true')
  await sh(`am start -W -n ${PKG}/.MainActivity`)
  await sleep(12000)
  const pid = await sh(`pidof ${PKG}; true`)
  const top = await sh('dumpsys activity activities | grep -E "topResumedActivity" | head -1; true')
  const crash = await sh('logcat -d -v brief | grep -E "FATAL EXCEPTION|E/AndroidRuntime" | head -20; true')
  fs.writeFileSync(path.join(OUT, 'a20-published-app.png'), await device.screenshot())
  await device.close()
  if (crash) console.log(crash)
  if (!pid || crash || !top.includes(PKG)) {
    console.log(`FAIL: the published APK did not stay open (pid=${pid || 'none'}, on top: ${top})`)
    process.exit(1)
  }
  console.log('ok: the published APK starts and stays open')
})().catch((e) => {
  console.error('FATAL', e)
  process.exit(2)
})
