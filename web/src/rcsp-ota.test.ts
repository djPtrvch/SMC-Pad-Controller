import { afterEach, expect, it, vi } from 'vitest'
import { diagnoseRcsp, installFromFactoryLoader, restoreStockFromLoader, transferUfw, type SelectLoader } from './rcsp-ota'

const mocks = vi.hoisted(() => ({
  disconnected: () => {},
  connections: [] as BluetoothDevice[],
  outOfBounds: false,
  resumed: [] as string[],
  starts: 0,
  startedPeers: [] as string[],
  otaError: (_code: number, _message: string) => {},
  recovery: false,
  authOk: true,
  emitSdkLog: (_message: string) => {},
  factoryImage: vi.fn(async () => Uint8Array.of(10, 20, 30, 40)),
}))

vi.mock('./stock-image', () => ({ readStock005: mocks.factoryImage }))

vi.mock('./rcsp-gatt', () => ({
  connectRcsp: async (device: BluetoothDevice, _receive: unknown, disconnected: () => void) => {
    mocks.connections.push(device)
    if (device.id === 'offline-loader') throw new Error('GATT Server is disconnected')
    mocks.disconnected = disconnected
    return { close: disconnected, send: vi.fn() }
  },
}))

vi.mock('./vendor/jieli/jl_ota_2.2.0_ota.esm.js', () => ({
  BluetoothDevice: class { constructor(public deviceId: string) {} },
  OtaConfig: class {},
  OtaError: { ERR_OTA_RECONNECT_DEVICE_TIMEOUT: 24592 },
  OtaLog: {
    setLogOption(option: { output(level: string, module: string, tag: string, message: string): void }) {
      mocks.emitSdkLog = message => option.output('i', '', '', message)
    },
  },
  OTAWrapper: class {
    isRCSPInit() { return Promise.resolve(true) }
    getDeviceInfo(peer: { deviceId: string }) {
      return {
        mandatoryUpgradeFlag: peer.deviceId === 'same-device' ? 0 : 1,
        isNeedBootLoader: false,
        isSupportDoubleBackup: false,
        edrAddr: peer.deviceId === 'another-device' ? '01:02:03:04:05:07' : '01:02:03:04:05:06',
      }
    }
    onConnectStateSuccess() { mocks.emitSdkLog(mocks.authOk ? ' 认证成功' : ' 认证失败') }
    onConnectStateDisconnect() {}
    release() {}
    startOTA(device: { deviceId: string }, _config: unknown, cb: {
      onStartOTA(): void
      onReadData(offset: number, size: number): Uint8Array | undefined
      onNeedReconnect(info: unknown, callback: { onResult(id: string): void }): void
      onStopOTA(): void
      onError(code: number, message: string): void
    }) {
      mocks.starts++
      mocks.startedPeers.push(device.deviceId)
      mocks.otaError = cb.onError
      cb.onStartOTA()
      if (mocks.outOfBounds) {
        expect(cb.onReadData(2, 4)).toBeUndefined()
        return
      }
      expect(cb.onReadData(0, 2)).toEqual(Uint8Array.of(10, 20))
      if (mocks.recovery || device.deviceId === 'loader-device') {
        cb.onStopOTA()
        return
      }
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
  mocks.startedPeers.length = 0
  mocks.recovery = false
  mocks.authOk = true
  vi.useRealTimers()
  mocks.factoryImage.mockClear()
})

function startWithChooser(device = controller) {
  let show: (choose: SelectLoader) => void = () => {}
  const ready = new Promise<SelectLoader>(resolve => { show = resolve })
  const progress = vi.fn()
  const transfer = transferUfw(device, Uint8Array.of(10, 20, 30, 40), progress, vi.fn(),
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
  expect(requestDevice).toHaveBeenCalledWith({ acceptAllDevices: true, optionalServices: [0xae00] })
  expect(mocks.connections).toEqual([controller, loader])
  expect(mocks.resumed).toEqual(['loader-device'])
  expect(mocks.starts).toBe(1)
  expect(progress).toHaveBeenCalledWith(0, true)
})

it('reconnects a permitted loader without opening the picker', async () => {
  const loader = { id: 'loader-device', name: 'SMC Pad' }
  const requestDevice = vi.fn()
  vi.stubGlobal('navigator', { bluetooth: { requestDevice, getDevices: async () => [loader] } })
  const choose = vi.fn()
  await transferUfw(controller, Uint8Array.of(10, 20, 30, 40), vi.fn(), vi.fn(), choose)
  expect(requestDevice).not.toHaveBeenCalled()
  expect(mocks.connections).toEqual([controller, loader])
  expect(mocks.resumed).toEqual(['loader-device'])
  expect(choose.mock.calls.every(([select]) => select === null)).toBe(true)
})

it('offers the full picker after rejecting an authorized loader with a different identity', async () => {
  const wrong = { id: 'another-device', name: 'SMC Pad' }
  const loader = { id: 'loader-device' }
  const requestDevice = vi.fn(async () => loader)
  vi.stubGlobal('navigator', { bluetooth: { requestDevice, getDevices: async () => [wrong] } })
  const { transfer, ready } = startWithChooser()
  expect(mocks.resumed).toEqual([])
  await (await ready)()
  await transfer
  expect(requestDevice).toHaveBeenCalledWith({ acceptAllDevices: true, optionalServices: [0xae00] })
  expect(mocks.connections).toEqual([controller, wrong, loader])
  expect(mocks.resumed).toEqual(['loader-device'])
})

it('rejects a different controller or application and keeps the same transfer available', async () => {
  const requestDevice = vi.fn()
    .mockResolvedValueOnce({ id: 'another-device' })
    .mockResolvedValueOnce(controller)
    .mockResolvedValueOnce({ id: 'loader-device' })
  vi.stubGlobal('navigator', { bluetooth: { requestDevice } })
  const { transfer, ready } = startWithChooser()
  const choose = await ready
  await expect(choose()).rejects.toThrow('does not match')
  await expect(choose()).rejects.toThrow('OTA loader mode')
  expect(mocks.resumed).toEqual([])
  await choose()
  await transfer
  expect(mocks.resumed).toEqual(['loader-device'])
  expect(mocks.starts).toBe(1)
})

it('offers manual selection immediately, keeps the same transfer through cancellation and an extended wait', async () => {
  vi.useFakeTimers()
  const scan = vi.fn()
  const device = { ...controller, watchAdvertisements: scan }
  const loader = { id: 'loader-device' }
  const requestDevice = vi.fn()
    .mockRejectedValueOnce(new DOMException('User cancelled', 'NotFoundError'))
    .mockResolvedValueOnce(loader)
  vi.stubGlobal('navigator', { bluetooth: { requestDevice } })
  const { transfer, ready } = startWithChooser(device)
  const choose = await ready
  expect(scan).not.toHaveBeenCalled()
  expect(requestDevice).not.toHaveBeenCalled()
  expect(await choose()).toBe(false)
  await vi.advanceTimersByTimeAsync(9 * 60 * 1000)
  expect(mocks.connections).toEqual([device])
  expect(await choose()).toBe(true)
  await transfer
  expect(requestDevice).toHaveBeenLastCalledWith({ acceptAllDevices: true, optionalServices: [0xae00] })
  expect(mocks.starts).toBe(1)
})

it('can end the manual chooser without resuming or writing to another device', async () => {
  let cancel: () => void = () => {}
  let show: () => void = () => {}
  const ready = new Promise<void>(resolve => { show = resolve })
  const transfer = transferUfw(controller, Uint8Array.of(10, 20, 30, 40), vi.fn(), vi.fn(),
    (choose, stop) => {
      if (choose && stop) {
        cancel = stop
        show()
      }
    })
  await ready
  cancel()
  await expect(transfer).rejects.toThrow('Stopped waiting for the factory loader')
  expect(mocks.resumed).toEqual([])
})

it('continues in the verified loader without re-running stage one after the SDK reconnect expires', async () => {
  const requestDevice = vi.fn(async () => ({ id: 'loader-device' }))
  vi.stubGlobal('navigator', { bluetooth: { requestDevice } })
  const { transfer, ready } = startWithChooser()
  const choose = await ready
  mocks.otaError(24592, 'Reconnect device timeout')
  expect(await choose()).toBe(true)
  await transfer
  expect(mocks.startedPeers).toEqual(['same-device', 'loader-device'])
  expect(mocks.resumed).toEqual([])
})

it('fails the transfer if the loader asks for bytes outside the image', async () => {
  mocks.outOfBounds = true
  try {
    await expect(transferUfw(controller, new Uint8Array(4), vi.fn(), vi.fn(), vi.fn())).rejects.toThrow('outside')
  } finally {
    mocks.outOfBounds = false
  }
})

it('opens the same chooser again after a failed GATT connection', async () => {
  const requestDevice = vi.fn()
    .mockResolvedValueOnce({ id: 'offline-loader' })
    .mockResolvedValueOnce({ id: 'loader-device' })
  const getDevices = vi.fn()
  vi.stubGlobal('navigator', { bluetooth: { requestDevice, getDevices } })
  const { transfer, ready } = startWithChooser()
  const choose = await ready
  expect(getDevices).toHaveBeenCalledOnce()
  await expect(choose()).rejects.toThrow('disconnected')
  expect(await choose()).toBe(true)
  await transfer
  expect(requestDevice.mock.calls).toEqual([
    [{ acceptAllDevices: true, optionalServices: [0xae00] }],
    [{ acceptAllDevices: true, optionalServices: [0xae00] }],
  ])
  expect(mocks.resumed).toEqual(['loader-device'])
  expect(mocks.starts).toBe(1)
})

it('stops after initialization in read-only mode', async () => {
  const log = vi.fn()
  await diagnoseRcsp(controller, log)
  expect(log).toHaveBeenCalledWith(expect.stringContaining('Read-only check complete'))
  expect(log).not.toHaveBeenCalledWith(expect.stringContaining('SDK started OTA'))
})

const factoryLoader = { id: 'loader-device', name: 'SMC Pad' } as BluetoothDevice

it('checks factory loader status and authentication without starting OTA', async () => {
  const report = await diagnoseRcsp(factoryLoader, vi.fn(), true)
  expect(report?.info?.mandatoryUpgradeFlag).toBe(1)
  expect(report?.authenticated).toBe(true)
  expect(mocks.starts).toBe(0)
})

it('starts direct recovery with the verified factory file and no stage-one handoff', async () => {
  mocks.recovery = true
  const stock = new Blob()
  await restoreStockFromLoader(factoryLoader, stock, vi.fn(), vi.fn())
  expect(mocks.factoryImage).toHaveBeenCalledWith(stock)
  expect(mocks.starts).toBe(1)
  expect(mocks.connections).toEqual([factoryLoader])
  expect(mocks.resumed).toEqual([])
})

it('requires live authentication and mandatory loader status before starting stock recovery', async () => {
  mocks.authOk = false
  await expect(restoreStockFromLoader(factoryLoader, new Blob(), vi.fn(), vi.fn())).rejects.toThrow('authenticated')
  mocks.authOk = true
  await expect(restoreStockFromLoader({ ...controller, name: 'SMC Pad' }, new Blob(), vi.fn(), vi.fn()))
    .rejects.toThrow('mandatory loader')
  expect(mocks.starts).toBe(0)
})

it('accepts a cached JAMboPAD name for the same direct single-bank path', async () => {
  mocks.recovery = true
  const cachedName = { ...factoryLoader, name: 'JAMboPAD' }
  await installFromFactoryLoader(cachedName, Uint8Array.of(10, 20, 30, 40), vi.fn(), vi.fn())
  expect(mocks.starts).toBe(1)
  expect(mocks.resumed).toEqual([])
  expect(mocks.factoryImage).not.toHaveBeenCalled()
})

it('keeps direct installation restricted to the recognised authenticated factory loader', async () => {
  const image = Uint8Array.of(10, 20, 30, 40)
  const install = (loader: BluetoothDevice) => installFromFactoryLoader(loader, image, vi.fn(), vi.fn())
  await expect(install({ ...factoryLoader, name: 'JL_OTA' })).rejects.toThrow('Select the SMC Pad')
  await expect(install({ ...controller, name: 'JAMboPAD' })).rejects.toThrow('mandatory loader')
  mocks.authOk = false
  await expect(install(factoryLoader)).rejects.toThrow('authenticated')
  expect(mocks.starts).toBe(0)
})
