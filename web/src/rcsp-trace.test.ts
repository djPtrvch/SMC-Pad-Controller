import { expect, it, vi } from 'vitest'
import { isDiagnosticPacket, rcspTrace } from './rcsp-trace'

const frame = (type: number, op: number, ...data: number[]) =>
  Uint8Array.of(254, 220, 186, type, op, 0, data.length, ...data, 239)

it('allows initialization packets but blocks all outgoing OTA opcodes in diagnostic mode', () => {
  expect(isDiagnosticPacket(frame(0xc0, 0x03, 1))).toBe(true)
  expect(isDiagnosticPacket(frame(0xc0, 0x06, 0, 1))).toBe(true)
  expect(isDiagnosticPacket(Uint8Array.of(2, 112, 97, 115, 115))).toBe(true)
  for (let op = 0xe1; op <= 0xe8; op++) {
    expect(isDiagnosticPacket(frame(0xc0, op, 1))).toBe(false)
  }
})

it('identifies the first fragmented firmware request without exposing firmware payload bytes', () => {
  const log = vi.fn()
  const trace = rcspTrace(log)
  const data = frame(0xc0, 0xe5, 1, 0, 0, 16, 0, 0, 240)
  trace.receive(data.subarray(0, 10))
  expect(log).not.toHaveBeenCalled()
  trace.receive(data.subarray(10))
  expect(log).toHaveBeenCalledWith(expect.stringContaining('offset 4096 · length 240'))
  expect(trace.phase()).toBe('serving firmware blocks')
})
