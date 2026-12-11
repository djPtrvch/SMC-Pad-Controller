import { afterEach, expect, it, vi } from 'vitest'
import { diagnoseRcsp, transferUfw } from './rcsp-ota'

const mocks = vi.hoisted(() => ({
  disconnected: () => {},
  connections: [] as BluetoothDevice[],
  outOfBounds: false,
  resumed: [] as string[],
  starts: 0,
}))

vi.mock('./rcsp-gatt', () => ({
  connectRcsp: async (device: BluetoothDevice, _receive: unknown, disconnected: () => void) => {
    mocks.connections.push(device)
    mocks.disconnected = disconnected
    return { close: disconnected, send: vi.fn() }
  },
}))

vi.mock('./vendor/jieli/jl_ota_2.2.0_ota.esm.js', () => ({
  BluetoothDevice: class { constructor(public deviceId: string) {} },
  OtaConfig: class {},
  OtaLog: { setLogOption() {} },
  OTAWrapper: class {
    isRCSPInit() { return Promise.resolve(true) }
    getDeviceInfo(peer: { deviceId: string }) {
      return {
        mandatoryUpgradeFlag: peer.deviceId === 'same-device' ? 0 : 1,
        edrAddr: peer.deviceId === 'another-device' ? '01:02:03:04:05:07' : '01:02:03:04:05:06',
      }
    }
    onConnectStateSuccess() {}
    onConnectStateDisconnect() {}
    release() {}
    startOTA(_device: unknown, _config: unknown, cb: {
      onStartOTA(): void
      onReadData(offset: number, size: number): Uint8Array | undefined
      onNeedReconnect(info: unknown, callback: { onResult(id: string): void }): void
      onStopOTA(): void
    }) {
      mocks.starts++
      cb.onStartOTA()
      if (mocks.outOfBounds) {
        expect(cb.onReadData(2, 4)).toBeUndefined()
        return
      }
      expect(cb.onReadData(0, 2)).toEqual(Uint8Array.of(10, 20))
      mocks.disconnected()
      cb.onNeedReconnect({}, { onResult(id) {
        mocks.resumed.push(id)
        expect(cb.onReadData(2, 2)).toEqual(Uint8Array.of(30, 40))
        cb.onStopOTA()
      } })
    }
  },
}))

const controller = { id: 'same-device' } as BluetoothDevice

afterEach(() => {
  vi.unstubAllGlobals()
  mocks.connections.length = 0
  mocks.resumed.length = 0
  mocks.starts = 0
})

function startWithChooser() {
  let show: (choose: (unfiltered?: boolean) => Promise<void>) => void = () => {}
  const ready = new Promise<(unfiltered?: boolean) => Promise<void>>(resolve => { show = resolve })
  const progress = vi.fn()
  const transfer = transferUfw(controller, Uint8Array.of(10, 20, 30, 40), progress, vi.fn(),
    choose => { if (choose) show(choose) })
  return { transfer, ready, progress }
}

it('hands the verified new Bluetooth identity to the existing OTA session', async () => {
  const loader = { id: 'loader-device' }
  const requestDevice = vi.fn(async () => loader)
  vi.stubGlobal('navigator', { bluetooth: { requestDevice } })
  const { transfer, ready, progress } = startWithChooser()
  await (await ready)()
  await transfer
  expect(requestDevice).toHaveBeenCalledWith({
    filters: [{ manufacturerData: [{
      companyIdentifier: 0x05d6,
      dataPrefix: Uint8Array.of(0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6),
      mask: Uint8Array.of(0, 0, 0, 0, 0, 255, 255, 255, 255, 255, 255),
    }] }],
    optionalServices: [0xae00],
  })
  expect(mocks.connections).toEqual([controller, loader])
  expect(mocks.resumed).toEqual(['loader-device'])
  expect(mocks.starts).toBe(1)
  expect(progress).toHaveBeenCalledWith(0, true)
})

it('rejects a different controller or application and keeps the same transfer available', async () => {
  const requestDevice = vi.fn()
    .mockResolvedValueOnce({ id: 'another-device' })
    .mockResolvedValueOnce(controller)
    .mockResolvedValueOnce({ id: 'loader-device' })
  vi.stubGlobal('navigator', { bluetooth: { requestDevice } })
  const { transfer, ready } = startWithChooser()
  const choose = await ready
  await expect(choose(true)).rejects.toThrow('does not match')
  await expect(choose(true)).rejects.toThrow('not waiting')
  expect(mocks.resumed).toEqual([])
  await choose(true)
  await transfer
  expect(mocks.resumed).toEqual(['loader-device'])
  expect(mocks.starts).toBe(1)
})

it('fails the transfer if the loader asks for bytes outside the image', async () => {
  mocks.outOfBounds = true
  try {
    await expect(transferUfw(controller, new Uint8Array(4), vi.fn(), vi.fn(), vi.fn())).rejects.toThrow('outside')
  } finally {
    mocks.outOfBounds = false
  }
})

it('stops after initialization in read-only mode', async () => {
  const log = vi.fn()
  await diagnoseRcsp(controller, log)
  expect(log).toHaveBeenCalledWith(expect.stringContaining('Read-only check complete'))
  expect(log).not.toHaveBeenCalledWith(expect.stringContaining('SDK started OTA'))
})
