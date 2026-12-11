import { BLE_CHAR, BLE_SERVICE } from './device'
import { parseSysex, sysex } from './protocol'
import { makePacket, parsePacket } from './sinco'

export async function factoryVersion(device: BluetoothDevice, factory: boolean, keepConnected = false) {
  if (!device.gatt) throw new Error('Bluetooth GATT is unavailable')
  const gatt = device.gatt.connected ? device.gatt : await device.gatt.connect()
  let verified = false
  let notification: BluetoothRemoteGATTCharacteristic | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let listener: EventListener = () => {}
  try {
    const service = await gatt.getPrimaryService(factory ? BLE_SERVICE : 0xae40)
    const tx = await service.getCharacteristic(factory ? BLE_CHAR : 0xae41)
    const rx = await service.getCharacteristic(factory ? BLE_CHAR : 0xae42)
    notification = rx
    const reply = new Promise<string>(resolve => {
      const received: number[] = []
      listener = () => {
        if (!rx.value || received.length + rx.value.byteLength > 256) return
        for (let i = 0; i < rx.value.byteLength; i++) received.push(rx.value.getUint8(i))
        const data = Uint8Array.from(received)
        if (factory) {
          const msg = parseSysex(data)
          if (msg?.cmd === 0x41 && msg.data.length >= 5 && msg.data[0] === 0)
            resolve(Array.from(msg.data.subarray(1, 4)).join('.'))
        }
        if (!factory || data[0] === 0x00) {
          const msg = parsePacket(data)
          if (msg?.ok && msg.cmd === 0x11)
            resolve(new TextDecoder().decode(msg.body).split('\0')[0])
        }
      }
      rx.addEventListener('characteristicvaluechanged', listener)
    })
    await rx.startNotifications()
    await tx.writeValueWithoutResponse(new Uint8Array(makePacket(0x11)))
    if (factory) await tx.writeValueWithoutResponse(new Uint8Array(sysex(1)))
    const version = await Promise.race([reply, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Controller did not report its firmware version')), 3500)
    })])
    verified = true
    return version
  } finally {
    clearTimeout(timer)
    notification?.removeEventListener('characteristicvaluechanged', listener)
    if (!verified || !keepConnected) gatt.disconnect()
  }
}
