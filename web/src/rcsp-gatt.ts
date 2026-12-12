import type { OtaLog } from './rcsp-trace'

const NOTIFICATION_TIMEOUT_MS = 8000

// JieLi RCSP uses AE01 for commands and AE02 for notifications.
// A connection owns its write queue. Reconnecting creates a fresh session.
export async function connectRcsp(
  device: BluetoothDevice,
  receive: (packet: Uint8Array) => void,
  disconnected: () => void,
  log: OtaLog = () => {},
  inspectServices = false,
  signal?: AbortSignal,
  requireExistingConnection = false,
) {
  if (!device.gatt) throw new Error('Bluetooth GATT is unavailable')
  const gatt = device.gatt
  signal?.throwIfAborted()
  const connected = gatt.connected
  // The initial transfer must use the connection whose firmware was just verified.
  // A loader transition still connects explicitly after identifying its candidate.
  if (requireExistingConnection && !connected)
    throw new Error('Verified GATT connection was lost before OTA. Reconnect the controller and start again.')
  log(connected ? 'GATT reusing controller connection for RCSP' : 'GATT connecting')
  const cancelConnect = () => gatt.disconnect()
  signal?.addEventListener('abort', cancelConnect, { once: true })
  let server: BluetoothRemoteGATTServer
  try {
    server = connected ? gatt : await gatt.connect()
    signal?.throwIfAborted()
  } finally {
    signal?.removeEventListener('abort', cancelConnect)
  }
  log('GATT connected')
  let open = true
  let rx: BluetoothRemoteGATTCharacteristic | undefined
  let abortSubscription: (() => void) | undefined
  function notify() {
    const value = rx?.value
    if (open && value) receive(new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice())
  }
  function close() {
    if (!open) return
    open = false
    abortSubscription?.()
    signal?.removeEventListener('abort', close)
    device.removeEventListener('gattserverdisconnected', onDisconnect)
    rx?.removeEventListener('characteristicvaluechanged', notify)
    server.disconnect()
    disconnected()
  }
  function onDisconnect() {
    if (!server.connected) close()
  }
  device.addEventListener('gattserverdisconnected', onDisconnect)
  signal?.addEventListener('abort', close, { once: true })
  try {
    if (inspectServices) {
      const services = await server.getPrimaryServices()
      log(`GATT primary services visible to Chrome: ${services.map(service => service.uuid).join(', ') || 'none'}`)
    }
    const service = await server.getPrimaryService(0xae00)
    signal?.throwIfAborted()
    log('GATT service AE00 found')
    const tx = await service.getCharacteristic(0xae01)
    rx = await service.getCharacteristic(0xae02)
    signal?.throwIfAborted()
    if (!tx.properties.writeWithoutResponse || !rx.properties.notify) {
      throw new Error('Missing RCSP channel properties')
    }
    rx.addEventListener('characteristicvaluechanged', notify)
    log('GATT AE01 write without response / AE02 notify found')
    log('GATT AE02 subscribing; waiting for notification setup (CCCD 0x2902)')
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // Android's startNotifications() waits for the CCCD write callback. A
      // missing callback must not keep the page busy or let RCSP use AE01.
      const interrupted = new Promise<never>((_, reject) => {
        abortSubscription = () => reject(new Error('Bluetooth disconnected during AE02 subscription'))
        timer = setTimeout(() => reject(new Error('GATT AE02 notification subscription timed out after 8 s')),
          NOTIFICATION_TIMEOUT_MS)
      })
      await Promise.race([interrupted, rx.startNotifications()])
      if (!open || !server.connected) throw new Error('Bluetooth disconnected during AE02 subscription')
    } catch (error) {
      const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      log(`GATT AE02 subscription failed: ${reason}`)
      throw new Error(`AE02 notification setup: ${reason}`, { cause: error })
    } finally {
      clearTimeout(timer)
      abortSubscription = undefined
    }
    log('GATT AE02 notifications enabled')
    let pending = Promise.resolve()
    return {
      close,
      send(packet: Uint8Array) {
        const bytes = packet.slice()
        pending = pending.then(async () => {
          // ATT's minimum payload is 20 bytes. Chrome does not expose the MTU.
          for (let offset = 0; offset < bytes.length; offset += 20) {
            if (!open) throw new Error('RCSP disconnected')
            await tx.writeValueWithoutResponse(bytes.subarray(offset, offset + 20))
          }
        }).catch(error => {
          log(`GATT AE01 write failed: ${error}`)
          close()
          throw error
        })
        return pending
      },
    }
  } catch (error) {
    close()
    throw error
  }
}
