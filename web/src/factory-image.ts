import { crc16, encCipher, u16, u32 } from './sinco'

const appBase = 0x1000
const dirBytes = 0x120
const headerBytes = 0x40
const entryBytes = 0x50
const names = ['flash.bin', 'info.log', 'USRFLASH', 'isd_config.ini', 'ota.bin',
  'script.ver', 'flash2.bin', 'blimit.bin', 'tail.bin']

const put16 = (b: Uint8Array, at: number, value: number) =>
  new DataView(b.buffer, b.byteOffset, b.byteLength).setUint16(at, value, true)
const put32 = (b: Uint8Array, at: number, value: number) =>
  new DataView(b.buffer, b.byteOffset, b.byteLength).setUint32(at, value, true)
const nameOf = (b: Uint8Array) => new TextDecoder().decode(b).split('\0')[0]

function requireLayout(condition: boolean) {
  if (!condition) throw new Error('Unsupported factory 005 partition layout')
}

function codeArea(flash: Uint8Array, app: Uint8Array, vmStart: number) {
  // The verified stock 005 image carries the SFC seed table in its first sector.
  const table = flash.subarray(0xeec, 0xf0c)
  const sum = table.subarray(0, 16).reduce((a, b) => a + b, 0) & 255
  const limit = sum >= 0xe0 ? 0xaa : sum <= 0x10 ? 0x55 : sum
  const seed = table.subarray(16).reduce((key, byte, i) =>
    key | (Number((byte ^ table[15 - i]) < limit) << i), 0)
  const area = flash.subarray(appBase)
  function cipher() {
    for (let offset = 0; offset < area.length; offset += 32)
      encCipher(area, offset, Math.min(32, area.length - offset), seed ^ (offset >>> 2))
  }
  cipher()
  const directory = Array.from({ length: 9 }, (_, i) => area.subarray(i * 32, (i + 1) * 32))
  requireLayout(directory.every(row => crc16(row.subarray(2)) === u16(row, 0)))
  const [head, program, config, vm, protection, ...reserved] = directory
  requireLayout(u32(head, 4) === 0x1e00120 && u32(program, 4) === dirBytes &&
    u32(vm, 4) === vmStart && u32(vm, 4) + u32(vm, 8) === 0x75000 &&
    u32(protection, 4) === 0 && u32(protection, 8) === vmStart &&
    reserved.every((row, i) => u32(row, 4) === [0x75000, 0x76000, 0x77000, 0x7e000][i] &&
      u32(row, 8) === [0x1000, 0x1000, 0x7000, 0x1000][i]))
  const oldConfig = u32(config, 4)
  const configLen = u32(config, 8)
  const cfg = area.slice(oldConfig, oldConfig + configLen)
  requireLayout(cfg.length === configLen && crc16(cfg) === u16(config, 2))
  const configAt = Math.ceil((dirBytes + app.length) / 4) * 4
  const end = configAt + cfg.length
  requireLayout(app.length > 0 && end <= area.length && appBase + end <= vmStart)
  area.fill(255, dirBytes)
  area.set(app, dirBytes)
  area.set(cfg, configAt)
  put32(program, 8, app.length)
  put16(program, 2, crc16(app))
  put32(config, 4, configAt)
  put32(head, 8, end)
  for (const row of [program, config]) put16(row, 0, crc16(row.subarray(2)))
  put16(head, 2, crc16(area.subarray(32, end)))
  put16(head, 0, crc16(head.subarray(2)))
  cipher()
}

/** Build only from UFW returned by readStock005 and the CI-built JAMboPAD app. */
export function assembleFactoryImage(stock: Uint8Array, app: Uint8Array): Uint8Array {
  const output = stock.slice()
  const header = output.subarray(0, headerBytes)
  encCipher(header, 0, headerBytes)
  const count = u16(header, 8)
  const list = output.subarray(headerBytes, headerBytes + count * entryBytes)
  requireLayout(count === names.length && u16(header, 0) === crc16(header.subarray(2)) &&
    u16(header, 2) === crc16(list))
  const records = names.map((name, i) => {
    const row = list.slice(i * entryBytes, (i + 1) * entryBytes)
    encCipher(row, 0, entryBytes)
    const offset = u32(row, 8)
    const length = u32(row, 12)
    requireLayout(nameOf(row.subarray(64)) === name && offset >= 0x400 &&
      offset + u32(row, 16) <= output.length && length <= u32(row, 16))
    const data = output.subarray(offset, offset + length)
    if (name === 'flash.bin' || name === 'flash2.bin') {
      requireLayout(crc16(data) === u16(row, 4))
      codeArea(data, app, name === 'flash.bin' ? 0x26000 : 0x25a00)
      put16(row, 4, crc16(data))
    }
    if (name === 'USRFLASH') output.fill(0, offset, offset + u32(row, 16))
    return row
  })
  // No preset write record in the custom image. Keep the loader's file offsets.
  records.splice(2, 1)
  list.fill(0)
  records.forEach((row, i) => {
    put16(row, 2, i)
    encCipher(row, 0, entryBytes)
    list.set(row, i * entryBytes)
  })
  put16(header, 8, records.length)
  put16(header, 2, crc16(list.subarray(0, records.length * entryBytes)))
  put16(header, 0, crc16(header.subarray(2)))
  encCipher(header, 0, headerBytes)
  return output
}
