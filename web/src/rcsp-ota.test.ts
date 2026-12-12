import { afterEach, expect, it, vi } from 'vitest'
import { diagnoseRcsp, restoreStockFromLoader, transferUfw } from './rcsp-ota'

const mocks = vi.hoisted(() => ({
  disconnected: () => {},
  connections: [] as BluetoothDevice[],
  outOfBounds: false,
  resumed: [] as string[],
  starts: 0,
  recovery: false,
  authOk: true,
  automaticMode: false,
  emitSdkLog: (_message: string) => {},
  factoryImage: vi.fn(async () => Uint8Array.of(10, 20, 30, 40)),
}))

vi.mock('./stock-image', () => ({ readStock005: mocks.factoryImage }))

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
  OtaLog: {
    setLogOption(option: { output(level: string, module: string, tag: string, message: string): void }) {
      mocks.emitSdkLog = message => option.output('i', '', '', message)
    },
  },
  OTAWrapper: class {
    isRCSPInit() { return Promise.resolve(true) }
    getDeviceInfo(peer: { deviceId: string }) {
      return {
        mandatoryUpgradeFlag: peer.deviceId === 'same-device' && !mocks.automaticMode ? 0 : 1,
        isNeedBootLoader: false,
        isSupportDoubleBackup: false,
        edrAddr: peer.deviceId === 'another-device' ? '01:02:03:04:05:07' : '01:02:03:04:05:06',
      }
    }
    onConnectStateSuccess() { mocks.emitSdkLog(mocks.authOk ? ' 认证成功' : ' 认证失败') }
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
      if (mocks.recovery) {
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
  mocks.recovery = false
  mocks.authOk = true
  mocks.automaticMode = false
  mocks.factoryImage.mockClear()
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
  await expect(choose(true)).rejects.toThrow('OTA loader mode')
  expect(mocks.resumed).toEqual([])
  await choose(true)
  await transfer
  expect(mocks.resumed).toEqual(['loader-device'])
  expect(mocks.starts).toBe(1)
})

function advertisedController(match: boolean) {
  const dev = Object.assign(new EventTarget(), {
    id: 'same-device',
    async watchAdvertisements({ signal }: { signal: AbortSignal }) {
      const bytes = Uint8Array.of(7, 7, 7, 7, 7, 1, 2, 3, 4, 5, match ? 6 : 99)
      const event = Object.assign(new Event('advertisementreceived'), {
        manufacturerData: new Map([[0x05d6, new DataView(bytes.buffer)]]),
      })
      dev.dispatchEvent(event)
      if (match) mocks.automaticMode = true
      else if (!signal.aborted) throw new Error('browser could not continue scanning')
    },
  })
  return dev as unknown as BluetoothDevice
}

it('uses a matching loader advertisement on the existing permission without asking the user', async () => {
  const device = advertisedController(true)
  const chooser = vi.fn()
  await transferUfw(device, Uint8Array.of(10, 20, 30, 40), vi.fn(), vi.fn(), chooser)
  expect(mocks.connections).toEqual([device, device])
  expect(mocks.resumed).toEqual([device.id])
  expect(mocks.starts).toBe(1)
  expect(chooser.mock.calls.flat().every(arg => arg === null)).toBe(true)
})

it('offers the manual chooser when automatic discovery cannot verify a loader', async () => {
  const device = advertisedController(false)
  let show: (choose: (unfiltered?: boolean) => Promise<void>) => void = () => {}
  const ready = new Promise<(unfiltered?: boolean) => Promise<void>>(resolve => { show = resolve })
  const loader = { id: 'loader-device' }
  vi.stubGlobal('navigator', { bluetooth: { requestDevice: vi.fn(async () => loader) } })
  const transfer = transferUfw(device, Uint8Array.of(10, 20, 30, 40), vi.fn(), vi.fn(),
    choose => { if (choose) show(choose) })
  const choose = await ready
  expect(mocks.connections).toEqual([device])
  await choose()
  await transfer
  expect(mocks.connections).toEqual([device, loader])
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
