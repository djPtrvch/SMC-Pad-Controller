import { expect, it } from 'vitest'
import { firmwareProgress } from './firmware-progress'

it('reports one monotonic percentage across the check and write stages', () => {
  let progress = firmwareProgress(0, 90, 'prepare')
  expect(progress).toBe(9)
  progress = firmwareProgress(progress, 100, 'prepare')
  expect(progress).toBe(10)
  progress = firmwareProgress(progress, 0, 'write')
  expect(progress).toBe(10)
  progress = firmwareProgress(progress, 50, 'write')
  expect(progress).toBe(54)
  expect(firmwareProgress(progress, 1, 'write')).toBe(54)
  expect(firmwareProgress(progress, Number.NaN, 'write')).toBe(54)
  expect(firmwareProgress(progress, 100, 'write')).toBe(98)
})
