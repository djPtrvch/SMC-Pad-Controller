import { t } from '../i18n';
// FIRST INSTALL: the open-smc-pad bootloader over the stock firmware, then the JAMboPAD firmware over DFU.
import { midiAccess, midiSupported, usbSupported } from '../device';
import { BOOT_PID, BOOT_VID } from '../dfu';
import { InstallFiles, InstallManifest } from '../sinco';
import { StockInstall } from '../stock-install';
import { changed, run } from '../state';
import { download, field, h } from './dom';

const st = {
  log: [] as string[],
  progress: 0,
  step: 0 as 0 | 1 | 2,           // 1: written, power-cycle the pad; 2: done
  scanning: false,
  midi: 'Not checked yet',
  sysex: 'Not checked yet',
  usbDevices: [] as USBDevice[],
  usbError: '',
  copy: '',
  usbWatching: false,
  exportFile: null as { name: string; json: string } | null,
};

const stock = new StockInstall(changed);

// Public summary of the verified 005 report. Keep live diagnostics and flash data out of the URL.
const stock005Issue = new URL('https://github.com/fedepaj/open-smc-pad/issues/new');
stock005Issue.search = new URLSearchParams({
  title: 'First-install compatibility with SMC-PAD_005',
  body: [
    'On an M-Vave SMC-PAD running `SMC-PAD_005`, Chrome on a Pixel 7 read the full 512 KiB via SINCO over USB-C without read errors.',
    'The `VM` entry covers `0x26000–0x75000`. Its last four bytes are `00 F0 00 00`, compared with `00 10 00 00` in the v0.1.1 template. All nine directory entry CRCs are valid, `cfg_tool.bin` matches, and the installer and staging ranges are blank.',
    'Has anyone verified first installation on `SMC-PAD_005`, including SINCO erase/write and booting into DFU after a power cycle? Is the meaning of the VM tag difference known? This pad has only been tested with read commands.',
  ].join('\n\n'),
}).toString();

async function getInstallFile(name: string) {
  const response = await fetch(`install/${name}`, { cache: 'no-cache' });
  if (!response.ok) throw new Error('the installer images are not in this build of the page');
  return response;
}

type PublishedManifest = InstallManifest & { installerBytes: number; stageBytes: number };

async function loadManifest(): Promise<PublishedManifest> {
  const manifest = await (await getInstallFile('install.json')).json();
  if (!Array.isArray(manifest.template) || typeof manifest.cfgTool !== 'string') {
    throw new Error('the installer images are damaged');
  }
  return manifest;
}

async function loadFiles(): Promise<InstallFiles> {
  const [manifest, installer, stage] = await Promise.all([
    loadManifest(),
    getInstallFile('installer.bin').then(async (r) => new Uint8Array(await r.arrayBuffer())),
    getInstallFile('stage.bin').then(async (r) => new Uint8Array(await r.arrayBuffer())),
  ]);
  if (installer.length !== manifest.installerBytes || stage.length !== manifest.stageBytes) throw new Error('the installer images are damaged');
  return { manifest, installer, stage };
}

async function midiPermission(sysex: boolean) {
  try {
    return (await navigator.permissions.query({ name: 'midi', sysex } as PermissionDescriptor)).state;
  } catch {
    return 'Permission status unavailable';
  }
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const browserError = (error: unknown) => error instanceof Error ? `${error.name}: ${error.message}` : String(error);
const usbId = (n: number) => n.toString(16).padStart(4, '0');

async function scanUSB() {
  if (!usbSupported()) return;
  if (!st.usbWatching) {
    st.usbWatching = true;
    const update = () => { void scanUSB().then(changed); };
    navigator.usb.addEventListener('connect', update);
    navigator.usb.addEventListener('disconnect', update);
  }
  try {
    st.usbDevices = await navigator.usb.getDevices();
    st.usbError = '';
  } catch (e) {
    st.usbDevices = [];
    st.usbError = browserError(e);
  }
}

function usbDiagnostics() {
  if (!usbSupported()) return [];
  if (st.usbError) return [t('Could not list authorized WebUSB devices.'), st.usbError];
  if (!st.usbWatching) return [t('Not checked yet')];
  if (!st.usbDevices.length) return [t('No connected USB devices with WebUSB permission for this site.')];
  return [t('USB devices authorized for this site:'), ...st.usbDevices.map((dev) => {
    const name = dev.vendorId === BOOT_VID && dev.productId === BOOT_PID
      ? 'SMC-PAD bootloader'
      : dev.productName || t('Unknown device');
    return `${name} · ${dev.manufacturerName || t('Unknown manufacturer')} · ${usbId(dev.vendorId)}:${usbId(dev.productId)}`;
  })];
}

async function scanMIDI() {
  if (!midiSupported()) {
    st.midi = st.sysex = 'Unavailable in this browser';
    stock.setAccess(undefined);
    return;
  }
  try {
    const access = await midiAccess();
    stock.setAccess(access);
    st.midi = 'Granted';
    st.sysex = access.sysexEnabled ? 'Granted' : await midiPermission(true);
  } catch (e) {
    const [midi, sysex] = await Promise.all([midiPermission(false), midiPermission(true)]);
    st.midi = midi;
    st.sysex = sysex;
    st.log.push('Chrome did not grant MIDI with SysEx.', browserError(e));
    stock.setAccess(undefined);
    // Enumerate plain MIDI only if it was already granted, to avoid a second permission prompt.
    if (midi === 'granted') {
      try {
        stock.setAccess(await navigator.requestMIDIAccess({ sysex: false }));
      } catch (plainError) {
        st.log.push(browserError(plainError));
      }
    }
  }
}

function portLabel(port: MIDIPort) {
  return `${port.name || t('Unnamed port')} · ${port.manufacturer || t('Unknown manufacturer')} · ${t(port.state)} · ${port.id}`;
}

function portPicker(direction: 'input' | 'output', label: string) {
  const ports = stock.ports(direction);
  const selected = stock.selected(direction);
  const automatic = stock[direction];
  return field(label, h('select', {
    disabled: st.scanning || stock.busy || st.step === 1,
    onchange: (e) => {
      const i = (e.target as HTMLSelectElement).selectedIndex;
      stock.select(direction, ports[i - 1]?.id ?? null);
      st.copy = '';
      changed();
    },
  },
  h('option', { selected: selected === null }, automatic && selected === null
    ? `${t('Automatic')} · ${portLabel(automatic)}` : 'Automatic'),
  ...ports.map((port) => h('option', {
    selected: selected === port.id,
    disabled: port.state !== 'connected',
  }, portLabel(port))),
  selected !== null && !ports.some((port) => port.id === selected)
    ? h('option', { selected: true, disabled: true }, 'Selected port is disconnected')
    : null));
}

function diagnostics() {
  return [
    `HTTPS: ${t(isSecureContext ? 'Yes' : 'No')}`,
    `Web MIDI: ${t(st.midi)}`,
    `SysEx: ${t(st.sysex)}`,
    `WebUSB: ${t(usbSupported() ? 'Available' : 'Unavailable in this browser')}`,
    ...usbDiagnostics(),
    t('Chrome lists only USB devices already authorized for this site. The stock pad can appear in MIDI without appearing here. WebUSB is used after the pad restarts into the bootloader.'),
    ...(['input', 'output'] as const).flatMap((direction) => {
      const selected = stock[direction];
      const ports = stock.ports(direction);
      return [
        t(direction === 'input' ? 'MIDI inputs' : 'MIDI outputs'),
        ...(ports.length ? ports.map((port) => `  ${portLabel(port)}`) : [`  ${t('None detected')}`]),
        `  ${t('Selected')}: ${selected ? portLabel(selected) : t('None')}`,
      ];
    }),
    '',
    t(stock.canInstall ? 'Compatibility confirmed for the selected ports.' : 'INSTALL requires a successful CHECK on the selected ports.'),
    ...st.log.map(t),
  ].join('\n');
}

async function copyLog() {
  const log = diagnostics();
  try {
    await navigator.clipboard.writeText(log);
    st.copy = 'Diagnostic log copied.';
  } catch {
    st.copy = 'Could not copy automatically. Select and copy the log below.';
  }
  changed();
}

async function go(action: 'scan' | 'check' | 'install' | 'export') {
  if (st.scanning || stock.busy || st.step === 1) return;
  st.log = [];
  st.copy = '';
  st.progress = 0;
  const say = (line: string) => { st.log.push(line); changed(); };
  try {
    if (action !== 'install') {
      st.scanning = true;
      changed();
      try {
        await Promise.all([scanMIDI(), scanUSB()]);
      } finally {
        st.scanning = false;
        changed();
      }
    }
    if (action === 'scan') return;
    const progress = (fraction: number) => { st.progress = fraction; changed(); };
    if (action === 'export') {
      st.exportFile = null;
      say('Reading flash for diagnostics. Keep the pad connected and this page open.');
      const report = await stock.exportDiagnostics(() => loadManifest().catch(() => {
        say('Installer reference unavailable. The export will contain only data from the pad.');
        return undefined;
      }), say, progress);
      st.exportFile = {
        name: `JAMboPAD-${report.firmware}-diagnostics.json`,
        json: JSON.stringify(report, null, 2),
      };
      say('Flash diagnostics are ready to download.');
      return;
    }
    await stock.run(action === 'install', loadFiles, say, progress);
    if (action === 'install') {
      st.step = 1;
      say('Now switch the pad OFF and ON again. The installer replaces the stock firmware (a few seconds), then the SHIFT light blinks: the bootloader is waiting.');
    }
  } catch (e) {
    say(errorMessage(e));
  }
}

export function installSection(writeFirmware: () => void): HTMLElement {
  const busy = st.scanning || stock.busy;
  return h('div', { class: 'stock-install' },
    h('h3', {}, 'FIRST INSTALL (STOCK FIRMWARE)'),
    h('p', { class: 'hint' }, 'Once per pad. Replaces the stock firmware with the open-smc-pad bootloader, then writes JAMboPAD. Pad charged or on USB power, do not unplug it while writing. CHECK reads the pad and writes nothing.'),
    h('p', { class: 'hint' }, 'Connect one powered stock SMC-PAD with a USB-C data cable. CHECK tries to find the service ports using SINCO. You can also select both ports manually.'),
    h('div', { class: 'row' }, portPicker('input', 'MIDI input'), portPicker('output', 'MIDI output')),
    h('div', { class: 'row' },
      h('button', { disabled: busy || st.step === 1, onclick: () => run('scan', () => go('scan')) }, 'SCAN PORTS'),
      st.step === 1
        ? h('button', { class: 'primary', onclick: () => { st.step = 2; writeFirmware(); } }, 'PAD RESTARTED: WRITE FIRMWARE')
        : h('button', { disabled: !midiSupported() || busy, onclick: () => run('check', () => go('check')) }, 'CHECK'),
      st.step !== 1 ? h('button', {
        disabled: busy || !stock.canInstall,
        onclick: () => {
          if (busy || !stock.canInstall) return;
          if (!confirm(t('Install the bootloader over the stock firmware? Going back to the stock firmware later needs extra hardware (a Raspberry Pi Pico).'))) return;
          run('install', () => go('install'));
        },
      }, 'INSTALL') : null,
      h('button', { onclick: () => { void copyLog(); } }, 'COPY DIAGNOSTIC LOG'),
      h('button', { disabled: busy || st.step === 1 || !midiSupported(), onclick: () => run('export', () => go('export')) }, 'EXPORT FLASH DIAGNOSTICS'),
      st.exportFile ? h('button', { onclick: () => download(st.exportFile!.name, st.exportFile!.json) }, 'DOWNLOAD FLASH DIAGNOSTICS') : null,
      h('button', { onclick: () => { window.open(stock005Issue.href, '_blank', 'noopener,noreferrer'); } }, 'OPEN 005 ISSUE DRAFT'),
    ),
    h('p', { class: 'hint' }, 'A flash export only reads the pad. It may include factory identifiers and personal settings. Share the file privately.'),
    stock.busy && st.progress > 0 ? h('progress', { value: st.progress, max: 1 }) : null,
    h('pre', { class: 'log', tabindex: 0, 'aria-label': 'Diagnostic log' }, diagnostics()),
    st.copy ? h('p', { role: 'status' }, st.copy) : null,
  );
}
