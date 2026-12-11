import { BLE_SERVICE, bluetoothSupported } from '../device'
import { factoryVersion } from '../factory-device'
import { assembleFactoryImage } from '../factory-image'
import { t } from '../i18n'
import { transferUfw } from '../rcsp-ota'
import { changed } from '../state'
import { readStock005 } from '../stock-image'
import { h } from './dom'

let device: BluetoothDevice | undefined
let version = ''
let stock: Uint8Array | undefined
let target: { version: string; image: Uint8Array } | undefined
let busy = false
let status = ''
let percent: number | undefined

async function perform(action: () => Promise<void>) {
  if (busy) return
  busy = true
  status = ''
  percent = undefined
  try {
    const work = action()
    changed()
    await work
  } catch (error) {
    status = error instanceof Error ? error.message : String(error)
  } finally {
    busy = false
    changed()
  }
}

async function connect() {
  device = undefined
  version = ''
  const selected = await navigator.bluetooth.requestDevice({
    filters: [{ name: 'SMC-PAD' }, { namePrefix: 'JAMboPAD' }],
    optionalServices: [0xae00, 0xae40, BLE_SERVICE],
  })
  const detected = await factoryVersion(selected, selected.name?.startsWith('JAMboPAD') ?? false)
  if (detected !== 'SMC-PAD_005' && detected !== 'JAMboPAD_000' && !/^0\.8\.\d+$/.test(detected))
    throw new Error(t('Unsupported firmware for factory OTA'))
  version = detected
  device = selected
}

async function load(file: File) {
  stock = undefined
  target = undefined
  stock = await readStock005(file)
  const manifest = await fetch('factory005/manifest.json', { cache: 'no-cache' })
  if (!manifest.ok || !manifest.headers.get('content-type')?.includes('json')) {
    status = t('This build has no JAMboPAD factory OTA image')
    return
  }
  const { version, sha256 } = await manifest.json()
  if (typeof version !== 'string' || !/^0\.8\.\d+$/.test(version) ||
      typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256))
    throw new Error(t('Invalid JAMboPAD build manifest'))
  const response = await fetch('factory005/app.bin', { cache: 'no-cache' })
  if (!response.ok) throw new Error(t('This build has no JAMboPAD factory OTA image'))
  const data = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== sha256)
    throw new Error(t('JAMboPAD image checksum mismatch'))
  target = { version, image: assembleFactoryImage(stock, new Uint8Array(data)) }
}

async function flash(selected: BluetoothDevice, image: Uint8Array, expected: string) {
  const factory = expected !== 'SMC-PAD_005'
  // Recheck the live device. Page state may be stale after a power cycle.
  if (await factoryVersion(selected, version !== 'SMC-PAD_005') !== version)
    throw new Error(t('Controller firmware changed. Connect it again.'))
  status = t('Transferring firmware')
  percent = 0
  changed()
  try {
    await transferUfw(selected, image, (value, reconnecting) => {
      status = t(reconnecting ? 'Reconnecting to factory loader' : 'Transferring firmware')
      percent = Math.max(percent ?? 0, Math.min(99, Math.floor(value)))
      changed()
    })
    status = t('Verifying firmware after restart')
    changed()
    for (let attempt = 0; attempt < 8; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 750))
      try {
        if (await factoryVersion(selected, factory) === expected) {
          version = expected
          status = t('Controller confirmed the installed firmware')
          percent = 100
          return
        }
      } catch {
        // The controller can be offline while rebooting.
      }
    }
    throw new Error(t('Firmware version after restart could not be verified'))
  } catch (error) {
    device = undefined
    version = ''
    throw error
  }
}

export function factoryInstallSection() {
  const action = (label: string, image: Uint8Array, next: string) =>
    h('button', { disabled: busy, onclick: () => {
      const selected = device
      if (selected && confirm(`${t(label)} ${next}?`))
        void perform(() => flash(selected, image, next))
    } }, `${t(label)} ${next}`)
  return h('div', { class: 'stock-install' },
    h('h3', {}, 'FACTORY 005 FIRMWARE'),
    h('p', { class: 'hint' }, 'Turn on Bluetooth on one charged SMC-PAD and unplug USB. Select your official SMC-PAD_005.fwsc recovery file.'),
    h('input', { type: 'file', accept: '.fwsc', disabled: busy, 'aria-label': t('Factory recovery file'), onchange: e => {
      const file = (e.target as HTMLInputElement).files?.[0]
      if (file) void perform(() => load(file))
    } }),
    stock ? h('p', {}, 'Factory recovery image verified') : null,
    h('div', { class: 'row' },
      h('button', { disabled: busy || !bluetoothSupported(), onclick: () => void perform(connect) }, 'CONNECT CONTROLLER'),
      version ? h('span', {}, version === 'JAMboPAD_000' ? 'JAMboPAD (safe mode)' : version) : null,
      device && target ? action(version === 'SMC-PAD_005' ? 'Install JAMboPAD' : 'Update JAMboPAD', target.image, target.version) : null,
      device && stock && version !== 'SMC-PAD_005' ? action('Restore Stock', stock, 'SMC-PAD_005') : null,
    ),
    percent === undefined ? null : h('progress', { max: 100, value: percent }),
    status ? h('p', { role: 'status' }, percent === undefined ? status : `${status} · ${percent}%`) : null,
  )
}
