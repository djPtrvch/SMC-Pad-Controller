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

function containerSeed(flash: Uint8Array) {
  const table = flash.subarray(0xeec, 0xf0c)
  const sum = table.subarray(0, 16).reduce((a, b) => a + b, 0) & 255
  const limit = sum >= 0xe0 ? 0xaa : sum <= 0x10 ? 0x55 : sum
  return table.subarray(16).reduce((key, byte, i) =>
    key | (Number((byte ^ table[15 - i]) < limit) << i), 0)
}

function sfcCipher(bytes: Uint8Array, position: number, seed: number) {
  requireLayout(position % 32 === 0)
  for (let offset = 0; offset < bytes.length; offset += 32) {
    encCipher(bytes, offset, Math.min(32, bytes.length - offset), seed ^ ((position + offset) >>> 2))
  }
}

function stockResources(area: Uint8Array, start: number, md5: string) {
  let offset = start
  const resources = ['config.dat', 'md5.bin'].map((name, index) => {
    const header = area.subarray(offset, offset + 32)
    requireLayout(header.length === 32 && u16(header, 0) === crc16(header.subarray(2)) &&
      nameOf(header.subarray(16)) === name && u32(header, 4) === 32 &&
      header[12] === 0x82 && u16(header, 14) === index)
    const size = u32(header, 8)
    requireLayout(size >= 32 && offset + size <= area.length)
    const resource = area.slice(offset, offset + size)
    const contents = resource.subarray(32)
    requireLayout(u16(header, 2) === crc16(contents))
    offset += size
    if (name === 'md5.bin') {
      requireLayout(contents.length === 32 && /^[0-9a-f]{32}$/.test(nameOf(contents)))
      contents.set(new TextEncoder().encode(md5))
      put16(resource, 2, crc16(contents))
      put16(resource, 0, crc16(resource.subarray(2, 32)))
    }
    return resource
  })
  return resources
}

function codeArea(flash: Uint8Array, app: Uint8Array, md5: string, vmStart: number, seed: number) {
  requireLayout(containerSeed(flash) === seed)
  const area = flash.subarray(appBase)
  sfcCipher(area, 0, seed)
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
  const oldEnd = u32(head, 8)
  requireLayout(oldEnd === oldConfig + configLen && u16(head, 2) === crc16(area.subarray(32, oldEnd)))
  const resources = stockResources(area, oldEnd, md5)
  const end = configAt + cfg.length
  const used = end + resources.reduce((length, entry) => length + entry.length, 0)
  requireLayout(app.length > 0 && used <= area.length && appBase + used <= vmStart)
  area.fill(255, dirBytes)
  area.set(app, dirBytes)
  area.set(cfg, configAt)
  let resourceAt = end
  for (const entry of resources) {
    area.set(entry, resourceAt)
    resourceAt += entry.length
  }
  put32(program, 8, app.length)
  put16(program, 2, crc16(app))
  put32(config, 4, configAt)
  put32(head, 8, end)
  for (const row of [program, config]) put16(row, 0, crc16(row.subarray(2)))
  put16(head, 2, crc16(area.subarray(32, end)))
  put16(head, 0, crc16(head.subarray(2)))
  // The factory tool leaves padding beyond the last resource physically erased.
  sfcCipher(area.subarray(0, used), 0, seed)
}

/** Build only from UFW returned by readStock005 and the CI-built JAMboPAD app. */
export function assembleFactoryImage(stock: Uint8Array, app: Uint8Array, md5: string): Uint8Array {
  requireLayout(/^[0-9a-f]{32}$/.test(md5))
  const header = stock.slice(0, headerBytes)
  encCipher(header, 0, headerBytes)
  const count = u16(header, 8)
  const list = stock.subarray(headerBytes, headerBytes + count * entryBytes)
  requireLayout(count === names.length && u32(header, 4) === stock.length &&
    u16(header, 0) === crc16(header.subarray(2)) && u16(header, 2) === crc16(list))
  const seed = containerSeed(stock.subarray(0x400, 0x1400))
  let sourceAt = 0x400
  let outputAt = 0x400
  const output = new Uint8Array(stock.length)
  const outputList = output.subarray(headerBytes, headerBytes + count * entryBytes)
  let index = 0
  names.forEach((name, i) => {
    const row = list.slice(i * entryBytes, (i + 1) * entryBytes)
    encCipher(row, 0, entryBytes)
    const offset = u32(row, 8)
    const length = u32(row, 12)
    const padded = u32(row, 16)
    requireLayout(nameOf(row.subarray(64)) === name && u16(row, 2) === i &&
      offset === sourceAt && offset + padded <= stock.length &&
      padded === Math.ceil(length / 32) * 32)
    sourceAt += padded
    if (name === 'USRFLASH') return // Preserve the controller's presets.

    const data = stock.slice(offset, offset + padded)
    if (name === 'flash.bin' || name === 'flash2.bin') {
      requireLayout(crc16(data) === u16(row, 4))
      codeArea(data, app, md5, name === 'flash.bin' ? 0x26000 : 0x25a00, seed)
      put16(row, 4, crc16(data))
    } else if (name === 'isd_config.ini' || name === 'script.ver' || name === 'blimit.bin') {
      // These sections use the absolute UFW position, unlike the code area
      // in flash.bin and flash2.bin. Their recorded CRC covers plaintext.
      sfcCipher(data, offset, seed)
      requireLayout(crc16(data.subarray(0, length)) === u16(row, 4))
      sfcCipher(data, outputAt, seed)
    } else {
      requireLayout(crc16(data.subarray(0, length)) === u16(row, 4))
    }
    output.set(data, outputAt)
    put32(row, 8, outputAt)
    put16(row, 2, index)
    encCipher(row, 0, entryBytes)
    outputList.set(row, index * entryBytes)
    outputAt += padded
    index++
  })
  requireLayout(sourceAt === stock.length)
  put32(header, 4, outputAt)
  put16(header, 8, index)
  put16(header, 2, crc16(outputList.subarray(0, index * entryBytes)))
  put16(header, 0, crc16(header.subarray(2)))
  encCipher(header, 0, headerBytes)
  output.set(header)
  return output.slice(0, outputAt)
}
