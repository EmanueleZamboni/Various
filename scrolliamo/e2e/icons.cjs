// Renders the PNG icons from the SVG logo (web icons + Android launcher foreground).
const { chromium } = require('playwright')
const fs = require('fs')
const path = require('path')
;(async () => {
  const svg = fs.readFileSync(path.join(__dirname, '../public/icon.svg'), 'utf8')
  const browser = await chromium.launch()
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  for (const [size, file, radius] of [[180, 'icon-180.png', 0], [192, 'icon-192.png', 0], [512, 'icon-512.png', 0]]) {
    await page.setViewportSize({ width: size, height: size })
    // Full-bleed square: phones round the corners themselves.
    await page.setContent(`<body style="margin:0;background:#ff7a55">${svg.replace('rx="15"', `rx="${radius}"`).replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`)
    await page.screenshot({ path: path.join(__dirname, '../public', file) })
  }
  await browser.close()
})()
