// The configurator's state: two units (LEFT and RIGHT), each with its device (if connected) and profiles.
import { Device, DeviceDisconnected, DeviceEvent } from './device';
import { CTL_BUTTON0, CTL_KNOB0, Hello, PROFILES, Profile, Side, cloneProfile, defaultProfile } from './protocol';
import { SimDevice } from './sim';

export type Tab = 'device' | 'layout' | 'sensitivity' | 'profiles';

export interface Unit {
  side: Side;
  dev: Device | null;
  sim: SimDevice | null;
  hello: Hello | null;
  profiles: Profile[];
  editing: number;        // the profile shown and edited
  layer: number;          // the pad layer shown in LAYOUT
  unsaved: boolean;       // sent to the device, not yet written to its flash
  identify: boolean;
  reconnectBluetooth?: BluetoothDevice;
  resumeIdentify?: boolean;
}

const newUnit = (side: Side): Unit => ({
  side, dev: null, sim: null, hello: null, editing: 0, layer: 0, unsaved: false, identify: false,
  profiles: Array.from({ length: PROFILES }, () => defaultProfile(side)),
});

export const app = {
  units: [newUnit(Side.RIGHT), newUnit(Side.LEFT)] as Unit[],    // indexed by Side
  cur: Side.LEFT as Side,             // the unit SENSITIVITY and PROFILES show
  view: 0,                            // LAYOUT: 0 both, 1 LEFT, 2 RIGHT
  selected: null as { side: Side; ctl: number } | null,
  tab: 'device' as Tab,
  busy: '',
  connectingBluetooth: false,
  error: '',
  flash: new Map<string, number>(),   // "side:ctl" -> time it was touched (IDENTIFY)
};

export const unit = (s: Side = app.cur) => app.units[s];
export const profileOf = (u: Unit) => u.profiles[u.editing];
export const anyUnsaved = () => app.units.some((u) => u.unsaved);
export const connectedUnits = () => app.units.filter((u) => u.dev);

type Listener = () => void;
const listeners = new Set<Listener>();
export const onChange = (l: Listener) => listeners.add(l);
export function changed() {
  listeners.forEach((l) => l());
}

export const deviceListeners = new Set<(u: Unit, e: DeviceEvent) => void>();

type Edit = { profile: Profile; sent?: Promise<void> };
const profileEdits = new WeakMap<Device, { timer?: ReturnType<typeof setTimeout>; pending: Map<number, Edit>; revision: number }>();

export function profileEdited(u: Unit = unit(), index = u.editing) {
  const dev = u.dev;
  if (dev) {
    let edits = profileEdits.get(dev);
    if (!edits) {
      edits = { pending: new Map(), revision: 0 };
      profileEdits.set(dev, edits);
    }
    u.unsaved = true;
    edits.revision++;
    edits.pending.set(index, { profile: cloneProfile(u.profiles[index]) });
    clearTimeout(edits.timer);
    edits.timer = setTimeout(() => {
      void flushProfiles(dev).catch(e => { if (dev.connected) report(e); });
    }, 250);
  }
  changed();
}

export async function flushProfiles(dev: Device) {
  const edits = profileEdits.get(dev);
  if (!edits) return;
  clearTimeout(edits.timer);
  while (edits.pending.size) {
    await Promise.all([...edits.pending].map(([index, edit]) => {
      edit.sent ??= dev.setProfile(index, edit.profile).then(() => {
        if (edits.pending.get(index) === edit) edits.pending.delete(index);
      }).finally(() => { edit.sent = undefined; });
      return edit.sent;
    }));
  }
}

export async function saveProfiles(u: Unit) {
  const dev = u.dev;
  if (!dev || !u.unsaved) return;
  await flushProfiles(dev);
  const edits = profileEdits.get(dev);
  const revision = edits?.revision;
  await dev.save();
  const current = app.units.find(slot => slot.dev === dev);
  if (current && revision === edits?.revision && !edits?.pending.size) current.unsaved = false;
}

export function report(e: unknown) {
  app.error = e instanceof Error ? e.message
    : typeof e === 'object' && e && 'message' in e && typeof e.message === 'string' ? e.message
    : typeof e === 'number' ? `Bluetooth or MIDI operation failed (platform code ${e})` : String(e);
  app.busy = '';
  changed();
}

export async function run(label: string, fn: () => Promise<void>) {
  app.busy = label;
  app.error = '';
  changed();
  try {
    await fn();
    app.busy = '';
  } catch (e) {
    report(e);
    return;
  }
  changed();
}

const ctlBase = (kind: 'pad' | 'button' | 'knob', u: Unit) => (kind === 'pad' ? u.layer * 16 : kind === 'button' ? CTL_BUTTON0 : CTL_KNOB0);

export function sideOccupied(side: Side) {
  const current = app.units[side];
  return !!current.dev?.connected && !current.sim;
}

export function sideConflict(side: Side) {
  return side === Side.RIGHT ? 'The right side already has a controller' : 'The left side already has a controller';
}

export async function attach(dev: Device, sim: SimDevice | null, verified?: Hello) {
  const hello = verified ?? await dev.hello();
  const side = hello.side;
  if (sideOccupied(side)) throw new Error(sideConflict(side));
  const bluetoothId = dev.link.bluetoothDevice?.id;
  const previous = bluetoothId && app.units.find(slot => slot.reconnectBluetooth?.id === bluetoothId);
  const resumeIdentify = !!previous && previous.resumeIdentify;
  if (dev.link.bluetoothDevice && app.tab !== 'sensitivity')
    await dev.monitor(false).catch(() => {}); // The controller can retain its previous pressure stream.
  const profiles: Profile[] = [];
  for (let i = 0; i < PROFILES; i++) profiles.push(await dev.getProfile(i));
  if (!dev.connected) throw new DeviceDisconnected();
  if (sideOccupied(side)) throw new Error(sideConflict(side));
  const u = app.units[side];
  if (u.dev) detach(u);
  u.dev = dev;
  u.sim = sim;
  u.hello = hello;
  u.profiles = profiles;
  u.editing = hello.active;
  u.layer = hello.layer;
  u.unsaved = false;
  u.identify = false;
  u.reconnectBluetooth = undefined;
  if (bluetoothId) {
    for (const slot of app.units) {
      if (slot.reconnectBluetooth?.id === bluetoothId) {
        slot.reconnectBluetooth = undefined;
        slot.resumeIdentify = undefined;
      }
    }
  }
  app.cur = side;
  dev.onDisconnect = () => {
    const current = app.units.find(unit => unit.dev === dev);
    if (current) detach(current, dev.link.bluetoothDevice);
  };
  dev.listeners.add((e) => {
    const u = app.units.find((unit) => unit.dev === dev);
    if (!u) return;
    if (e.kind === 'identify') {
      if (dev.link.bluetoothDevice) u.identify = true;
      const ctl = ctlBase(e.control, u) + e.index;
      app.flash.set(`${u.side}:${ctl}`, performance.now());
      if (e.value) app.selected = { side: u.side, ctl };
      changed();
    }
    if (e.kind === 'buttonMode') {
      const ctl = CTL_BUTTON0 + e.button;
      u.profiles[e.profile].ctl[ctl].mode = e.mode;
      const pending = profileEdits.get(dev)?.pending.get(e.profile);
      if (pending) {
        pending.profile.ctl[ctl].mode = e.mode;
        if (pending.sent) profileEdited(u, e.profile);
        else changed();
      } else changed();
    }
    if (e.kind === 'profile' && u.hello) {
      if (u.editing === u.hello.active) u.editing = e.index;
      u.hello.active = e.index;
      u.layer = u.profiles[e.index].startLayer;
      changed();
    }
    if (e.kind === 'layer') {
      u.layer = e.index;
      changed();
    }
    if (e.kind === 'bluetooth' && u.hello) {
      u.hello.ble = e.on ? 1 : 0;
      changed();
    }
    deviceListeners.forEach((l) => l(u, e));
  });
  if (resumeIdentify) {
    try {
      await dev.identify(true);
      const current = app.units.find(slot => slot.dev === dev);
      if (current) current.identify = true;
    } catch (error) {
      if (dev.connected) app.error = 'Bluetooth Identify could not be restored. Tap IDENTIFY to enable it again.';
    }
  }
}

export function detach(u: Unit, reconnectBluetooth?: BluetoothDevice) {
  const dev = u.dev;
  u.dev = null;
  u.sim = null;
  u.hello = null;
  u.unsaved = false;
  u.resumeIdentify = !!reconnectBluetooth && u.identify;
  u.identify = false;
  u.reconnectBluetooth = reconnectBluetooth;
  if (dev) {
    clearTimeout(profileEdits.get(dev)?.timer);
    profileEdits.delete(dev);
  }
  for (const key of app.flash.keys()) {
    if (key.startsWith(`${u.side}:`)) app.flash.delete(key);
  }
  dev?.close();
  changed();
}

/** Settings and factory OTA share Chrome's GATT server for the same controller. */
export async function releaseBluetoothSettings(id: string) {
  const current = app.units.find(unit => unit.dev?.link.bluetoothDevice?.id === id);
  const dev = current?.dev;
  if (!current || !dev?.connected) return false;
  const released = dev.releaseGatt();
  detach(current, dev.link.bluetoothDevice);
  await released;
  return true;
}

// the device was switched to the other side: the slots trade places
export function swapSides(u: Unit) {
  const other = app.units[1 - u.side];
  const a = { ...u }, b = { ...other };
  Object.assign(app.units[u.side], b, { side: u.side });
  Object.assign(app.units[other.side], a, { side: other.side });
  app.cur = other.side;
}
