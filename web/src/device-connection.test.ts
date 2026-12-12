import { afterEach, expect, it, vi } from 'vitest'
import { BLE_CHAR, BLE_SERVICE, Device, DeviceDisconnected, bluetoothLink, chooseSettingsDevice, pairMidiPorts } from './device'
import { CMD, EV, REPLY, Side, sysex } from './protocol'
import { app, attach, detach, releaseBluetoothSettings } from './state'
import { SimDevice } from './sim'

afterEach(() => {
  for (const unit of app.units) detach(unit)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

class Characteristic extends EventTarget {
  properties = { write: true }
  value?: DataView
  startNotifications = vi.fn(async () => this)
  writeValueWithoutResponse = vi.fn(async (_bytes: Uint8Array) => {})
  writeValueWithResponse = vi.fn(async (_bytes: Uint8Array) => {})
  notify(chunk: Uint8Array) {
    this.value = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    this.dispatchEvent(new Event('characteristicvaluechanged'))
  }
}

function gattHarness() {
  vi.stubGlobal('window', globalThis)
  const device = Object.assign(new EventTarget(), { name: 'SMC-PAD', id: 'the-pad' })
  const channels: Characteristic[] = []
  const gatt = {
    connected: false,
    async connect() { this.connected = true; return this },
    disconnect() {
      this.connected = false
      device.dispatchEvent(new Event('gattserverdisconnected'))
    },
    getPrimaryService: vi.fn(async (_id: string) => ({
      getCharacteristic: async (id: string) => {
        expect(id).toBe(BLE_CHAR)
        const channel = new Characteristic()
        channels.push(channel)
        return channel
      },
    })),
  }
  return { device: Object.assign(device, { gatt }) as unknown as BluetoothDevice, gatt, channels }
}

it('drops outstanding writes when GATT disconnects and uses fresh characteristics for Bluetooth Identify', async () => {
  const { device, gatt, channels } = gattHarness()
  const first = new Device(await bluetoothLink(device))
  const disconnect = vi.fn()
  first.onDisconnect = disconnect
  channels[0].writeValueWithResponse.mockImplementationOnce(async () => {
    gatt.disconnect()
    throw new DOMException('GATT Server is disconnected', 'NetworkError')
  })
  const pending = first.identify(true)
  const queued = first.identify(false)
  await Promise.all([
    expect(pending).rejects.toBeInstanceOf(DeviceDisconnected),
    expect(queued).rejects.toBeInstanceOf(DeviceDisconnected),
  ])
  expect(first.connected).toBe(false)
  expect(disconnect).toHaveBeenCalledTimes(1)

  const fresh = new Device(await bluetoothLink(device))
  const live = channels[1]
  expect(gatt.getPrimaryService.mock.calls).toEqual([[BLE_SERVICE], [BLE_SERVICE]])
  expect(live.startNotifications).toHaveBeenCalledOnce()
  first.close()
  expect(fresh.connected).toBe(true)

  const events = vi.fn()
  fresh.listeners.add(events)
  live.writeValueWithResponse.mockImplementation(async () => {
    const ack = sysex(CMD.IDENTIFY | REPLY, [0])
    live.notify(ack.slice(0, 3))
    live.notify(ack.slice(3))
  })
  await fresh.identify(true)
  channels[0].notify(sysex(EV.IDENTIFY, [0, 2, 88]))
  expect(events).not.toHaveBeenCalled()
  live.notify(sysex(EV.IDENTIFY, [0, 2, 88]))
  expect(events).toHaveBeenCalledWith({ kind: 'identify', control: 'pad', index: 2, value: 88 })
  await fresh.identify(false)
  expect(live.writeValueWithResponse.mock.calls).toEqual([[sysex(CMD.IDENTIFY, [1])], [sysex(CMD.IDENTIFY, [0])]])
  expect(live.writeValueWithoutResponse).not.toHaveBeenCalled()
  fresh.close()
})

it('fails disconnected notification setup without waiting for the GATT request to settle', async () => {
  const { device, gatt } = gattHarness()
  gatt.getPrimaryService.mockImplementationOnce(async () => ({
    getCharacteristic: async () => {
      const channel = new Characteristic()
      channel.startNotifications.mockImplementationOnce(() => {
        gatt.disconnect()
        return new Promise(() => {})
      })
      return channel
    },
  }))
  await expect(bluetoothLink(device)).rejects.toBeInstanceOf(DeviceDisconnected)
})

it('treats only the cancelled chooser as a normal return', async () => {
  const requestDevice = vi.fn()
    .mockRejectedValueOnce(new DOMException('User cancelled', 'NotFoundError'))
    .mockRejectedValueOnce(new DOMException('Permission denied', 'SecurityError'))
  vi.stubGlobal('navigator', { bluetooth: { requestDevice } })
  await expect(chooseSettingsDevice()).resolves.toBeUndefined()
  await expect(chooseSettingsDevice()).rejects.toThrow('Permission denied')
})

function midiInput(id: string, name = 'SMC-PAD') {
  return Object.assign(new EventTarget(), { id, name, manufacturer: 'M-VAVE' }) as unknown as MIDIInput
}

function midiOutput(id: string, input?: MIDIInput, name = 'SMC-PAD') {
  return {
    id, name, manufacturer: 'M-VAVE', send: vi.fn((bytes: Uint8Array) => {
      expect(bytes).toEqual(sysex(CMD.HELLO))
      input?.dispatchEvent(Object.assign(new Event('midimessage'), {
        data: sysex(CMD.HELLO | REPLY, [0, 0, 8, 1, 3, Side.RIGHT, 0, 4, 0, 0, 0, 1]),
      }))
    }),
  } as unknown as MIDIOutput
}

it('finds each physical Master on Android even when all virtual ports share the product name', async () => {
  vi.useFakeTimers()
  const first = midiInput('in-1')
  const second = midiInput('in-2')
  const outA = midiOutput('out-1', first)
  const outB = midiOutput('out-2', second)
  const result = pairMidiPorts(
    [midiInput('private-a'), second, midiInput('mcp-a'), first, midiInput('private-b'), midiInput('mcp-b')],
    [midiOutput('mcp-b'), outA, midiOutput('private-b'), outB, midiOutput('private-a'), midiOutput('mcp-a')],
  )
  await vi.runAllTimersAsync()
  expect(await result).toEqual([
    { name: 'SMC-PAD', input: first, output: outA },
    { name: 'SMC-PAD', input: second, output: outB },
  ])
})

it('selects the named Master and leaves Private and MCP alone', async () => {
  const input = midiInput('main-in', 'SMC-PAD-Master')
  const output = midiOutput('main-out', input, 'SMC-PAD-Master')
  const privateOut = midiOutput('private-out', undefined, 'SMC-PAD-Private')
  const mcpOut = midiOutput('mcp-out', undefined, 'SMC-PAD-MCP')
  const result = await pairMidiPorts(
    [midiInput('private-in', 'SMC-PAD-Private'), input, midiInput('mcp-in', 'SMC-PAD-MCP')],
    [mcpOut, output, privateOut],
  )
  expect(result).toEqual([{ name: 'SMC-PAD', input, output }])
  expect(privateOut.send).not.toHaveBeenCalled()
  expect(mcpOut.send).not.toHaveBeenCalled()
})

it('binds devices to their reported side and only releases the settings session for the OTA target', async () => {
  const { device } = gattHarness()
  const first = Object.assign(new SimDevice(Side.RIGHT), { bluetoothDevice: device })
  const right = new Device(first)
  await attach(right, null)
  await expect(attach(new Device(new SimDevice(Side.RIGHT)), null)).rejects.toThrow('right side')
  expect(app.units[Side.RIGHT].dev).toBe(right)
  expect(app.units[Side.LEFT].dev).toBeNull()
  releaseBluetoothSettings('some-other-pad')
  expect(right.connected).toBe(true)
  releaseBluetoothSettings(device.id)
  expect(app.units[Side.RIGHT].dev).toBeNull()
})

it('restores the active Identify state and routes pad events after a settings reconnect', async () => {
  vi.stubGlobal('window', globalThis)
  const bluetooth = { id: 'identified-right', name: 'JAMboPAD' } as BluetoothDevice
  const first = Object.assign(new SimDevice(Side.RIGHT), { bluetoothDevice: bluetooth, onDisconnect: undefined as (() => void) | undefined })
  const previous = new Device(first)
  await attach(previous, null)
  await previous.identify(true)
  app.units[Side.RIGHT].identify = true
  first.onDisconnect?.()
  expect(app.units[Side.RIGHT].dev).toBeNull()

  const next = Object.assign(new SimDevice(Side.RIGHT), { bluetoothDevice: bluetooth })
  const send = vi.spyOn(next, 'send')
  const current = new Device(next)
  await attach(current, null)
  expect(send).toHaveBeenCalledWith(sysex(CMD.MONITOR, [0]))
  expect(send).toHaveBeenCalledWith(sysex(CMD.IDENTIFY, [1]))
  expect(app.units[Side.RIGHT].identify).toBe(true)
  next.hit(2, 0.5)
  await vi.waitFor(() => expect(app.flash.has(`${Side.RIGHT}:2`)).toBe(true))
  await current.identify(false)
  expect(send).toHaveBeenLastCalledWith(sysex(CMD.IDENTIFY, [0]))
})
