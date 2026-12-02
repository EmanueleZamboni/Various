// Tiny local MQTT-over-WebSocket relay, standing in for the public ones during tests.
const http = require('http')
const { WebSocketServer, createWebSocketStream } = require('ws')

module.exports = async function startBroker(port = 1884) {
  const { Aedes } = await import('aedes')
  const aedes = await Aedes.createBroker()
  const server = http.createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', (ws) => aedes.handle(createWebSocketStream(ws)))
  await new Promise((r) => server.listen(port, r))
  return { close: () => new Promise((r) => { wss.close(); aedes.close(() => server.close(r)) }) }
}
if (require.main === module) module.exports().then(() => console.log('broker on ws://localhost:1884'))
