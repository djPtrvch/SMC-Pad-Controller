import type { ReconnectInfo } from './vendor/jieli/jl_ota_2.2.0_ota.esm.js'

export type LoaderIdentity = Pick<ReconnectInfo, 'deviceBleMac' | 'deviceSppMac'>

type Addresses = { bleAddr?: string; edrAddr?: string }

function address(value?: string) {
  const compact = value?.replace(/[:-]/g, '').toLowerCase()
  return compact && /^[0-9a-f]{12}$/.test(compact) &&
    compact !== '000000000000' && compact !== 'ffffffffffff' ? compact : undefined
}

function matched(first?: string, second?: string) {
  const expected = address(first)
  return expected !== undefined && address(second) === expected
}

export function sameController(originalId: string, id: string, info: LoaderIdentity, reported: Addresses) {
  return originalId === id || matched(info.deviceBleMac, reported.bleAddr) ||
    matched(info.deviceSppMac, reported.edrAddr)
}
