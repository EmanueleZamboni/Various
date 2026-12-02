// Prints small JPEG versions of the test screenshots into the CI log, so they can be
// reviewed without downloading artifacts.
const { chromium } = require('playwright')
const fs = require('fs')
const path = require('path')
;(async () => {
  const dir = path.join(__dirname, 'out')
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => new RegExp('^' + (process.argv[2] || 'a') + '\\d+.*\\.png$').test(f)).sort() : []
  if (!files.length) return
  const browser = await chromium.launch()
  const page = await browser.newPage()
  for (const f of files) {
    const b64 = fs.readFileSync(path.join(dir, f)).toString('base64')
    const jpg = await page.evaluate(async (b64) => {
      const img = new Image()
      img.src = 'data:image/png;base64,' + b64
      await img.decode()
      const w = 300
      const h = Math.round((img.height / img.width) * w)
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      c.getContext('2d').drawImage(img, 0, 0, w, h)
      return c.toDataURL('image/jpeg', 0.55).split(',')[1]
    }, b64)
    console.log(`@@IMG ${f.replace('.png', '')} ${jpg}`)
  }
  await browser.close()
})()
