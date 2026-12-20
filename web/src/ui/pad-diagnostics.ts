import type { Device, DeviceEvent } from '../device';
import { t } from '../i18n';
import { firmwareAtLeast, Side } from '../protocol';
import { app, report } from '../state';
import { h } from './dom';

let side = Side.LEFT;
let slot = 16;
let color = 0;
let tracing: Device | undefined;
const lines: string[] = [];

const colors = [
  [0, 'Off'], [18, 'Dim red'], [34, 'Bright red'],
  [23, 'Dim green'], [39, 'Bright green'], [27, 'Dim blue'], [43, 'Bright blue'],
  [17, 'Dim white'], [33, 'Bright white'], [37, 'Bright yellow'],
] as const;

function receive(event: DeviceEvent) {
  if (event.kind !== 'trace') return;
  const d = event.data;
  if (d.length === 15) {
    const [side, kind, physical, logical, mode, value, status, channel, number, midiValue, led, r, g, b, low] = d;
    const rgb = (r * 2 + (low >> 2)) * 65536 + (g * 2 + ((low >> 1) & 1)) * 256 + b * 2 + (low & 1);
    const midi = status ? ` · ${({ 8: 'Note Off', 9: 'Note On', 11: 'CC' } as Record<number, string>)[status] ?? status} ch ${channel + 1} #${number} = ${midiValue}` : '';
    const light = kind === 0 ? ` · LED ${led} · RGB #${rgb.toString(16).padStart(6, '0')}` : '';
    lines.push(`${side === Side.LEFT ? 'LEFT' : 'RIGHT'} · ${['PAD', 'BUTTON', 'KNOB'][kind]} ${physical} → ${logical + 1} · ${kind === 2 ? value - 64 : value ? '↓' : '↑'} · mode ${mode}${midi}${light}`);
  } else if (d.length === 10 || d.length === 11 || d.length === 14) {
    const flashes = d.length === 14 ? `, track flashes ${d[11] | d[12] << 7 | (d[13] & 3) << 14}` : '';
    lines.push(`← Project · tracks ${d[0]}, selected ${d[1] === 127 ? '—' : d[1] + 1}, mute ${d[2] | d[3] << 7 | d[4] << 14}, steps ${d[7] | d[8] << 7 | d[9] << 14}, length ${d[6]}, head ${d[5] === 127 ? '—' : d[5] + 1}${flashes}`);
  } else return;
  if (lines.length > 32) lines.shift();
  const output = document.getElementById('pad-diagnostics-trace');
  if (output) { output.textContent = lines.join('\n'); output.scrollTop = output.scrollHeight; }
}

function stopTrace() {
  tracing?.listeners.delete(receive);
  void tracing?.diagnostic(126, 0).catch(() => {});
  tracing = undefined;
}

export function stopPadDiagnostics() {
  stopTrace();
  for (const unit of app.units) {
    if (unit.hello && firmwareAtLeast(unit.hello.fw, 9, 0))
      void unit.dev?.diagnostic(127, 0).catch(() => {});
  }
}

export function padDiagnostics() {
  const unit = app.units[side];
  const ready = !!unit.dev?.connected && !!unit.hello && firmwareAtLeast(unit.hello.fw, 9, 0);
  const stop = h('button', { onclick: stopPadDiagnostics }, 'Restore lights and stop trace');
  const run = h('button', { disabled: !ready, onclick: () => {
    void app.units[side].dev?.diagnostic(slot, color).catch(report);
  } }, 'Test LEDs');
  const trace = h('button', { disabled: !ready, onclick: () => {
    stopTrace();
    tracing = app.units[side].dev ?? undefined;
    tracing?.listeners.add(receive);
    void tracing?.diagnostic(126, 1).catch(report);
  } }, 'Trace controls');
  const sideSelect = h('select', { onchange: (e: Event) => {
    stopPadDiagnostics();
    side = Number((e.target as HTMLSelectElement).value) as Side;
    const other = app.units[side];
    run.disabled = trace.disabled = !other.dev?.connected || !other.hello || !firmwareAtLeast(other.hello.fw, 9, 0);
  }, 'aria-label': t('Controller') },
  ...[Side.LEFT, Side.RIGHT].map(value => h('option', { value, selected: side === value }, value === Side.LEFT ? 'LEFT' : 'RIGHT')));
  const target = h('select', { onchange: (e: Event) => { slot = Number((e.target as HTMLSelectElement).value); },
    'aria-label': t('Pad') },
  ...Array.from({ length: 16 }, (_, i) => h('option', { value: i, selected: slot === i }, String(i + 1))),
  h('option', { value: 16, selected: slot === 16 }, 'All 16 pads'));
  const palette = h('select', { onchange: (e: Event) => { color = Number((e.target as HTMLSelectElement).value); },
    'aria-label': t('Color') },
  ...colors.map(([value, name]) => h('option', { value, selected: color === value }, name)));
  return h('section', {}, h('h3', {}, 'Pad diagnostics'),
    h('div', { class: 'row' }, sideSelect, target, palette, run, trace, stop),
    h('p', { class: 'hint' }, 'LED test lasts 12 seconds. Control trace lasts 60 seconds.'),
    h('pre', { id: 'pad-diagnostics-trace', style: 'max-height:12em;overflow:auto' }, lines.join('\n')));
}
