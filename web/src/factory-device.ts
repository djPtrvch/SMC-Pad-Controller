import { BLE_CHAR, BLE_SERVICE, DeviceDisconnected, midiAccess, startGattNotifications, type Device } from './device'
import { withBleDeadline } from './ble-deadline'
import { CMD, parseSysex, REPLY, sysex } from './protocol'
import { makePacket, parsePacket } from './sinco'

const STOCK_SERVICE = '0000ae40-0000-1000-8000-00805f9b34fb'
const RCSP_SERVICE = '0000ae00-0000-1000-8000-00805f9b34fb'

// AE00 identifies a candidate only. RCSP still has to authenticate and confirm
// the mandatory loader flags before the UI offers recovery.
export class FactoryLoaderCandidate extends Error {}

export function isFirmwareUpdateAvailable(installed: string, target: string): boolean {
  const version = /^\d+\.\d+\.\d+$/
  if (!version.test(installed) || !version.test(target)) return false

  const current = installed.split('.').map(Number)
  const next = target.split('.').map(Number)
  for (let i = 0; i < current.length; i++) {
    if (next[i] !== current[i]) return next[i] > current[i]
  }
  return false
}

export async function versionBeforeOta(device: BluetoothDevice, expected: string, usbReply: boolean, settings?: Device) {
  if (settings) {
    if (settings.link.bluetoothDevice !== device || !settings.connected) throw new DeviceDisconnected()
    // The settings session already receives HELLO replies on this characteristic.
    return (await settings.hello()).fw
  }
  return factoryVersion(device, expected !== 'SMC-PAD_005', true, usbReply)
}

export async function factoryVersion(
  device: BluetoothDevice, customService: boolean | undefined, keepConnected = false,
  usbReply = false, timeoutMs = 5000,
) {
  const gatt = device.gatt
  if (!gatt) throw new Error('Bluetooth GATT is unavailable')
  let connecting = false
  let reuseConnection = false
  let stage = 'connecting to controller'
  const cleanup: (() => void)[] = []
  try {
    const version = await withBleDeadline(timeoutMs, () => stage, async signal => {
      if (!gatt.connected) {
        connecting = true
        try { await gatt.connect() } finally { connecting = false }
      }
      signal.throwIfAborted()
      stage = 'discovering firmware service'
      const services = customService === undefined ? await gatt.getPrimaryServices() : undefined
      signal.throwIfAborted()
      const custom = customService ?? services?.some(service => service.uuid === BLE_SERVICE) ?? false
      const serviceId = custom ? BLE_SERVICE : STOCK_SERVICE
      const discovered = services?.find(item => item.uuid === serviceId)
      if (!gatt.connected) throw new DeviceDisconnected()
      if (services && !discovered && services.some(service => service.uuid === RCSP_SERVICE))
        throw new FactoryLoaderCandidate('RCSP found without a firmware version service')
      const service = discovered ?? await gatt.getPrimaryService(serviceId)
      signal.throwIfAborted()
      const tx = await service.getCharacteristic(custom ? BLE_CHAR : 0xae41)
      signal.throwIfAborted()
      const rx = custom ? tx : await service.getCharacteristic(0xae42)
      signal.throwIfAborted()
      let respond = (_version: string) => {}
      const reply = new Promise<string>(resolve => { respond = resolve })
      let received = new Uint8Array(0)
      const onNotify = () => {
        if (!rx.value) return
        const chunk = new Uint8Array(rx.value.buffer, rx.value.byteOffset, rx.value.byteLength)
        if (chunk[0] === 0xf0 || chunk[0] === 0 && chunk[1] === 0x59) received = new Uint8Array(0)
        if (received.length + chunk.length > 256) return
        const next = new Uint8Array(received.length + chunk.length)
        next.set(received)
        next.set(chunk, received.length)
        received = next
        const hello = custom ? helloVersion(next) : undefined
        if (hello) respond(hello)
        const packet = parsePacket(next)
        if (packet?.ok && packet.cmd === 0x11)
          respond(new TextDecoder().decode(packet.body).split('\0')[0])
      }
      if (!custom || !usbReply) {
        rx.addEventListener('characteristicvaluechanged', onNotify)
        cleanup.push(() => rx.removeEventListener('characteristicvaluechanged', onNotify))
        stage = 'enabling firmware version notifications'
        await startGattNotifications(rx, signal)
        signal.throwIfAborted()
        if (!gatt.connected) throw new DeviceDisconnected()
      }
      let helloSent = false
      if (custom && usbReply) {
        stage = 'opening USB MIDI for the JAMboPAD 0.8.0 reply'
        const midi = await midiAccess()
        signal.throwIfAborted()
        const onMidi = (event: Event) => {
          const bytes = (event as MIDIMessageEvent).data
          if (helloSent && bytes && helloVersion(new Uint8Array(bytes)) === '0.8.0') respond('0.8.0')
        }
        for (const input of midi.inputs.values()) {
          input.addEventListener('midimessage', onMidi)
          cleanup.push(() => input.removeEventListener('midimessage', onMidi))
        }
      }
      stage = custom ? 'sending JAMboPAD HELLO' : 'sending SINCO version query'
      helloSent = custom
      await tx.writeValueWithoutResponse(custom ? sysex(CMD.HELLO) : new Uint8Array(makePacket(0x11)))
      signal.throwIfAborted()
      if (custom && !usbReply) {
        // The factory safe-mode responder speaks SINCO on the same service.
        await tx.writeValueWithoutResponse(new Uint8Array(makePacket(0x11)))
        signal.throwIfAborted()
      }
      stage = custom
        ? usbReply ? 'waiting for the JAMboPAD 0.8.0 HELLO on USB MIDI' : 'waiting for JAMboPAD HELLO'
        : 'waiting for SINCO firmware version'
      return reply
    })
    reuseConnection = true
    return version
  } catch (error) {
    if (error instanceof FactoryLoaderCandidate) reuseConnection = true
    throw error
  } finally {
    cleanup.forEach(remove => remove())
    if ((!reuseConnection || !keepConnected) && (gatt.connected || connecting)) gatt.disconnect()
  }
}

function helloVersion(bytes: Uint8Array) {
  const msg = parseSysex(bytes)
  if (msg?.cmd === (CMD.HELLO | REPLY) && msg.data.length >= 5 && msg.data[0] === 0)
    return Array.from(msg.data.subarray(1, 4)).join('.')
}
