import { cachedStock005 } from '../stock-cache'
import { withBleDeadline } from '../ble-deadline'
import { bluetoothLink, bluetoothSupported, chooseSettingsDevice, Device, DeviceDisconnected, midiSupported } from '../device'
import { FactoryLoaderCandidate, factoryVersion, isFirmwareUpdateAvailable, versionBeforeOta } from '../factory-device'
import { assembleFactoryImage } from '../factory-image'
import { t } from '../i18n'
import { diagnoseRcsp, installFromFactoryLoader, isStockRecoveryLoader, isStockRecoveryName, restoreStockFromLoader, transferUfw, type SelectLoader } from '../rcsp-ota'
import { app, changed, releaseBluetoothSettings, type Unit } from '../state'
import type { UpgradeType } from '../vendor/jieli/jl_ota_2.2.0_ota.esm.js'
import { firmwareProgress } from './firmware-progress'
import { readStock005, STOCK005_BYTES } from '../stock-image'
import { h } from './dom'

let device: BluetoothDevice | undefined
let usbVersionReply = false
let version = ''
let stock: Uint8Array | undefined
let stockFile: Blob | undefined
let cacheUnavailable = false
let legacyOpen = false
let recoveryDevice: BluetoothDevice | undefined
let selectedInSettings = false
let target: { version: string; image: Uint8Array } | undefined
let published: { version: string; sha256: string; md5: string } | undefined
let publishedError = ''
const publishedVersion: string | undefined = import.meta.env.VITE_FACTORY005_RELEASE
let busy = false
let status = ''
let percent: number | undefined
const trace: string[] = []
let omitted = 0
let traceStart = 0
let logView: HTMLPreElement | undefined
let selectLoader: SelectLoader | null = null
let cancelLoader: (() => void) | undefined
let selectingLoader = false
export const factoryBluetoothBusy = () => busy

async function chooseLoader() {
  if (!selectLoader || selectingLoader) return
  selectingLoader = true
  try {
    const selection = selectLoader()
    changed()
    if (!await selection && busy)
      status = t('Select the Bluetooth device to try again.')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    log(`Loader selection: ${reason}`)
    status = `${t('Choose the factory loader to continue')} · ${reason}`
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
    await releaseBluetoothSettings(selected.id)
    const report = await withBleDeadline(12000, () => 'Bluetooth OTA diagnostic', signal => diagnoseRcsp(selected, log, false, signal))
    if (isStockRecoveryName(selected.name) && report?.authenticated && isStockRecoveryLoader(report.info))
      await showRecovery(selected)
    else status = t('Bluetooth OTA diagnostic complete')
  } catch (error) {
    log(`STOP: ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }
}

async function identifyRecovery(selected: BluetoothDevice) {
  const report = await withBleDeadline(12000, () => 'factory recovery check',
    signal => diagnoseRcsp(selected, log, true, signal))
  if (!isStockRecoveryName(selected.name) || !report?.authenticated || !isStockRecoveryLoader(report.info))
    throw new Error(t('The controller did not confirm factory recovery mode'))
  await showRecovery(selected)
}

async function showRecovery(selected: BluetoothDevice) {
  recoveryDevice = selected
  selectedInSettings = false
  device = undefined
  version = ''
  status = t('Factory loader verified over Bluetooth')
  await restoreCachedFile()
}

async function recover(selected: BluetoothDevice, file: Blob, update?: { version: string; image: Uint8Array }) {
  beginTrace(update ? `Install JAMboPAD ${update.version} via mandatory loader`
    : 'Restore original SMC-PAD_005 via mandatory loader')
  try {
    await releaseBluetoothSettings(selected.id)
    status = t('Checking factory loader before recovery')
    percent = 0
    changed()
    const progress = (value: number) => {
      status = t('Transferring firmware')
      percent = firmwareProgress(percent ?? 0, value, 'write')
      changed()
    }
    if (update) await installFromFactoryLoader(selected, update.image, progress, log)
    else await restoreStockFromLoader(selected, file, progress, log)
    await verifyRestart(selected, update?.version ?? 'SMC-PAD_005')
    device = selected
    recoveryDevice = undefined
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
  if (busy || app.connectingBluetooth) return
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

export function chooseFactoryController() {
  return chooseSettingsDevice([0xae00, 0xae40, 0x180a, 0x180f, '03b80e5a-ede8-4b33-a751-6ce34ec4c700'])
}

async function connect(useUsb = false, recoveryOnly = false) {
  const selected = await chooseFactoryController()
  if (selected) await detectFactoryController(selected, useUsb, recoveryOnly)
}

export async function rememberSettingsController(unit: Unit) {
  const selected = unit.dev?.link.bluetoothDevice
  if (!selected || !unit.hello || !/^0\.(?:8|9)\.\d+$/.test(unit.hello.fw)) return
  // A standalone version probe may have left a different GATT connection open.
  if (device?.gatt?.connected && !selectedInSettings && device.id !== selected.id &&
      !app.units.some(u => u.dev?.connected && u.dev.link.bluetoothDevice?.id === device?.id))
    device.gatt?.disconnect()
  device = selected
  version = unit.hello.fw
  selectedInSettings = true
  usbVersionReply = false
  recoveryDevice = undefined
  status = ''
  percent = undefined
  await restoreCachedFile()
  void refreshPublishedManifest()
}

export async function detectFactoryController(selected: BluetoothDevice, useUsb = false, recoveryOnly = false) {
  const settings = app.units.find(unit => unit.dev?.connected && unit.dev.link.bluetoothDevice?.id === selected.id)
  if (settings && !recoveryOnly) {
    await rememberSettingsController(settings)
    return
  }
  recoveryDevice = undefined
  if (device && device.id !== selected.id && !app.units.some(unit =>
    unit.dev?.connected && unit.dev.link.bluetoothDevice?.id === device?.id)) device.gatt?.disconnect()
  device = undefined
  selectedInSettings = false
  version = ''
  status = t('Detecting controller firmware')
  beginTrace('Detecting controller firmware')
  if (recoveryOnly) {
    await releaseBluetoothSettings(selected.id)
    await identifyRecovery(selected)
    return
  }
  // Keep the Chrome GATT session alive from the version query through AE02 setup.
  let detected: string
  try {
    detected = await factoryVersion(selected, useUsb ? true : undefined, true, useUsb)
  } catch (error) {
    if (!(error instanceof FactoryLoaderCandidate) || !isStockRecoveryName(selected.name)) {
      if (selected.gatt?.connected) selected.gatt.disconnect()
      throw error
    }
    log(`Version query: ${error instanceof Error ? error.message : String(error)}`)
    try {
      await identifyRecovery(selected)
      return
    } catch (loaderError) {
      log(`Loader check: ${loaderError instanceof Error ? loaderError.message : String(loaderError)}`)
      throw loaderError
    }
  }
  if (detected !== 'SMC-PAD_005' && detected !== 'JAMboPAD_000' && !/^0\.(?:8|9)\.\d+$/.test(detected)) {
    selected.gatt?.disconnect()
    throw new Error(t('Unsupported firmware for factory OTA'))
  }
  version = detected
  usbVersionReply = useUsb
  device = selected
  await restoreCachedFile()
  void refreshPublishedManifest()
  status = ''
}

async function restoreCachedFile() {
  if (stockFile) return
  try {
    const saved = await cachedStock005()
    if (!saved) return
    // Copy legacy Android File objects into durable bytes after checking the same snapshot.
    const bytes = saved instanceof Blob ? await saved.arrayBuffer() : saved
    const snapshot = new Blob([bytes])
    stock = await readStock005(snapshot)
    stockFile = snapshot
    if (saved instanceof Blob) await persistStock(bytes)
  } catch (error) {
    log(`Local recovery image: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function persistStock(bytes: ArrayBuffer) {
  try {
    await cachedStock005(bytes)
    cacheUnavailable = false
    // The same origin/key is used by all versions. Ask Chrome to avoid storage-pressure eviction.
    void navigator.storage?.persist?.().catch(() => {})
  } catch {
    cacheUnavailable = true
  }
}

async function load(file: File) {
  if (file.size !== STOCK005_BYTES) throw new Error('Unexpected SMC-PAD_005 image size')
  const bytes = await file.arrayBuffer()
  const snapshot = new Blob([bytes])
  stock = await readStock005(snapshot)
  stockFile = snapshot
  target = undefined
  await persistStock(bytes)
}

function publishedFile(file: string) {
  const suffix = publishedVersion ? `?v=${encodeURIComponent(publishedVersion)}` : ''
  return `factory005/${file}${suffix}`
}

async function refreshPublishedManifest() {
  publishedError = ''
  try {
    await readPublishedManifest()
  } catch (error) {
    publishedError = error instanceof Error ? error.message : String(error)
    log(publishedError)
  } finally {
    changed()
  }
}

async function readPublishedManifest() {
  if (published) return published
  const manifest = await fetch(publishedFile('manifest.json'), { cache: 'no-store' })
  if (!manifest.ok || !manifest.headers.get('content-type')?.includes('json')) {
    throw new Error(t('This build has no JAMboPAD factory OTA image'))
  }
  const { version, sha256, md5 } = await manifest.json()
  if (typeof version !== 'string' || !/^0\.(?:8|9)\.\d+$/.test(version) ||
      (publishedVersion && version !== publishedVersion) ||
      typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
      typeof md5 !== 'string' || !/^[0-9a-f]{32}$/.test(md5))
    throw new Error(t('Invalid JAMboPAD build manifest'))
  published = { version, sha256, md5 }
  return published
}

async function prepareTarget() {
  if (target) return target
  if (!stock) throw new Error(t('Select the original SMC-PAD_005.fwsc file'))
  status = t('Preparing and verifying the JAMboPAD image')
  changed()
  const { version, sha256, md5 } = await readPublishedManifest()
  const response = await fetch(publishedFile('app.bin'), { cache: 'no-store' })
  if (!response.ok) throw new Error(t('This build has no JAMboPAD factory OTA image'))
  const data = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== sha256)
    throw new Error(t('JAMboPAD image checksum mismatch'))
  target = { version, image: assembleFactoryImage(stock, new Uint8Array(data), md5) }
  return target
}

async function flash(selected: BluetoothDevice, image: Uint8Array, expected: string) {
  beginTrace(`Bluetooth OTA · current firmware ${version} · target ${expected}`)
  const settings = app.units.find(unit => unit.dev?.connected && unit.dev.link.bluetoothDevice?.id === selected.id)?.dev
  // Recheck the live device. Page state may be stale after a power cycle.
  try {
    status = t('Checking controller and firmware compatibility')
    changed()
    log('Reading controller firmware version before OTA')
    if (selectedInSettings && !settings) throw new DeviceDisconnected()
    const detected = await versionBeforeOta(selected, version, usbVersionReply, settings ?? undefined)
    if (detected !== version)
      throw new Error(t('Controller firmware changed. Connect it again.'))
    log(`Controller confirmed ${version}`)
    if (settings) {
      if (!await releaseBluetoothSettings(selected.id) || !selected.gatt?.connected) throw new DeviceDisconnected()
      log('Settings GATT session handed off to RCSP without reconnecting')
    }
    status = t('Transferring firmware')
    percent = 0
    changed()
    let writing = false
    await transferUfw(selected, image, (value, reconnecting, type?: UpgradeType) => {
      if (reconnecting) {
        writing = true
        percent = firmwareProgress(percent ?? 0, 100, 'prepare')
        status = t('Waiting for the Bluetooth loader')
      } else {
        // The SDK reports a separate percentage for each part.
        const preparing = !writing && type === 0 // UPGRADE_TYPE_CHECK_FILE
        percent = firmwareProgress(percent ?? 0, value, preparing ? 'prepare' : 'write')
        status = t(preparing ? 'Preparing controller for update' : 'Transferring firmware')
      }
      changed()
    }, log, (next, cancel) => {
      selectLoader = next
      cancelLoader = cancel
      if (next) status = t('Choose the factory loader to continue')
      changed()
    })
    await verifyRestart(selected, expected)
  } catch (error) {
    log(`STOP: ${error instanceof Error ? error.message : String(error)}`)
    if (!settings?.connected) {
      if (selected.gatt?.connected) selected.gatt.disconnect()
      device = undefined
      version = ''
    }
    throw error
  }
}

async function showUpdateWave(selected: BluetoothDevice) {
  let lights: Device | undefined
  try {
    lights = new Device(await bluetoothLink(selected))
    const controller = lights
    await withBleDeadline(3000, () => 'showing the firmware update lights', async signal => {
      const colors = [2, 2, 3, 3, 4, 4, 5]
      for (let diagonal = 0; diagonal < colors.length; diagonal++) {
        signal.throwIfAborted()
        await controller.diagnostic(17 + diagonal, colors[diagonal])
        await new Promise(resolve => setTimeout(resolve, 75))
      }
      await controller.diagnostic(127, 0)
    })
  } catch {
    // The version was already confirmed. Animation is optional when the device disconnects.
    log('Firmware confirmed. The update lights could not be completed.')
  } finally {
    lights?.close()
    if (selected.gatt?.connected) selected.gatt.disconnect()
  }
}

async function verifyRestart(selected: BluetoothDevice, expected: string) {
  log('Reading firmware version after restart')
  status = t('Verifying firmware after restart')
  percent = 99
  changed()
  const deadline = Date.now() + 18000
  let detail = ''
  while (Date.now() + 750 < deadline) {
    await new Promise(resolve => setTimeout(resolve, 750))
    try {
      const custom = expected !== 'SMC-PAD_005'
      if (await factoryVersion(selected, custom, custom, false,
        Math.max(1, Math.min(5000, deadline - Date.now()))) === expected) {
        log(`Controller confirmed ${expected} after restart`)
        version = expected
        selectedInSettings = false
        usbVersionReply = false
        status = t('Controller confirmed the installed firmware')
        percent = 100
        changed()
        if (custom) await showUpdateWave(selected)
        return
      }
    } catch (error) {
      // The controller can be offline while rebooting.
      detail = error instanceof Error ? error.message : String(error)
      log(`Version check: ${detail}`)
    }
  }
  if (selected.gatt?.connected) selected.gatt.disconnect()
  throw new Error(`${t('Firmware version after restart could not be verified')}${detail ? ` · ${detail}` : ''}`)
}

function firmwareUnits() {
  return app.units.filter(unit => unit.dev?.connected && unit.dev.link.bluetoothDevice && /^0\.(?:8|9)\.\d+$/.test(unit.hello?.fw ?? ''))
}

export function factoryInstallSection() {
  const units = firmwareUnits()
  const current = units.find(unit => unit.dev?.link.bluetoothDevice?.id === device?.id)
  const selected = !selectedInSettings || current || busy ? device : undefined
  const loader = recoveryDevice
  const installLabel = loader || version === 'SMC-PAD_005' ? 'Install JAMboPAD' : 'Update JAMboPAD'
  const canInstall = loader || selected && (installLabel === 'Install JAMboPAD' ||
    !published || version === 'JAMboPAD_000' || isFirmwareUpdateAvailable(version, published.version))
  const disabled = busy || app.connectingBluetooth || !!app.busy
  return h('div', { class: 'stock-install' },
    !selected && !loader && !busy && !status ? h('p', { class: 'hint' }, 'Connect the controller over Bluetooth to manage its firmware.') : null,
    loader ? h('p', {}, 'Factory recovery mode') : selected ? h('p', {},
      `${selected.name ?? 'JAMboPAD'} · ${current ? t(current.side ? 'LEFT UNIT' : 'RIGHT UNIT') + ' · ' : ''}${version}`) : null,
    selected && published ? h('p', { class: 'hint' }, `${t('Firmware version on this page')} · ${published.version}`) :
      selected && publishedError ? h('p', { class: 'hint', role: 'status' }, publishedError) : null,
    units.length > (current ? 1 : 0) ? h('label', { class: 'field' }, 'Controller for firmware operations',
      h('select', { disabled, onchange: e => {
        const unit = units[Number((e.target as HTMLSelectElement).value)]
        if (unit) void perform(() => rememberSettingsController(unit))
      } }, !current ? h('option', { value: -1, selected: true, disabled: true }, 'Choose a controller') : null,
        ...units.map((unit, index) => h('option', { value: index, selected: unit === current }, unit.side ? 'LEFT UNIT' : 'RIGHT UNIT')))) : null,
    (selected || loader) && !busy && !stockFile ? h('label', { class: 'field' },
      h('span', {}, 'Select the original SMC-PAD_005.fwsc file'),
      h('input', { type: 'file', accept: '.fwsc', disabled: busy, onchange: e => {
        const input = e.target as HTMLInputElement
        const file = input.files?.[0]
        if (file) void perform(() => load(file))
      } })) : null,
    stockFile && (selected || loader) ? h('p', { class: 'hint' }, cacheUnavailable ?
      'Recovery file verified for this session. The browser could not save it.' : 'Factory recovery image verified') : null,
    h('div', { class: 'row' },
      canInstall ? h('button', { class: loader ? '' : 'primary', disabled: disabled || !stock, onclick: () => void perform(async () => {
        const next = await prepareTarget()
        status = ''
        if (confirm(`${t(installLabel)} ${next.version}?`)) {
          if (loader) await recover(loader, stockFile!, next)
          else if (selected) await flash(selected, next.image, next.version)
        }
      }) }, t(installLabel)) : null,
      loader || selected && version !== 'SMC-PAD_005' ? h('button', { class: loader ? 'primary' : '', disabled: disabled || !stockFile, onclick: () => {
        const file = stockFile
        if (file && confirm(t('Restore SMC-PAD_005? This reinstalls the factory presets.')))
          void perform(() => loader ? recover(loader, file) : flash(selected!, stock!, 'SMC-PAD_005'))
      } }, 'Restore Stock') : null,
    ),
    selectLoader ? h('div', { class: 'row' },
      h('p', { class: 'hint' }, 'Expected Bluetooth loader name: SMC Pad'),
      h('button', { class: 'primary', disabled: selectingLoader, onclick: () => void chooseLoader() },
        'Select Bluetooth device'),
      h('button', { disabled: selectingLoader, onclick: () => cancelLoader?.() },
        'STOP WAITING FOR FACTORY LOADER')) : null,
    percent === undefined ? null : h('progress', { max: 100, value: percent }),
    status ? h('p', { role: 'status' }, percent === undefined ? status : `${status} · ${percent}%`) : null,
  )
}

export function factoryEngineeringSection(legacy: HTMLElement, legacyActive: boolean) {
  const selected = device
  const disabled = busy || app.connectingBluetooth || !!app.busy
  logView = trace.length ? h('pre', { class: 'log', tabindex: 0, 'aria-label': t('Bluetooth OTA log') }, traceText()) : undefined
  return h('div', { class: 'stock-install' },
    h('h3', {}, 'FACTORY 005 FIRMWARE'),
    h('div', { class: 'row' },
      h('button', { disabled: disabled || !bluetoothSupported(), onclick: () => void perform(() => connect()) }, 'CONNECT CONTROLLER'),
      h('button', { disabled: disabled || !bluetoothSupported(), onclick: () => void perform(() => connect(false, true)) },
        'FIND FACTORY 005 LOADER OVER BLUETOOTH'),
      h('button', { disabled: disabled || !bluetoothSupported() || !midiSupported(), onclick: () =>
        void perform(() => connect(true)) }, 'CONNECT JAMboPAD 0.8.0 WITH USB VERSION CHECK'),
      selected ? h('button', { disabled, onclick: () => void perform(() => diagnose(selected)) },
        'CHECK BLUETOOTH OTA (READ ONLY)') : null,
      logView ? h('button', { onclick: () => void copyTrace() }, 'COPY BLUETOOTH OTA LOG') : null,
    ),
    logView,
    !recoveryDevice && !selectLoader && !busy ? h('details', { open: legacyOpen || legacyActive, ontoggle: e => {
      const details = e.currentTarget as HTMLDetailsElement
      if (details.isConnected) legacyOpen = details.open
    } }, h('summary', {}, 'open-smc-pad USB bootloader'), legacy) : null,
  )
}
