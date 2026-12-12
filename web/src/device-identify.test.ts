import { afterEach, describe, expect, it, vi } from 'vitest'
import { Device, type Link } from './device'
import { CMD, EV, REPLY, sysex } from './protocol'

function harness() {
  vi.stubGlobal('window', globalThis)
  vi.useFakeTimers()
  const link: Link = { name: 'Pad', onMessage: null, send: vi.fn(), close() {} }
  return { link, device: new Device(link), receive: (cmd: number, data: number[]) => link.onMessage?.(sysex(cmd, data)) }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('IDENTIFY confirmation', () => {
  it('uses the firmware ACK for both states and sends the requested value', async () => {
    const { device, link, receive } = harness()
    for (const on of [true, false]) {
      const result = device.identify(on)
      await vi.advanceTimersByTimeAsync(0)
      expect(link.send).toHaveBeenLastCalledWith(sysex(0x0b, [Number(on)]))
      receive(0x4b, [0])
      await result
    }
    expect(link.send).toHaveBeenCalledTimes(2)
  })

  it('confirms a missing enable ACK with a valid identify event from that same controller', async () => {
    const { device, link, receive } = harness()
    const listener = vi.fn()
    device.listeners.add(listener)
    const result = device.identify(true)
    await vi.advanceTimersByTimeAsync(0)
    receive(EV.IDENTIFY, [0, 4, 127])
    await vi.advanceTimersByTimeAsync(1500)
    await result
    expect(link.send).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith({ kind: 'identify', control: 'pad', index: 4, value: 127 })
  })

  it('retries a lost disable ACK once and never treats a pad event as proof of disable', async () => {
    const { device, link, receive } = harness()
    const result = expect(device.identify(false)).rejects.toThrow('no answer from the device')
    await vi.advanceTimersByTimeAsync(1500)
    receive(EV.IDENTIFY, [0, 4, 127])
    await vi.advanceTimersByTimeAsync(1500)
    await result
    expect(link.send).toHaveBeenCalledTimes(2)
    expect(link.send).toHaveBeenLastCalledWith(sysex(CMD.IDENTIFY, [0]))
  })

  it('reports rejected commands and transport writes immediately', async () => {
    const { device, link, receive } = harness()
    const badArgs = expect(device.identify(true)).rejects.toThrow('bad arguments')
    await vi.advanceTimersByTimeAsync(0)
    receive(CMD.IDENTIFY | REPLY, [1])
    await badArgs
    vi.mocked(link.send).mockRejectedValueOnce(new Error('GATT write failed'))
    await expect(device.identify(true)).rejects.toThrow('GATT write failed')
    expect(vi.getTimerCount()).toBe(0)
  })
})
