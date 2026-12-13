import { t } from '../i18n';
// DEVICE: connect the pads (Web MIDI) or virtual ones, each unit's side and MIDI OUT, firmware.
import { Device, DeviceError, SettingsServiceMissing, type PortPair, bluetoothLink, bluetoothSupported, midiLink, midiPorts, midiSupported, usbSupported } from '../device';
import { DfuDevice } from '../dfu';
import { firmwareAtLeast, MIDI_OUT_MODES, MIDI_OUT_MODE_VALUES, PROFILES, Side, THRU_MODES, type Hello } from '../protocol';
import { SimDevice } from '../sim';
import { Unit, app, attach, changed, detach, flushProfiles, run, sideConflict, sideOccupied, swapSides } from '../state';
import { field, h, pickFile, segmented, toggle } from './dom';
import { installSection } from './install';
import { padDiagnostics, stopPadDiagnostics } from './pad-diagnostics';
import {
  chooseFactoryController, detectFactoryController, factoryBluetoothBusy, factoryEngineeringSection,
  factoryInstallSection, rememberSettingsController,
} from './factory-install';

const ui = {
  sideSetup: new Map<Device, Hello>(),
  ports: [] as PortPair[],
  scanned: false,
  usbStatus: '',
  engineeringOpen: false,
  dfuStep: 0 as 0 | 1 | 2,        // 1: the pad restarts into the bootloader, 2: writing
  progress: 0,
  fwInfo: '',
  image: null as Uint8Array | null,
};

async function connectAndAssign(dev: Device) {
  const hello = await dev.hello();
  if (hello.sideAssigned === false || sideOccupied(hello.side)) {
    ui.sideSetup.set(dev, hello);
    dev.onDisconnect = () => { ui.sideSetup.delete(dev); changed(); };
    return;
  }
  await attach(dev, null, hello);
  const unit = app.units.find(u => u.dev === dev);
  if (unit) await rememberSettingsController(unit);
}

async function assignSide(dev: Device, hello: Hello, side: Side) {
  if (sideOccupied(side)) throw new Error(sideConflict(side));
  await dev.setSide(side);
  await attach(dev, null, { ...hello, side, sideAssigned: true });
  ui.sideSetup.delete(dev);
  const unit = app.units[side];
  await rememberSettingsController(unit);
}

async function scan() {
  ui.ports = await midiPorts();
  ui.scanned = true;
}

async function connect(inputId: string) {
  if ([...ui.sideSetup.keys()].some(dev => dev.link.midiInputId === inputId)) return;
  const pair = ui.ports.find((p) => p.input.id === inputId);
  if (!pair || pair.input.state === 'disconnected' || pair.output.state === 'disconnected')
    throw new Error('the port is gone');
  const dev = new Device(midiLink(pair));
  try {
    await connectAndAssign(dev);
  } catch (e) {
    dev.close();
    if (!(e instanceof DeviceError) || e.message !== 'no answer from the device') throw e;
    throw new Error(t('The pad did not answer over USB. Connect it over Bluetooth to check its firmware.'));
  }
}

async function connectUsb() {
  ui.usbStatus = '';
  await scan();
  const pads = ui.ports.filter(port => /^(?:SMC[ -]PAD|JAMboPAD)(?:$|[^a-z0-9])/i.test(port.name));
  if (!pads.length) {
    ui.usbStatus = t('No JAMboPAD found over USB. Connect the controller over Bluetooth to check its firmware.');
    return;
  }
  const errors: unknown[] = [];
  for (const port of pads) {
    if (app.units.some(unit => unit.dev?.connected && unit.dev.link.midiInputId === port.input.id)) continue;
    try { await connect(port.input.id); } catch (error) { errors.push(error); }
  }
  const inputIds = new Set(pads.map(pad => pad.input.id));
  const usable = [...app.units.map(unit => unit.dev), ...ui.sideSetup.keys()]
    .some(dev => dev?.connected && inputIds.has(dev.link.midiInputId ?? ''));
  if (!usable && errors.length) throw errors[0];
}

function connectBluetooth(previous?: BluetoothDevice) {
  if (factoryBluetoothBusy() || app.busy || app.connectingBluetooth) return;
  ui.usbStatus = '';
  app.connectingBluetooth = true;
  void run('bluetooth', async () => {
    try {
      const selected = previous ?? await chooseFactoryController();
      if (!selected) return;
      const existing = app.units.find(u => u.dev?.connected && u.dev.link.bluetoothDevice?.id === selected.id);
      if (existing) {
        await rememberSettingsController(existing);
        return;
      }
      if ([...ui.sideSetup.keys()].some(dev => dev.link.bluetoothDevice?.id === selected.id)) return;
      let link;
      try {
        link = await bluetoothLink(selected, true);
      } catch (error) {
        // Stock and the factory loader expose their own services instead of JAMboPAD settings.
        if (error instanceof SettingsServiceMissing) {
          await detectFactoryController(selected);
          return;
        }
        throw error;
      }
      const dev = new Device(link);
      try {
        await connectAndAssign(dev);
      } catch (error) {
        dev.close();
        if (error instanceof DeviceError && error.message === 'no answer from the device') {
          throw new DeviceError(t('JAMboPAD did not answer over Bluetooth. For factory firmware 0.8.0, use FIND PADS over USB-C or update to 0.8.1.'));
        }
        throw error;
      }
    } finally {
      app.connectingBluetooth = false;
    }
  });
}

async function bundledFirmware(): Promise<Uint8Array> {
  const r = await fetch('firmware/jambopad.bin', { cache: 'no-cache' });
  if (!r.ok) throw new Error('no firmware in this build of the page');
  return new Uint8Array(await r.arrayBuffer());
}

// requestDevice() first: Chrome allows it only right after the tap
async function flash(image: Uint8Array) {
  const dfu = await DfuDevice.request();
  ui.dfuStep = 2;
  ui.progress = 0;
  changed();
  try {
    await dfu.download(image, (f) => { ui.progress = f; changed(); });
  } finally {
    await dfu.close();
  }
  ui.dfuStep = 0;
  ui.fwInfo = 'Done: the pad restarts with the new firmware. Connect it again in a few seconds.';
}

async function toBootloader(u: Unit | null, image: Uint8Array) {
  ui.image = image;
  ui.fwInfo = '';
  if (u?.dev && !u.sim) {
    await u.dev.bootloader().catch(() => undefined);
    detach(u);
  }
  ui.dfuStep = 1;
}

function support(): HTMLElement | null {
  const missing = [!midiSupported() && 'Web MIDI', !usbSupported() && 'WebUSB'].filter(Boolean);
  if (!missing.length) return null;
  return h('p', { class: 'warn' }, `This browser has no ${missing.join(' and ')}. Use Chrome on Android (or on a computer). Safari and every browser on iPad cannot talk to the pads; the virtual pads work everywhere.`);
}

function unitCard(u: Unit): HTMLElement {
  const name = u.side === Side.LEFT ? 'LEFT UNIT' : 'RIGHT UNIT';
  const online = u.dev?.connected && u.hello;
  const previous = u.reconnectBluetooth;
  return h('section', { class: 'card' }, h('h2', {}, name),
    h('p', {}, online ? `${u.dev!.link.name} · ${t('Firmware version')} ${online.fw}` : 'Not connected'),
    online ? h('div', { class: 'row' },
      h('button', { disabled: !!app.busy || factoryBluetoothBusy() || sideOccupied(1 - u.side),
        onclick: () => run('side', () => moveSide(u, (1 - u.side) as Side)) }, 'CHANGE SIDE'),
      h('button', { disabled: !!u.dev?.link.bluetoothDevice && factoryBluetoothBusy(), onclick: () => detach(u) }, 'DISCONNECT')) :
      previous ? h('button', { disabled: factoryBluetoothBusy() || !!app.busy || app.connectingBluetooth,
        onclick: () => connectBluetooth(previous) }, 'RECONNECT BLUETOOTH') : null);
}

async function moveSide(u: Unit, side: Side) {
  if (sideOccupied(side)) throw new Error(sideConflict(side));
  const dev = u.dev;
  if (!dev || !u.hello) return;
  await dev.setSide(side);
  if (u.dev !== dev) return;
  u.hello.side = side;
  u.hello.sideAssigned = true;
  if (u.sim) u.sim.side = side;
  const destination = app.units[side];
  if (destination.sim || destination.reconnectBluetooth) detach(destination);
  swapSides(u);
  const moved = app.units[side];
  if (confirm(t('Load the JAMbo layout for this side into all 4 profiles of this unit? (Its profiles are replaced.)'))) {
    await flushProfiles(dev);
    await dev.factoryReset();
    for (let i = 0; i < PROFILES; i++) moved.profiles[i] = await dev.getProfile(i);
    moved.hello!.active = 0;
    moved.editing = 0;
    moved.layer = moved.profiles[0].startLayer;
    moved.unsaved = false;
  }
}

const midiOutHelp = {
  NOTES: 'Notes from tracks routed to the pad’s MIDI OUT.',
  'CLOCK ONLY': 'MIDI clock and transport commands.',
  DIRECT: 'Messages addressed to the pad’s MIDI OUT in JAMbo.',
  'CLOCK + DIRECT': 'MIDI clock, transport and messages addressed to the pad’s MIDI OUT.',
  ALL: 'Incoming MIDI, including LED feedback.',
  OFF: 'Messages addressed to the pad’s MIDI OUT in JAMbo.',
  CLOCK: 'MIDI clock, transport and messages addressed to the pad’s MIDI OUT.',
} satisfies Record<(typeof MIDI_OUT_MODES | typeof THRU_MODES)[number], string>;

function midiOutSettings(u: Unit, hello: Hello): HTMLElement {
  const exclusiveMidi = firmwareAtLeast(hello.fw, 9, 5);
  const routes: readonly number[] = exclusiveMidi ? MIDI_OUT_MODE_VALUES : [0, 1, 2];
  return h('div', {},
    h('h3', {}, u.side === Side.LEFT ? 'LEFT UNIT' : 'RIGHT UNIT'),
    field('FROM THE APP', segmented(exclusiveMidi ? MIDI_OUT_MODES : THRU_MODES, routes.indexOf(hello.thru), (v) => run('midi out', async () => {
      await u.dev!.setMidiOut(routes[v], hello.controlsOut);
      hello.thru = routes[v];
    }))),
    hello.thru === 4 ? null : toggle('PAD MESSAGES', !!hello.controlsOut, (v) => run('midi out', async () => {
      await u.dev!.setMidiOut(hello.thru, v ? 1 : 0);
      hello.controlsOut = v ? 1 : 0;
    }), hello.thru === 3 ? 'the pad’s own notes also go to MIDI OUT' : 'the pads, buttons and knobs also go to MIDI OUT'),
  );
}

function midiOutCard(): HTMLElement {
  const connected = app.units.flatMap(u => u.dev?.connected && u.hello ? [{ u, hello: u.hello }] : []);
  const current = connected.some(({ hello }) => firmwareAtLeast(hello.fw, 9, 5));
  const legacy = connected.some(({ hello }) => !firmwareAtLeast(hello.fw, 9, 5));
  const modes = new Set([
    ...(current || !connected.length ? MIDI_OUT_MODES : []),
    ...(legacy ? THRU_MODES : []),
  ]);
  return h('section', { class: 'card midi-out-card' },
    h('h2', {}, 'MIDI OUT (3.5 mm)'),
    connected.length ? null : h('p', { class: 'hint' }, 'Connect a pad to set its MIDI OUT mode.'),
    ...connected.map(({ u, hello }) => midiOutSettings(u, hello)),
    h('ul', { class: 'hint midi-out-guide' },
      ...Array.from(modes, mode => h('li', {}, h('strong', {}, mode), ' — ', midiOutHelp[mode]))),
    h('p', { class: 'hint' }, 'TRS type A or B is the wiring inside the pad, not a setting: use the matching adapter (or a switchable one).'),
  );
}

function unitSettings(u: Unit): HTMLElement | null {
  if (!u.dev?.connected || !u.hello) return null;
  const hello = u.hello;
  return h('div', {},
    h('h3', {}, u.side === Side.LEFT ? 'LEFT UNIT' : 'RIGHT UNIT'),
    toggle('BLUETOOTH', !!hello.ble, (v) => {
      if (!v && u.dev!.link.bluetoothDevice && !confirm(t('This connection is Bluetooth: switching it off disconnects. Go on?'))) return;
      run('bluetooth', async () => {
        await u.dev!.setBluetooth(v);
        hello.ble = v ? 1 : 0;
      });
    }, 'Bluetooth MIDI and settings without a cable; off saves the battery'),
    h('div', { class: 'row' },
      h('button', {
        disabled: !usbSupported() || !!u.sim || /^0\.(?:8|9)\./.test(hello.fw),
        onclick: () => run('update', async () => toBootloader(u, await bundledFirmware())),
      }, 'UPDATE FIRMWARE'),
    ),
  );
}

export function devicePage(): HTMLElement {
  const used = new Set([...app.units.map(u => u.dev), ...ui.sideSetup.keys()].map(dev => dev?.link.midiInputId));
  const free = ui.ports.filter((p) => !used.has(p.input.id) && p.input.state !== 'disconnected' && p.output.state !== 'disconnected');
  const connectionDisabled = factoryBluetoothBusy() || !!app.busy || app.connectingBluetooth;
  const connection = h('section', { class: 'card' },
    h('h2', {}, 'CONNECT'),
    h('div', { class: 'row' },
      h('button', { disabled: !midiSupported() || connectionDisabled,
        onclick: () => { if (!app.busy && !factoryBluetoothBusy()) void run('scan', connectUsb); } }, 'CONNECT USB'),
      h('button', { disabled: !bluetoothSupported() || connectionDisabled,
        onclick: () => connectBluetooth() }, 'CONNECT BLUETOOTH'),
    ),
    ui.usbStatus ? h('p', { role: 'status' }, ui.usbStatus) : null,
    ...[...ui.sideSetup].map(([dev, hello]) => h('div', { class: 'card' },
      h('p', {}, `${dev.link.name} · ${hello.fw}`),
      h('p', {}, 'Choose the controller side'),
      h('div', { class: 'row' },
        ...[Side.LEFT, Side.RIGHT].map(side => h('button', {
          disabled: connectionDisabled || sideOccupied(side),
          onclick: () => run('side', () => assignSide(dev, hello, side)),
        }, side === Side.LEFT ? 'LEFT UNIT' : 'RIGHT UNIT')),
        h('button', { disabled: connectionDisabled, onclick: () => {
          ui.sideSetup.delete(dev); dev.close(); changed();
        } }, 'CANCEL')))),
  );

  const manual = h('div', {},
    h('h3', {}, 'MIDI ports'),
    h('div', { class: 'row' },
      h('button', { disabled: !midiSupported() || connectionDisabled,
        onclick: () => { if (!app.busy) void run('scan', scan); } }, 'FIND PADS'),
      h('button', {
        disabled: connectionDisabled,
        onclick: () => run('virtual', async () => {
          for (const side of [Side.LEFT, Side.RIGHT]) {
            if (app.units[side].dev) continue;
            const sim = new SimDevice(side);
            await attach(new Device(sim), sim);
          }
        }),
      }, 'VIRTUAL PADS'),
    ),
    ui.scanned && !free.length ? h('p', { class: 'hint' }, 'No other MIDI devices. Plug a pad in and tap FIND PADS again.') : null,
    ...free.map((port) => h('button', { class: 'port', disabled: connectionDisabled,
      onclick: () => { if (!app.busy) void run('connect', () => connect(port.input.id)); } }, port.name)),
  );

  const legacy = h('div', {},
    ui.dfuStep === 1
      ? h('div', {},
        h('p', {}, 'The pad restarts into its bootloader (the SHIFT light blinks). Tap CONNECT BOOTLOADER and pick “SMC-PAD bootloader”.'),
        h('div', { class: 'row' },
          h('button', { class: 'primary', onclick: () => run('flash', () => flash(ui.image!)) }, 'CONNECT BOOTLOADER'),
          h('button', { onclick: () => { ui.dfuStep = 0; changed(); } }, 'CANCEL')))
      : ui.dfuStep === 2
        ? h('div', {}, h('p', {}, `Writing… ${Math.round(ui.progress * 100)}% — do not unplug the pad.`), h('progress', { value: ui.progress, max: 1 }))
        : h('div', {},
          h('div', { class: 'row' },
            h('button', { disabled: !usbSupported(), onclick: () => run('update', async () => toBootloader(null, await bundledFirmware())) }, 'PAD IN BOOTLOADER: WRITE FIRMWARE'),
            h('button', {
              disabled: !usbSupported(),
              onclick: async () => {
                const f = await pickFile('.bin');
                if (f) run('update', async () => toBootloader(null, new Uint8Array(await f.arrayBuffer())));
              },
            }, 'FROM FILE…'),
          ),
          h('p', { class: 'hint' }, 'A connected pad: UPDATE FIRMWARE in its card. A pad that does not start: hold SHIFT + PLAY while switching it on (bootloader), then WRITE FIRMWARE.'),
          ui.fwInfo ? h('p', {}, ui.fwInfo) : null),
    installSection(() => run('update', async () => toBootloader(null, await bundledFirmware()))),
  );
  const fw = h('section', { class: 'card' }, h('h2', {}, 'FIRMWARE'), factoryInstallSection());
  const engineering = h('details', { class: 'card', open: ui.engineeringOpen || ui.dfuStep !== 0,
    ontoggle: e => {
      const details = e.currentTarget as HTMLDetailsElement;
      if (!details.isConnected) return;
      ui.engineeringOpen = details.open;
      if (!details.open) stopPadDiagnostics();
    } },
    h('summary', {}, 'Engineering'),
    padDiagnostics(),
    support(), manual, unitSettings(app.units[Side.LEFT]), unitSettings(app.units[Side.RIGHT]),
    factoryEngineeringSection(legacy, ui.dfuStep !== 0),
  );

  return h('div', { class: 'page' }, connection, unitCard(app.units[Side.LEFT]), unitCard(app.units[Side.RIGHT]), fw, midiOutCard(), engineering);
}
