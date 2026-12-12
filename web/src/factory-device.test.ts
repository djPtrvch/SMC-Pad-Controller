import { afterEach, expect, it, vi } from 'vitest'
import { BLE_SERVICE } from './device'
import { factoryVersion } from './factory-device'
import { CMD, REPLY, sysex } from './protocol'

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
