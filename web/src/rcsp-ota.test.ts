import { expect, it, vi } from 'vitest'
import { diagnoseRcsp, transferUfw } from './rcsp-ota'

const mocks = vi.hoisted(() => ({
  disconnected: () => {},
  connections: [] as BluetoothDevice[],
  outOfBounds: false,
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
    onConnectStateSuccess() {}
    onConnectStateDisconnect() {}
    release() {}
    startOTA(_device: unknown, _config: unknown, cb: {
      onStartOTA(): void
      onReadData(offset: number, size: number): Uint8Array | undefined
      onNeedReconnect(info: unknown, callback: { onResult(id: string): void }): void
      onStopOTA(): void
    }) {
      cb.onStartOTA()
      if (mocks.outOfBounds) {
        expect(cb.onReadData(2, 4)).toBeUndefined()
        return
      }
      expect(cb.onReadData(0, 2)).toEqual(Uint8Array.of(10, 20))
      mocks.disconnected()
      cb.onNeedReconnect({}, { onResult(id) {
        expect(id).toBe('same-device')
        expect(cb.onReadData(2, 2)).toEqual(Uint8Array.of(30, 40))
        cb.onStopOTA()
      } })
    }
  },
}))

const controller = { id: 'same-device' } as BluetoothDevice

it('reuses the Bluetooth grant across the loader reboot', async () => {
  const progress = vi.fn()
  await transferUfw(controller, Uint8Array.of(10, 20, 30, 40), progress)
  expect(mocks.connections).toEqual([controller, controller])
  expect(progress).toHaveBeenCalledWith(0, true)
})

it('fails the transfer if the loader asks for bytes outside the image', async () => {
  mocks.outOfBounds = true
  try {
    await expect(transferUfw(controller, new Uint8Array(4), vi.fn())).rejects.toThrow('outside')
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
