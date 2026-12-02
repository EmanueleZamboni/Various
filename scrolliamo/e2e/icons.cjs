// Renders every PNG icon from the SVG logo: web icons and Android launcher icons.
// Run: node e2e/icons.cjs
const { chromium } = require('playwright')
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const logo = fs.readFileSync(path.join(root, 'public/icon.svg'), 'utf8')
const inner = logo.replace(/^[\s\S]*?<\/defs>/, '').replace(/<rect width="64"[^>]*\/>/, '').replace('</svg>', '')
const defs = /<defs>[\s\S]*<\/defs>/.exec(logo)[0]
const full = (size, rx) => logo.replace('rx="15"', `rx="${rx}"`).replace('<svg ', `<svg width="${size}" height="${size}" `)
// Android adaptive icon: only the middle 2/3 is guaranteed visible, so the glyph sits there.
const glyph = (size) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 108 108"><g transform="translate(54 54) scale(1.34) translate(-32 -32)">${inner}</g></svg>`

;(async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  const render = async (file, size, html, transparent) => {
    await page.setViewportSize({ width: size, height: size })
    await page.setContent(`<body style="margin:0;background:${transparent ? 'transparent' : '#ff7a55'}">${html}</body>`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    await page.screenshot({ path: file, omitBackground: transparent })
  }
  for (const size of [180, 192, 512]) await render(path.join(root, `public/icon-${size}.png`), size, full(size, 0), false)
  const res = path.join(root, 'android/app/src/main/res')
  for (const [dpi, k] of [['mdpi', 1], ['hdpi', 1.5], ['xhdpi', 2], ['xxhdpi', 3], ['xxxhdpi', 4]]) {
    const s = Math.round(48 * k)
    await render(path.join(res, `mipmap-${dpi}/ic_launcher.png`), s, full(s, 15), true)
    await render(path.join(res, `mipmap-${dpi}/ic_launcher_round.png`), s, full(s, 32), true)
    await render(path.join(res, `mipmap-${dpi}/ic_launcher_foreground.png`), Math.round(108 * k), glyph(Math.round(108 * k)), true)
  }
  await browser.close()
  void defs
})()
