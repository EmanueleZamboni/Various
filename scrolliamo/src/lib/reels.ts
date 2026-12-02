// Estimates "reels watched together" by spotting the vertical swipe between two videos:
// during a swipe most of the previous frame is still on screen, just shifted up or down.
const W = 18
const H = 32
const MIN_SHIFT = 5 // rows: at least ~15% of the height must have moved

export function detectShift(prev: Uint8Array, cur: Uint8Array): boolean {
  let still = 0
  for (let i = 0; i < prev.length; i++) still += Math.abs(prev[i] - cur[i])
  still /= prev.length
  if (still < 14) return false // nothing really moved
  let best = Infinity
  for (let k = MIN_SHIFT; k <= H - 8; k++) {
    for (const dir of [1, -1]) {
      let sum = 0
      const rows = H - k
      for (let y = 0; y < rows; y++) {
        const a = (dir === 1 ? y + k : y) * W
        const b = (dir === 1 ? y : y + k) * W
        for (let x = 0; x < W; x++) sum += Math.abs(prev[a + x] - cur[b + x])
      }
      const avg = sum / (rows * W)
      if (avg < best) best = avg
    }
  }
  // The shifted match must be much better than "no shift" to rule out cuts and fast action.
  return best < 9 && best < still * 0.45
}

export function watchReels(video: HTMLVideoElement, onReel: () => void): () => void {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  let prev: Uint8Array | null = null
  let last = 0
  const timer = setInterval(() => {
    if (!ctx || video.readyState < 2 || document.hidden) return
    ctx.drawImage(video, 0, 0, W, H)
    const { data } = ctx.getImageData(0, 0, W, H)
    const cur = new Uint8Array(W * H)
    for (let i = 0; i < cur.length; i++) cur[i] = (data[i * 4] * 3 + data[i * 4 + 1] * 6 + data[i * 4 + 2]) / 10
    if (prev && detectShift(prev, cur) && Date.now() - last > 1300) {
      last = Date.now()
      onReel()
    }
    prev = cur
  }, 110)
  return () => clearInterval(timer)
}
