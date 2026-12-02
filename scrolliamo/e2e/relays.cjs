// Checks each public relay: can we connect, and does a message come back?
const mqtt = require('mqtt')
const urls = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://test.mosquitto.org:8081/mqtt']
;(async () => {
  let ok = 0
  for (const url of urls) {
    const res = await new Promise((resolve) => {
      const t0 = Date.now()
      const topic = 'scrl1/probe-' + Math.random().toString(36).slice(2)
      const c = mqtt.connect(url, { connectTimeout: 10000, reconnectPeriod: 0 })
      const done = (r) => {
        c.end(true)
        resolve(r)
      }
      const timer = setTimeout(() => done('timeout'), 15000)
      c.on('error', (e) => (clearTimeout(timer), done('error: ' + e.message)))
      c.on('connect', () => c.subscribe(topic, () => c.publish(topic, 'ping')))
      c.on('message', () => (clearTimeout(timer), done(`ok in ${Date.now() - t0}ms`)))
    })
    if (res.startsWith('ok')) ok++
    console.log(`${res.startsWith('ok') ? '  ok  ' : '  FAIL'} ${url}  ${res}`)
  }
  console.log(`${ok}/${urls.length} relays working`)
  process.exit(ok >= 1 ? 0 : 1)
})()
