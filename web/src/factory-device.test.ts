import { afterEach, expect, it, vi } from 'vitest'
import { BLE_SERVICE, SettingsServiceMissing, bluetoothLink } from './device'
import { FactoryLoaderCandidate, factoryVersion, isFirmwareUpdateAvailable } from './factory-device'
import { CMD, REPLY, sysex } from './protocol'
import { makePacket } from './sinco'

function mockDevice() {
  const ch = Object.assign(new EventTarget(), {
    startNotifications: vi.fn(async () => {}),
    writeValueWithoutResponse: vi.fn(async (_bytes: Uint8Array) => {}),
    value: undefined as DataView | undefined,
  })
  const service = { uuid: BLE_SERVICE, getCharacteristic: async () => ch }
  const gatt = {
    connected: true,
    getPrimaryServices: async () => [service],
    getPrimaryService: async () => service,
    disconnect: vi.fn(),
  }
  return { ch, gatt, device: { name: 'SMC-PAD', gatt } as unknown as BluetoothDevice }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('uses the discovered JAMboPAD service even if Android retained the stock name', async () => {
  const { device, ch, gatt } = mockDevice()
  ch.writeValueWithoutResponse.mockImplementationOnce(async () => {
    const reply = sysex(CMD.HELLO | REPLY, [0, 0, 8, 1, 3])
    for (const fragment of [reply.slice(0, 4), reply.slice(4)]) {
      ch.value = new DataView(fragment.buffer)
      ch.dispatchEvent(new Event('characteristicvaluechanged'))
    }
  })
  await expect(factoryVersion(device, undefined, true)).resolves.toBe('0.8.1')
  expect(ch.writeValueWithoutResponse).toHaveBeenNthCalledWith(1, sysex(CMD.HELLO))
  expect(gatt.disconnect).not.toHaveBeenCalled()
})

it('times out a pending notification subscription and disconnects without sending HELLO', async () => {
  vi.useFakeTimers()
  const { device, ch, gatt } = mockDevice()
  ch.startNotifications.mockReturnValue(new Promise(() => {}))
  const result = expect(factoryVersion(device, true)).rejects.toThrow('enabling firmware version notifications')
  await vi.advanceTimersByTimeAsync(5000)
  await result
  expect(gatt.disconnect).toHaveBeenCalledOnce()
  expect(ch.writeValueWithoutResponse).not.toHaveBeenCalled()
})

it('identifies stock by its SINCO reply and reuses AE42 on the same connection', async () => {
  const { ch, gatt, device } = mockDevice()
  const stock = { uuid: '0000ae40-0000-1000-8000-00805f9b34fb', getCharacteristic: async () => ch }
  gatt.getPrimaryServices = async () => [stock]
  gatt.getPrimaryService = async () => stock
  ch.writeValueWithoutResponse.mockImplementation(async request => {
    expect(request).toEqual(new Uint8Array(makePacket(0x11)))
    ch.value = new DataView(makePacket(0x11, new TextEncoder().encode('SMC-PAD_005\0')).buffer)
    ch.dispatchEvent(new Event('characteristicvaluechanged'))
  })
  await expect(factoryVersion(device, undefined, true)).resolves.toBe('SMC-PAD_005')
  await expect(factoryVersion(device, false, true)).resolves.toBe('SMC-PAD_005')
  expect(ch.startNotifications).toHaveBeenCalledOnce()
  expect(gatt.disconnect).not.toHaveBeenCalled()
})

it('hands an AE00-only candidate to RCSP on the existing GATT connection without writing a version query', async () => {
  const { ch, gatt } = mockDevice()
  const device = Object.assign(new EventTarget(), { gatt }) as unknown as BluetoothDevice
  const missing = new DOMException('Service not found', 'NotFoundError')
  gatt.getPrimaryServices = async () => [{ uuid: '0000ae00-0000-1000-8000-00805f9b34fb',
    getCharacteristic: async () => { throw missing } }]
  gatt.getPrimaryService = async () => { throw missing }
  await expect(bluetoothLink(device, true)).rejects.toBeInstanceOf(SettingsServiceMissing)
  await expect(factoryVersion(device, undefined, true)).rejects.toBeInstanceOf(FactoryLoaderCandidate)
  expect(gatt.disconnect).not.toHaveBeenCalled()
  expect(ch.writeValueWithoutResponse).not.toHaveBeenCalled()
})

it('does not classify a missing settings characteristic as a missing settings service', async () => {
  const { gatt } = mockDevice()
  const device = Object.assign(new EventTarget(), { gatt }) as unknown as BluetoothDevice
  const missing = new DOMException('Characteristic not found', 'NotFoundError')
  gatt.getPrimaryService = async () => ({ uuid: BLE_SERVICE, getCharacteristic: async () => { throw missing } })
  await expect(bluetoothLink(device, true)).rejects.toBe(missing)
  expect(gatt.disconnect).toHaveBeenCalledOnce()
})

it('confirms 0.8.0 using the USB response to the selected BLE device’s HELLO', async () => {
  const { device, ch } = mockDevice()
  const input = new EventTarget()
  vi.stubGlobal('navigator', { requestMIDIAccess: async () => ({ sysexEnabled: true, inputs: new Map([['usb', input]]) }) })
  ch.writeValueWithoutResponse.mockImplementationOnce(async request => {
    expect(request).toEqual(sysex(CMD.HELLO))
    const data = sysex(CMD.HELLO | REPLY, [0, 0, 8, 0, 3])
    input.dispatchEvent(Object.assign(new Event('midimessage'), { data }))
  })
  await expect(factoryVersion(device, true, true, true)).resolves.toBe('0.8.0')
  expect(ch.startNotifications).not.toHaveBeenCalled()
})

it.each([
  ['0.8.9', '0.9.0', true],
  ['0.9.0', '0.9.1', true],
  ['0.9.9', '0.9.10', true],
  ['0.9.13', '0.9.14', true],
  ['0.9.13', '0.9.13', false],
  ['0.9.0', '0.9.0', false],
  ['0.9.0', '0.8.9', false],
  ['0.9.10', '0.9.9', false],
  ['0.9.10', '1.0.0', true],
  ['1.0.0', '0.9.10', false],
  ['0.9', '0.9.1', false],
])('offers an OTA update from %s to %s only when the target is newer', (installed, target, available) => {
  expect(isFirmwareUpdateAvailable(installed, target)).toBe(available)
})
