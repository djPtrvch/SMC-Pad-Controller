import { BLE_SERVICE, bluetoothSupported, midiSupported } from '../device'
import { factoryVersion } from '../factory-device'
import { assembleFactoryImage } from '../factory-image'
import { t } from '../i18n'
import { diagnoseRcsp, isStockRecoveryLoader, isStockRecoveryName, restoreStockFromLoader, transferUfw } from '../rcsp-ota'
import { changed } from '../state'
import { readStock005 } from '../stock-image'
import { h } from './dom'

let device: BluetoothDevice | undefined
let usbVersionReply = false
let version = ''
let stock: Uint8Array | undefined
let stockFile: File | undefined
let recoveryDevice: BluetoothDevice | undefined
let target: { version: string; image: Uint8Array } | undefined
let busy = false
let status = ''
let percent: number | undefined
const trace: string[] = []
let omitted = 0
let traceStart = 0
let logView: HTMLPreElement | undefined
let selectLoader: ((unfiltered?: boolean) => Promise<void>) | null = null
let selectingLoader = false
let showAllLoaders = false

async function chooseLoader() {
  if (!selectLoader || selectingLoader) return
  selectingLoader = true
  try {
    const selection = selectLoader(showAllLoaders)
    changed()
    await selection
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    log(`Loader selection: ${reason}`)
    status = `${t('Choose the factory loader to continue')} · ${reason}`
    showAllLoaders = true
  } finally {
    selectingLoader = false
    changed()
  }
}

function traceText() {
  const lines = trace.slice()
  if (omitted) lines.splice(60, 0, `… ${omitted} intermediate events omitted …`)
  return lines.join('\n')
}

function log(event: string) {
  if (trace.length >= 380) {
    trace.splice(60, 1)
    omitted++
  }
  trace.push(`+${((performance.now() - traceStart) / 1000).toFixed(3)}s ${event}`)
  if (logView?.isConnected) logView.textContent = traceText()
}

function beginTrace(operation: string) {
  trace.length = 0
  omitted = 0
  traceStart = performance.now()
  log(operation)
}

async function diagnose(selected: BluetoothDevice) {
  beginTrace(`Read-only Bluetooth OTA diagnostic · firmware ${version}`)
  try {
    await diagnoseRcsp(selected, log)
    status = t('Bluetooth OTA diagnostic complete')
  } catch (error) {
    log(`STOP: ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
}

async function checkRecovery() {
  beginTrace('Read-only factory loader check')
  recoveryDevice = undefined
  try {
    const selected = await navigator.bluetooth.requestDevice({
      filters: [{ name: 'SMC Pad' }, { name: 'SMC-PAD' }, { name: 'SMC PAD' }],
      optionalServices: [0xae00, 0xae40, 0x180a, 0x180f, BLE_SERVICE, '03b80e5a-ede8-4b33-a751-6ce34ec4c700'],
    })
    device?.gatt?.disconnect()
    device = undefined
    version = ''
    const report = await diagnoseRcsp(selected, log, true)
    if (!isStockRecoveryName(selected.name) || !report?.authenticated || !isStockRecoveryLoader(report.info))
      throw new Error(t('The controller did not confirm factory recovery mode'))
    recoveryDevice = selected
    status = t('Factory loader verified. Select the original 005 file to restore.')
  } catch (error) {
    log(`STOP: ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
}

async function recover(selected: BluetoothDevice, file: File) {
  beginTrace('Restore original SMC-PAD_005 via mandatory loader')
  recoveryDevice = undefined
  try {
    status = t('Checking factory loader before recovery')
    percent = 0
    await restoreStockFromLoader(selected, file, value => {
      status = t('Transferring firmware')
      percent = Math.max(percent ?? 0, Math.min(99, Math.floor(value)))
      changed()
    }, log)
    await verifyRestart(selected, 'SMC-PAD_005')
    device = selected
  } catch (error) {
    log(`STOP: ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
}

async function copyTrace() {
  try {
    await navigator.clipboard.writeText(traceText())
    status = t('Bluetooth OTA log copied')
  } catch {
    // The visible preformatted log remains selectable if clipboard access is denied.
    status = t('Copy unavailable. Select the Bluetooth OTA log manually.')
  }
  changed()
}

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

async function connect(useUsb = false) {
  const selected = await navigator.bluetooth.requestDevice({
    filters: [{ name: 'SMC-PAD' }, { namePrefix: 'JAMboPAD' }],
    optionalServices: [0xae00, 0xae40, BLE_SERVICE],
  })
  recoveryDevice = undefined
  if (device && device !== selected) device.gatt?.disconnect()
  device = undefined
  version = ''
  // Keep the Chrome GATT session alive from the version query through AE02 setup.
  const detected = await factoryVersion(selected, useUsb ? true : undefined, true, useUsb)
  if (detected !== 'SMC-PAD_005' && detected !== 'JAMboPAD_000' && !/^0\.8\.\d+$/.test(detected)) {
    selected.gatt?.disconnect()
    throw new Error(t('Unsupported firmware for factory OTA'))
  }
  version = detected
  usbVersionReply = useUsb
  device = selected
}

async function load(file: File) {
  stock = undefined
  stockFile = undefined
  target = undefined
  stock = await readStock005(file)
  stockFile = file
  if (recoveryDevice) return
  const manifest = await fetch('factory005/manifest.json', { cache: 'no-cache' })
  if (!manifest.ok || !manifest.headers.get('content-type')?.includes('json')) {
    status = t('This build has no JAMboPAD factory OTA image')
    return
  }
  const { version, sha256, md5 } = await manifest.json()
  if (typeof version !== 'string' || !/^0\.8\.\d+$/.test(version) ||
      typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
      typeof md5 !== 'string' || !/^[0-9a-f]{32}$/.test(md5))
    throw new Error(t('Invalid JAMboPAD build manifest'))
  const response = await fetch('factory005/app.bin', { cache: 'no-cache' })
  if (!response.ok) throw new Error(t('This build has no JAMboPAD factory OTA image'))
  const data = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== sha256)
    throw new Error(t('JAMboPAD image checksum mismatch'))
  target = { version, image: assembleFactoryImage(stock, new Uint8Array(data), md5) }
}

async function flash(selected: BluetoothDevice, image: Uint8Array, expected: string) {
  beginTrace(`Bluetooth OTA · current firmware ${version} · target ${expected}`)
  // Recheck the live device. Page state may be stale after a power cycle.
  try {
    log('Reading controller firmware version before OTA')
    if (await factoryVersion(selected, version !== 'SMC-PAD_005', true, usbVersionReply) !== version)
      throw new Error(t('Controller firmware changed. Connect it again.'))
    log(`Controller confirmed ${version}`)
    status = t('Transferring firmware')
    percent = 0
    changed()
    let waitingForLoader = false
    await transferUfw(selected, image, (value, reconnecting) => {
      status = t(reconnecting ? 'Choose the factory loader to continue' : 'Transferring firmware')
      if (!reconnecting) {
        if (waitingForLoader) percent = 0
        percent = Math.max(percent ?? 0, Math.min(99, Math.floor(value)))
      }
      waitingForLoader = !!reconnecting
      changed()
    }, log, next => {
      selectLoader = next
      showAllLoaders = false
      changed()
    })
    await verifyRestart(selected, expected)
  } catch (error) {
    log(`STOP: ${error instanceof Error ? error.message : String(error)}`)
    if (selected.gatt?.connected) selected.gatt.disconnect()
    device = undefined
    version = ''
    throw error
  }
}

async function verifyRestart(selected: BluetoothDevice, expected: string) {
  log('Reading firmware version after restart')
  status = t('Verifying firmware after restart')
  changed()
  const deadline = Date.now() + 18000
  let detail = ''
  while (Date.now() + 750 < deadline) {
    await new Promise(resolve => setTimeout(resolve, 750))
    try {
      if (await factoryVersion(selected, expected !== 'SMC-PAD_005', false, false,
        Math.max(1, Math.min(5000, deadline - Date.now()))) === expected) {
        log(`Controller confirmed ${expected} after restart`)
        version = expected
        usbVersionReply = false
        status = t('Controller confirmed the installed firmware')
        percent = 100
        return
      }
    } catch (error) {
      // The controller can be offline while rebooting.
      detail = error instanceof Error ? error.message : String(error)
      log(`Version check: ${detail}`)
    }
  }
  throw new Error(`${t('Firmware version after restart could not be verified')}${detail ? ` · ${detail}` : ''}`)
}

export function factoryInstallSection() {
  const action = (label: string, image: Uint8Array, next: string) =>
    h('button', { disabled: busy, onclick: () => {
      const selected = device
      if (selected && confirm(`${t(label)} ${next}?`))
        void perform(() => flash(selected, image, next))
    } }, `${t(label)} ${next}`)
  logView = trace.length ? h('pre', { class: 'log', tabindex: 0, 'aria-label': t('Bluetooth OTA log') }, traceText()) : undefined
  return h('div', { class: 'stock-install' },
    h('h3', {}, 'FACTORY 005 FIRMWARE'),
    h('p', { class: 'hint' }, 'Turn on Bluetooth on one charged SMC-PAD and unplug USB. Select your official SMC-PAD_005.fwsc recovery file.'),
    h('input', { type: 'file', accept: '.fwsc', disabled: busy, 'aria-label': t('Factory recovery file'), onchange: e => {
      const file = (e.target as HTMLInputElement).files?.[0]
      if (file) void perform(() => load(file))
    } }),
    stock ? h('p', {}, 'Factory recovery image verified') : null,
    h('div', { class: 'row' },
      h('button', { disabled: busy || !bluetoothSupported(), onclick: () => void perform(() => connect()) }, 'CONNECT CONTROLLER'),
      h('button', { disabled: busy || !bluetoothSupported() || !midiSupported(), onclick: () =>
        void perform(() => connect(true)) }, 'CONNECT JAMboPAD 0.8.0 WITH USB VERSION CHECK'),
      device ? h('button', { disabled: busy, onclick: () => {
        const selected = device
        if (selected) void perform(() => diagnose(selected))
      } }, 'CHECK BLUETOOTH OTA (READ ONLY)') : null,
      version ? h('span', {}, version === 'JAMboPAD_000' ? 'JAMboPAD (safe mode)' : version) : null,
      device && target ? action(version === 'SMC-PAD_005' ? 'Install JAMboPAD' : 'Update JAMboPAD', target.image, target.version) : null,
      device && stock && version !== 'SMC-PAD_005' ? action('Restore Stock', stock, 'SMC-PAD_005') : null,
    ),
    h('div', { class: 'row' },
      h('button', { disabled: busy || !bluetoothSupported(), onclick: () => void perform(checkRecovery) }, 'CHECK FACTORY LOADER (READ ONLY)'),
      recoveryDevice ? h('button', { class: 'primary', disabled: busy || !stockFile, onclick: () => {
        const selected = recoveryDevice
        const file = stockFile
        if (selected && file && confirm(t('Restore SMC-PAD_005? This reinstalls the factory presets.')))
          void perform(() => recover(selected, file))
      } }, 'RESTORE FACTORY FIRMWARE') : null,
    ),
    selectLoader ? h('button', { class: 'primary', disabled: selectingLoader, onclick: () => void chooseLoader() },
      showAllLoaders ? 'CHOOSE LOADER FROM ALL BLUETOOTH DEVICES' : 'CONTINUE INSTALLATION') : null,
    logView ? h('button', { onclick: () => void copyTrace() }, 'COPY BLUETOOTH OTA LOG') : null,
    logView,
    percent === undefined ? null : h('progress', { max: 100, value: percent }),
    status ? h('p', { role: 'status' }, percent === undefined ? status : `${status} · ${percent}%`) : null,
  )
}
