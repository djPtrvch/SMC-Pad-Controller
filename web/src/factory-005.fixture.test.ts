import { it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { assembleFactoryImage } from './factory-image'
import { readStock005 } from './stock-image'

it.skipIf(!process.env.JP_STOCK)('assembles the locally supplied factory fixture', async () => {
  const stock = await readStock005(new Blob([readFileSync(process.env.JP_STOCK!)]))
  const app = readFileSync('public/factory005/app.bin')
  const result = assembleFactoryImage(stock, app)
  expect(result.length).toBe(stock.length)
  expect(() => assembleFactoryImage(stock, new Uint8Array(0x26000))).toThrow()
  expect(result).not.toEqual(stock)
})
