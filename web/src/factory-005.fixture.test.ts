import { it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { assembleFactoryImage } from './factory-image'
import { crc16, encCipher, u16, u32 } from './sinco'
import { readStock005 } from './stock-image'

it.skipIf(!process.env.JP_STOCK)('assembles the locally supplied factory fixture', async () => {
  const stock = await readStock005(new Blob([readFileSync(process.env.JP_STOCK!)]))
  const app = readFileSync(process.env.JP_APP ?? 'public/factory005/app.bin')
  const md5 = createHash('md5').update(app).digest('hex')
  const result = assembleFactoryImage(stock, app, md5)
  expect(result.length).toBe(stock.length - 0x6ea0)
  expect(() => assembleFactoryImage(stock, new Uint8Array(0x26000), md5)).toThrow()
  const head = result.slice(0, 0x40)
  encCipher(head, 0, head.length)
  expect(u32(head, 4)).toBe(result.length)
  expect(u16(head, 8)).toBe(8)
  const list = result.subarray(0x40, 0x40 + 8 * 0x50)
  expect(u16(head, 2)).toBe(crc16(list))
  let offset = 0x400
  for (let i = 0; i < 8; i++) {
    const row = list.slice(i * 0x50, (i + 1) * 0x50)
    encCipher(row, 0, row.length)
    expect(u32(row, 8)).toBe(offset)
    offset += u32(row, 16)
  }
  expect(offset).toBe(result.length)
})
