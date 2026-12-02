// Replaces real screen capture with an animated fake "reels feed" that swipes every ~2.5s.
function fakeScreen() {
  const W = 360
  const H = 640
  const make = (n) => {
    const c = document.createElement('canvas')
    c.width = W
    c.height = H
    const x = c.getContext('2d')
    for (let r = 0; r < 8; r++)
      for (let q = 0; q < 5; q++) {
        x.fillStyle = `hsl(${(n * 67 + r * 37 + q * 71) % 360} 70% ${22 + ((r * 5 + q * 3 + n) % 6) * 11}%)`
        x.fillRect((q * W) / 5, (r * H) / 8, W / 5, H / 8)
      }
    x.fillStyle = '#fff'
    x.font = 'bold 120px sans-serif'
    x.textAlign = 'center'
    x.fillText('#' + n, W / 2, H / 2)
    return c
  }
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')
    let n = 1
    let cur = make(1)
    let next = make(2)
    let slide = 0
    let hold = 0
    let last = performance.now()
    const step = () => {
      const now = performance.now()
      const dt = now - last
      last = now
      if (slide > 0) {
        slide = Math.min(1, slide + dt / 350)
        ctx.drawImage(cur, 0, -slide * H)
        ctx.drawImage(next, 0, H - slide * H)
        if (slide >= 1) {
          cur = next
          n++
          next = make(n + 1)
          slide = 0
          hold = 0
        }
      } else {
        hold += dt
        ctx.drawImage(cur, 0, 0)
        ctx.fillStyle = 'rgba(255,255,255,.9)'
        ctx.fillRect(20 + ((hold / 10) % 300), H - 40, 30, 10)
        if (hold > 2200) slide = 0.001
      }
      setTimeout(step, 33)
    }
    step()
    window.__fakeReel = () => n
    return canvas.captureStream(30)
  }
}

module.exports = fakeScreen
