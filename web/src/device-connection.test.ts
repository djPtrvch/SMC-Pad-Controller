import { afterEach, expect, it, vi } from 'vitest'
import { BLE_CHAR, BLE_SERVICE, Device, DeviceDisconnected, bluetoothLink, chooseSettingsDevice, pairMidiPorts } from './device'
import { factoryVersion, versionBeforeOta } from './factory-device'
import { CMD, CTL_BUTTON0, EV, FORMAT_VERSION, REPLY, Side, parseSysex, sysex } from './protocol'
import { connectRcsp } from './rcsp-gatt'
import { app, attach, detach, profileEdited, releaseBluetoothSettings, saveProfiles } from './state'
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

function gattHarness(id = 'the-pad') {
  vi.stubGlobal('window', globalThis)
  const device = Object.assign(new EventTarget(), { name: 'SMC-PAD', id })
  const channels: Characteristic[] = []
  const gatt = {
    connected: false,
    connect: vi.fn(async () => { gatt.connected = true; return gatt }),
    disconnect: vi.fn(() => {
      gatt.connected = false
      device.dispatchEvent(new Event('gattserverdisconnected'))
    }),
    getPrimaryService: vi.fn(async (_id: BluetoothServiceUUID) => ({
      getCharacteristic: async (id: BluetoothCharacteristicUUID) => {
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

it('reads, writes and saves a profile with legacy Web Bluetooth characteristic writes', async () => {
  const { device, gatt } = gattHarness()
  const virtual = new SimDevice(Side.LEFT)
  const channel = new Characteristic()
  let packet: number[] = []
  const writeValue = vi.fn(async (chunk: Uint8Array) => {
    packet.push(...chunk)
    if (chunk.at(-1) !== 0xf7) return
    virtual.send(Uint8Array.from(packet))
    packet = []
  })
  Object.assign(channel, { writeValue, writeValueWithResponse: undefined, writeValueWithoutResponse: undefined })
  gatt.getPrimaryService.mockResolvedValueOnce({ getCharacteristic: async () => channel })
  virtual.onMessage = bytes => {
    for (let i = 0; i < bytes.length; i += 20) channel.notify(bytes.slice(i, i + 20))
  }
  const pad = new Device(await bluetoothLink(device))
  try {
    expect((await pad.hello()).side).toBe(Side.LEFT)
    const profile = await pad.getProfile(0)
    profile.ctl[0].number = 72
    await pad.setProfile(0, profile)
    await pad.save()
    expect((await pad.getProfile(0)).ctl[0].number).toBe(72)
    expect(writeValue).toHaveBeenCalled()
  } finally {
    pad.close()
    virtual.close()
  }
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

it('matches the LEFT and RIGHT product names without crossing their USB MIDI ports', async () => {
  const left = midiInput('left', 'JAMboPAD LEFT')
  const right = midiInput('right', 'JAMboPAD RIGHT')
  const leftOut = midiOutput('left-out', left, 'JAMboPAD LEFT')
  const rightOut = midiOutput('right-out', right, 'JAMboPAD RIGHT')
  const aux = midiOutput('left-mcp', undefined, 'JAMboPAD LEFT MCP')
  await expect(pairMidiPorts([left, right], [rightOut, leftOut, aux])).resolves.toEqual([
    { name: 'JAMboPAD RIGHT', input: right, output: rightOut },
    { name: 'JAMboPAD LEFT', input: left, output: leftOut },
  ])
  expect(aux.send).not.toHaveBeenCalled()
})

it('flushes all edited profiles before an immediate Save and saves the latest edit of each', async () => {
  vi.stubGlobal('window', globalThis)
  const sim = new SimDevice(Side.RIGHT)
  const dev = new Device(sim)
  await attach(dev, sim)
  const right = app.units[Side.RIGHT]
  const send = vi.spyOn(sim, 'send')
  right.profiles[0].name = 'old'
  profileEdited(right, 0)
  right.profiles[1].name = 'second'
  profileEdited(right, 1)
  right.profiles[0].name = 'first'
  profileEdited(right, 0)
  await saveProfiles(right)
  expect(send.mock.calls.map(([data]) => parseSysex(data)?.cmd)).toEqual([CMD.SET_PROFILE, CMD.SET_PROFILE, CMD.SAVE])
  expect(sim.profiles.slice(0, 2).map(p => p.name)).toEqual(['first', 'second'])
  expect(right.unsaved).toBe(false)
})

it('binds devices to their reported side and only releases the settings session for the OTA target', async () => {
  const { device } = gattHarness()
  const first = Object.assign(new SimDevice(Side.RIGHT), { bluetoothDevice: device, releaseGatt: vi.fn(async () => {}) })
  const right = new Device(first)
  await attach(right, null)
  await expect(attach(new Device(new SimDevice(Side.RIGHT)), null)).rejects.toThrow('right side')
  expect(app.units[Side.RIGHT].dev).toBe(right)
  expect(app.units[Side.LEFT].dev).toBeNull()
  await releaseBluetoothSettings('some-other-pad')
  expect(right.connected).toBe(true)
  await releaseBluetoothSettings(device.id)
  expect(app.units[Side.RIGHT].dev).toBeNull()
  expect(first.releaseGatt).toHaveBeenCalledOnce()
})

it('confirms 0.8.2 over the live settings subscription then hands off the same GATT connection', async () => {
  const { device, gatt, channels } = gattHarness()
  const dev = new Device(await bluetoothLink(device))
  const settings = channels[0]
  settings.writeValueWithoutResponse.mockImplementationOnce(async bytes => {
    expect(bytes).toEqual(sysex(CMD.HELLO))
    settings.notify(sysex(CMD.HELLO | REPLY, [0, 0, 8, 2, FORMAT_VERSION, Side.RIGHT]))
  })
  await expect(versionBeforeOta(device, '0.8.2', false, dev)).resolves.toBe('0.8.2')
  expect(settings.startNotifications).toHaveBeenCalledOnce()
  expect(gatt.getPrimaryService).toHaveBeenCalledOnce()

  const events = vi.fn()
  dev.listeners.add(events)
  let finishWrite!: () => void
  const writing = new Promise<void>(resolve => { finishWrite = resolve })
  const started = vi.fn()
  settings.writeValueWithoutResponse.mockImplementationOnce(() => { started(); return writing })
  const pendingWrite = dev.link.send(new Uint8Array(21))
  const cancelledWrite = expect(pendingWrite).rejects.toBeInstanceOf(DeviceDisconnected)
  await vi.waitFor(() => expect(started).toHaveBeenCalledOnce())
  const released = vi.fn()
  const handoff = dev.releaseGatt().then(released)
  settings.notify(sysex(EV.IDENTIFY, [0, 2, 88]))
  dev.close()
  await Promise.resolve()
  expect(released).not.toHaveBeenCalled()
  finishWrite()
  await Promise.all([handoff, cancelledWrite])
  expect(events).not.toHaveBeenCalled()
  expect(settings.writeValueWithoutResponse).toHaveBeenCalledTimes(2)
  expect(dev.connected).toBe(false)
  expect(gatt.connected).toBe(true)
  const rcspRx = Object.assign(new Characteristic(), { properties: { write: false, notify: true } })
  const rcspTx = Object.assign(new Characteristic(), { properties: { write: false, writeWithoutResponse: true } })
  gatt.getPrimaryService.mockImplementationOnce(async id => {
    expect(id).toBe(0xae00)
    return { getCharacteristic: async uuid => uuid === 0xae02 ? rcspRx : rcspTx }
  })
  const channel = await connectRcsp(device, vi.fn(), vi.fn())
  expect(rcspRx.startNotifications).toHaveBeenCalledOnce()
  expect(gatt.connect).toHaveBeenCalledOnce()
  expect(gatt.disconnect).not.toHaveBeenCalled()
  channel.close()
})

it('reproduces the old reconnect timeout and hands two controllers off without reopening settings notifications', async () => {
  const old = gattHarness('old-left')
  const oldSettings = new Device(await bluetoothLink(old.device))
  const reopening = new Characteristic()
  reopening.startNotifications.mockReturnValue(new Promise(() => {}))
  old.gatt.getPrimaryService.mockResolvedValueOnce({
    getCharacteristic: async () => reopening,
  })
  vi.useFakeTimers()
  oldSettings.close() // The pre-25b5990 OTA path disconnected before its version check.
  const regression = expect(factoryVersion(old.device, true, true))
    .rejects.toThrow('enabling firmware version notifications')
  await vi.advanceTimersByTimeAsync(5000)
  await regression
  expect(old.gatt.connect).toHaveBeenCalledTimes(2)
  expect(reopening.startNotifications).toHaveBeenCalledOnce()
  vi.useRealTimers()

  const right = gattHarness('right')
  const left = gattHarness('left')
  const inputs = await Promise.all([right, left].map(async (pad, side) => {
    const dev = new Device(await bluetoothLink(pad.device))
    const settings = pad.channels[0]
    const sim = new SimDevice(side as Side)
    sim.onMessage = bytes => {
      if (bytes[4] === (CMD.HELLO | REPLY)) bytes.set([0, 8, 5], 6)
      settings.notify(bytes)
    }
    let message: number[] = []
    settings.writeValueWithoutResponse.mockImplementation(async bytes => {
      message.push(...bytes)
      if (bytes.at(-1) === 0xf7) {
        sim.send(Uint8Array.from(message))
        message = []
      }
    })
    await attach(dev, null)
    const rx = Object.assign(new Characteristic(), { properties: { notify: true } })
    const tx = Object.assign(new Characteristic(), { properties: { writeWithoutResponse: true } })
    pad.gatt.getPrimaryService.mockImplementationOnce(async id => {
      expect(id).toBe(0xae00)
      return { getCharacteristic: async uuid => uuid === 0xae02 ? rx : tx }
    })
    return { ...pad, dev, rx, settings, sim }
  }))
  try {
    for (const [side, pad] of inputs.entries()) {
      await expect(versionBeforeOta(pad.device, '0.8.5', false, pad.dev)).resolves.toBe('0.8.5')
      expect(await releaseBluetoothSettings(pad.device.id)).toBe(true)
      const receive = vi.fn()
      const rcsp = await connectRcsp(pad.device, receive, vi.fn(), undefined, false, undefined, true)
      if (side === Side.RIGHT) expect(left.gatt.connected).toBe(true)
      else right.device.dispatchEvent(new Event('gattserverdisconnected'))
      pad.rx.notify(Uint8Array.of(side))
      expect(receive).toHaveBeenCalledOnce()
      expect(pad.settings.startNotifications).toHaveBeenCalledOnce()
      expect(pad.gatt.connect).toHaveBeenCalledOnce()
      expect(pad.gatt.disconnect).not.toHaveBeenCalled()
      rcsp.close()
      pad.rx.notify(Uint8Array.of(99))
      expect(receive).toHaveBeenCalledOnce()
      expect(pad.gatt.disconnect).toHaveBeenCalledOnce()
      expect(app.units[side].dev).toBeNull()
    }
  } finally {
    for (const pad of inputs) pad.sim.close()
  }
})

it('stops before RCSP discovery if the verified session disconnects during the handoff', async () => {
  const { device, gatt } = gattHarness()
  const dev = new Device(await bluetoothLink(device))
  await dev.releaseGatt()
  gatt.disconnect()
  await expect(connectRcsp(device, vi.fn(), vi.fn(), undefined, false, undefined, true))
    .rejects.toThrow('Verified GATT connection was lost before OTA')
  expect(gatt.connect).toHaveBeenCalledOnce()
  expect(gatt.getPrimaryService).toHaveBeenCalledOnce()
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

it('reflects hardware mode changes in the reported profile and pending edits only', async () => {
  vi.stubGlobal('window', globalThis)
  const sim = new SimDevice(Side.RIGHT)
  const dev = new Device(sim)
  await attach(dev, sim)
  const right = app.units[Side.RIGHT]
  const control = CTL_BUTTON0 + 3
  const previousMode = right.profiles[0].ctl[control].mode
  right.profiles[1].name = 'Edited'
  profileEdited(right, 1)
  sim.onMessage?.(sysex(EV.BUTTON_MODE, [1, 3, 1]))
  expect(right.profiles[0].ctl[control].mode).toBe(previousMode)
  expect(right.profiles[1].ctl[control].mode).toBe(1)
  await saveProfiles(right)
  expect(sim.profiles[1].ctl[control].mode).toBe(1)
  expect(sim.profiles[1].name).toBe('Edited')
})
