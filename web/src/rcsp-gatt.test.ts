import { afterEach, expect, it, vi } from 'vitest'
import { connectRcsp } from './rcsp-gatt'

function mockGatt(startNotifications: () => Promise<unknown>) {
  const rx = Object.assign(new EventTarget(), { properties: { notify: true }, startNotifications })
  const tx = { properties: { writeWithoutResponse: true }, writeValueWithoutResponse: vi.fn() }
  const server = {
    connected: true,
    getPrimaryService: async () => ({
      getCharacteristic: async (uuid: number) => uuid === 0xae02 ? rx : tx,
    }),
    disconnect: vi.fn(() => { server.connected = false }),
  }
  const device = Object.assign(new EventTarget(), { gatt: { connect: async () => server } })
  return { device: device as unknown as BluetoothDevice, rx, tx, server }
}

afterEach(() => vi.useRealTimers())

it('closes the link on a stuck AE02 subscription and ignores late success', async () => {
  vi.useFakeTimers()
  let finish: (() => void) | undefined
  const { device, tx, server } = mockGatt(() => new Promise<void>(resolve => { finish = resolve }))
  const closed = vi.fn()
  const log = vi.fn()
  const operation = connectRcsp(device, vi.fn(), closed, log)
  const failure = expect(operation).rejects.toThrow('AE02 notification subscription timed out')
  await vi.advanceTimersByTimeAsync(8000)
  await failure
  finish?.()
  expect(server.disconnect).toHaveBeenCalledTimes(1)
  expect(closed).toHaveBeenCalledTimes(1)
  expect(tx.writeValueWithoutResponse).not.toHaveBeenCalled()
  expect(log).not.toHaveBeenCalledWith('GATT AE02 notifications enabled')
})

it('reports a GATT disconnect during subscription without waiting for the timeout', async () => {
  let subscriptionStarted: () => void = () => {}
  const started = new Promise<void>(resolve => { subscriptionStarted = resolve })
  const { device, server } = mockGatt(() => {
    subscriptionStarted()
    return new Promise(() => {})
  })
  const operation = connectRcsp(device, vi.fn(), vi.fn())
  await started
  server.connected = false
  device.dispatchEvent(new Event('gattserverdisconnected'))
  await expect(operation).rejects.toThrow('Bluetooth disconnected during AE02 subscription')
  expect(server.disconnect).toHaveBeenCalledTimes(1)
})

it('enables RCSP after the notification subscription is confirmed', async () => {
  const { device, tx } = mockGatt(async () => {})
  const log = vi.fn()
  const link = await connectRcsp(device, vi.fn(), vi.fn(), log)
  expect(log).toHaveBeenCalledWith('GATT AE02 notifications enabled')
  await link.send(Uint8Array.of(1))
  expect(tx.writeValueWithoutResponse).toHaveBeenCalledWith(Uint8Array.of(1))
  link.close()
})

it('reuses the GATT session from device identification through AE02 setup', async () => {
  const { device, server } = mockGatt(async () => {})
  const connect = vi.fn(async () => server)
  Object.assign(device, { gatt: Object.assign(server, { connect }) })
  const log = vi.fn()
  const closed = vi.fn()
  const link = await connectRcsp(device, vi.fn(), closed, log)
  // Android can dispatch an old disconnect event while the live server is connected.
  device.dispatchEvent(new Event('gattserverdisconnected'))
  expect(closed).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  expect(server.disconnect).not.toHaveBeenCalled()
  expect(log).toHaveBeenCalledWith('GATT reusing controller connection for RCSP')
  link.close()
})

it('delivers serialized 512-byte OTA replies over ATT without reordering or truncating the last fragment', async () => {
  const { device, tx } = mockGatt(async () => {})
  const link = await connectRcsp(device, vi.fn(), vi.fn())
  const payload = Uint8Array.from({ length: 522 }, (_, index) => index & 255)
  const tail = Uint8Array.of(254, 220, 186, 0, 229, 0, 2, 0, 2, 239)
  await Promise.all([link.send(payload), link.send(tail)])
  const fragments = tx.writeValueWithoutResponse.mock.calls.map(([data]) => data as Uint8Array)
  expect(fragments.map(data => data.length)).toEqual([...Array(26).fill(20), 2, 10])
  expect(Uint8Array.from(fragments.flatMap(data => Array.from(data)))).toEqual(
    Uint8Array.from([...payload, ...tail]),
  )
  link.close()
})
