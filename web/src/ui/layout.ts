// LAYOUT: both units as they sit side by side (the left one turned by 180°), pad layers,
// and the editors of a control, a layer and the KEYS scale.
import {
  ACTIONS, ACT_MIX, ACT_MASTER, ALLOW_MODE_SWITCH, allowsModeSwitch, supportsButtonMode, ACT_KEYS, ACT_LAYER, ACT_MUTE, ACT_ROOT, ACT_SCALE, ACT_SEQ, ACT_TRACKS, BUTTONS, BUTTON_MODES, PAD_MODE_BEHAVIORS, BUTTON_NAMES, CTL_BUTTON0, CTL_KNOB0, KEYS_LAYOUTS, KNOB_MODES, LAYERS, LAYER_CUSTOM, LAYER_KEYS, LAYER_OFF,
  firmwareAtLeast, DIM_LED, SPECIAL_MODES, specialMapping, setSpecialMapping, LAYER_TYPES, MSG_ACTION, MSG_TYPES, NOTE_NAMES, PADS, PALETTE_NAMES, Profile, SCALES, Side, cssColor, isButton, isKnob,
  isPad, keysNote, knobPosition, noteName, padAt, padPosition, paletteRgb,
} from '../protocol';
import { isPickerPreview, padPreview, pickerPadPreview, specialPadPreview } from '../pad-preview';
import { t } from '../i18n';
import { Unit, app, changed, profileEdited, profileOf, report, run } from '../state';
import { field, h, num, segmented, select, toggle } from './dom';

// A unit in the RIGHT orientation (as it comes, checked on the photo): knobs | pads | buttons.
const W = 780, H = 480;
export const WIDE = '(min-width: 900px) and (orientation: landscape)';     // the same as .units.two in style.css
interface Rect { x: number; y: number; w: number; h: number }

function rectRight(kind: 'pad' | 'button' | 'knob', i: number): Rect {
  if (kind === 'pad') {
    const [row, col] = padPosition(Side.RIGHT, i);
    return { x: 240 + col * 110, y: 20 + row * 110, w: 100, h: 100 };
  }
  if (kind === 'button') return { x: 700, y: 20 + i * 44, w: 62, h: 38 };
  const [row, col] = knobPosition(Side.RIGHT, i);
  return { x: 30 + col * 100, y: 30 + row * 110, w: 80, h: 80 };
}

function rectOf(side: Side, kind: 'pad' | 'button' | 'knob', i: number): Rect {
  const r = rectRight(kind, i);
  return side === Side.LEFT ? { x: W - r.x - r.w, y: H - r.y - r.h, w: r.w, h: r.h } : r;
}

function keysState(p: Profile) {
  return { root: p.keys.root, mask: SCALES[p.keys.scale].mask, octave: p.keys.octave };
}

export function controlName(u: Unit, ctl: number): string {
  const unitName = u.side === Side.LEFT ? 'LEFT CONTROLLER' : 'RIGHT CONTROLLER';
  if (isPad(ctl)) {
    const [row, col] = padPosition(u.side, ctl % PADS);
    return `${unitName} · BANK ${Math.floor(ctl / PADS) + 1} · PAD row ${row + 1}, column ${col + 1}`;
  }
  if (isButton(ctl)) return `${unitName} · BUTTON ${BUTTON_NAMES[ctl - CTL_BUTTON0]}`;
  const [row, col] = knobPosition(u.side, ctl - CTL_KNOB0);
  return `${unitName} · KNOB row ${row + 1}, column ${col + 1}`;
}

function shortMsg(p: Profile, ctl: number): string {
  const x = p.ctl[ctl];
  if (x.type === MSG_ACTION) return x.number === 0 ? `BANK ${x.a + 1}` : ACTIONS[x.number] ?? '?';
  if (x.type === 0) return '—';
  return `${['', 'N', 'CC', 'PC'][x.type]} ${x.number}`;
}

function supportsModes(u: Unit) {
  return !u.hello || !!u.sim || firmwareAtLeast(u.hello.fw, 8, 6);
}

function supportsSwitch(u: Unit) {
  return !u.hello || !!u.sim || firmwareAtLeast(u.hello.fw, 9, 1);
}

function padGridSlot(unit: Unit, row: number, col: number) {
  return (unit.hello && !unit.sim && !firmwareAtLeast(unit.hello.fw, 9, 0) ? 3 - row : row) * 4 + col;
}

function supportsSpecialCC(u: Unit) {
  return !u.hello || !!u.sim || firmwareAtLeast(u.hello.fw, 8, 8);
}

let inspectedPad: { side: Side; button: number; action: number; slot: number } | undefined;

function previewOf(u: Unit) {
  const selected = app.selected?.side === u.side ? app.selected.ctl : undefined;
  return padPreview(profileOf(u), u.layer, selected !== undefined && !factoryBluetoothKey(u, selected) ? selected : undefined);
}

function factoryBluetoothKey(u: Unit, ctl: number) {
  return ctl === CTL_BUTTON0 && !!u.hello && firmwareAtLeast(u.hello.fw, 8, 2);
}

const SVG = 'http://www.w3.org/2000/svg';
function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, text?: string) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

function drawUnit(svg: SVGSVGElement, u: Unit, ox: number, onTap: (u: Unit, ctl: number) => void) {
  const p = profileOf(u);
  const { bank: L, action, keyboard } = previewOf(u);
  const layer = p.layer[L];
  const now = performance.now();
  const root = s('g', { transform: `translate(${ox} 0)` });
  root.append(s('rect', { x: 2, y: 2, width: W - 4, height: H - 4, rx: 28, class: 'case' + (app.cur === u.side ? ' cur' : '') }));
  const mk = (ctl: number, r: Rect, draw: (g: SVGGElement, flash: boolean) => void) => {
    const selected = app.selected;
    const [row, col] = isPad(ctl) ? padPosition(u.side, ctl % PADS) : [-1, -1];
    const sel = selected?.side === u.side && (selected.ctl === ctl ||
      inspectedPad?.side === u.side && inspectedPad.button === selected.ctl && inspectedPad.action === action &&
      row >= 0 && inspectedPad.slot === padGridSlot(u, row, col));
    const g = s('g', { class: 'ctl' + (sel ? ' sel' : '') });
    draw(g, now - (app.flash.get(`${u.side}:${ctl}`) ?? -1e9) < 600);
    g.addEventListener('pointerdown', () => onTap(u, ctl));
    root.append(g);
    void r;
  };
  const ks = keysState(p);
  for (let pad = 0; pad < PADS; pad++) {
    const r = rectOf(u.side, 'pad', pad);
    const ctl = L * PADS + pad;
    mk(ctl, r, (g, flash) => {
      // a pad as its LED shows it: dark when off, its colour (brightness = level) when lit
      let color = 0, level = 0, t1 = '', t2 = '';
      const [pr, pc] = padPosition(u.side, pad);
      const slot = padGridSlot(u, pr, pc);
      const special = specialPadPreview(p, u.side, action, slot, supportsSpecialCC(u));
      if (action !== undefined && isPickerPreview(action)) {
        const bottomUp = !u.hello || !!u.sim || u.hello.fw === '0.7.1' || firmwareAtLeast(u.hello.fw, 9, 9);
        const picker = pickerPadPreview(p, action, bottomUp ? (3 - pr) * 4 + pc : slot);
        color = picker.color; level = 127;
        t1 = picker.label; t2 = picker.selected ? 'current' : '';
      } else if (special) {
        t1 = special.label;
        t2 = `${special.type} ${special.number} · ch ${special.channel}`;
      } else if (keyboard) {
        const [row, col] = padPosition(u.side, pad);
        const { note, kind } = keysNote(action === ACT_KEYS ? { ...layer, layout: 0 } : layer, ks.root, ks.mask, ks.octave, row, col);
        if (note >= 0) {
          color = flash || kind === 2 ? 5 : 1;
          level = flash || kind ? 127 : DIM_LED;
        }
        t1 = note >= 0 ? noteName(note) : '';
        t2 = note >= 0 ? `NOTE ${note} · ch ${layer.channel + 1}` : '';
      } else {
        const x = p.ctl[ctl];
        color = flash ? x.b : x.a;
        level = flash ? 127 : 32;
        t1 = shortMsg(p, ctl);
        t2 = x.type ? `ch ${x.channel + 1}${x.mode ? ' · TOGGLE' : ''}` : '';
      }
      g.append(s('rect', { x: r.x, y: r.y, width: r.w, height: r.h, rx: 10, class: 'pad' + (flash ? ' flash' : '') }));
      const rgb = paletteRgb(color, level);
      const alpha = rgb ? 1 : 0;
      if (rgb) g.append(s('rect', { x: r.x, y: r.y, width: r.w, height: r.h, rx: 10, fill: cssColor(rgb), 'fill-opacity': alpha.toFixed(2), class: 'led' }));
      const lum = (((rgb >> 16) & 255) * 0.3 + ((rgb >> 8) & 255) * 0.59 + (rgb & 255) * 0.11) * alpha;
      const ink = lum > 140 ? ' ink-dark' : '';
      g.append(s('text', { x: r.x + r.w / 2, y: r.y + r.h / 2 - 4, class: 't1 on-pad' + ink }, t1));
      g.append(s('text', { x: r.x + r.w / 2, y: r.y + r.h / 2 + 18, class: 't2 on-pad' + ink }, t2));
      if (!isPickerPreview(action) && !special && !keyboard && (p.ctl[ctl].c & 15)) {
        g.append(s('rect', { x: r.x + 8, y: r.y + r.h - 14, width: 22, height: 6, rx: 3, fill: cssColor(paletteRgb(p.ctl[ctl].c, 127)) }));
      }
    });
  }
  for (let b = 0; b < BUTTONS; b++) {
    const r = rectOf(u.side, 'button', b);
    const ctl = CTL_BUTTON0 + b;
    const x = p.ctl[ctl];
    const bluetooth = factoryBluetoothKey(u, ctl);
    const lit = !bluetooth && (x.type === MSG_ACTION ? x.number === ACT_LAYER && x.a === L : !!(x.d & 2));
    mk(ctl, r, (g, flash) => {
      g.append(s('rect', { x: r.x - 9, y: r.y - 3, width: r.w + 18, height: r.h + 6, class: 'hit' }));   // a bigger target for a finger
      g.append(s('rect', { x: r.x, y: r.y, width: r.w, height: r.h, rx: 6, class: 'btn' + (flash ? ' flash' : '') + (lit ? ' lit' : '') }));
      g.append(s('text', { x: r.x + r.w / 2, y: r.y + 15, class: 't3' }, BUTTON_NAMES[b]));
      g.append(s('text', { x: r.x + r.w / 2, y: r.y + 31, class: 't3 dim' }, bluetooth ? 'HOLD' : shortMsg(p, ctl)));
    });
  }
  for (let k = 0; k < 8; k++) {
    const r = rectOf(u.side, 'knob', k);
    const ctl = CTL_KNOB0 + k;
    const x = p.ctl[ctl];
    mk(ctl, r, (g, flash) => {
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      g.append(s('circle', { cx, cy, r: r.w / 2, class: 'knob' + (flash ? ' flash' : '') }));
      g.append(s('text', { x: cx, y: cy - 2, class: 't1 light' }, shortMsg(p, ctl)));
      g.append(s('text', { x: cx, y: cy + 18, class: 't2 small' }, x.type ? (x.mode ? 'RELATIVE' : 'ABSOLUTE') : ''));
    });
  }
  svg.append(root);
}

function shownUnits(): Unit[] {
  const [right, left] = app.units;
  return app.view === 1 ? [left] : app.view === 2 ? [right] : [left, right];
}

// one unit: its name and layer tabs above its drawing; on a phone the units stand one above the
// other (full width), on a wide screen side by side (CSS .units)
function unitCard(u: Unit): HTMLElement {
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'unit' });
  drawUnit(svg, u, 0, (uu, ctl) => {
    const { action } = previewOf(uu);
    if (isPad(ctl)) {
      const [row, col] = padPosition(uu.side, ctl % PADS);
      const slot = padGridSlot(uu, row, col);
      const selected = app.selected;
      if (selected && selected.side === uu.side && action !== undefined &&
          specialPadPreview(profileOf(uu), uu.side, action, slot)) {
        inspectedPad = { side: uu.side, button: selected.ctl, action, slot };
        changed();
        return;
      }
      if (action === ACT_KEYS || isPickerPreview(action)) return;
    }
    inspectedPad = undefined;
    app.selected = { side: uu.side, ctl };
    app.cur = uu.side;
    changed();
  });
  return h('div', { class: 'unit-card' + (app.cur === u.side ? ' cur' : '') }, bankLine(u), svg);
}

function colorSelect(value: number, onChange: (v: number) => void, extended: boolean) {
  return h('div', { class: 'swatches' }, ...PALETTE_NAMES.map((name, hue) => {
    const code = hue && extended ? 32 + hue : hue;
    const label = hue ? name : 'No color';
    const button = h('button', { class: 'swatch' + ((value & 15) === hue ? ' on' : '') + (hue ? '' : ' off'),
      title: label, 'aria-label': label, 'aria-pressed': String((value & 15) === hue),
      onclick: () => onChange(code) });
    if (hue) button.style.background = cssColor(paletteRgb(code, 127));
    return button;
  }));
}

const channelSelect = (v: number, on: (v: number) => void) => select(Array.from({ length: 16 }, (_, i) => String(i + 1)), v, on);

function specialEditor(u: Unit, ctl: number, action: number) {
  const profile = profileOf(u);
  const { channel, firstCC } = specialMapping(profile, u.side, action);
  const other = app.units[1 - u.side];
  const hasConflict = (unit: Unit, ch: number, cc: number) => {
    const p = profileOf(unit);
    const overlaps = (otherCh: number, from: number, to: number) => ch === otherCh && from < cc + PADS && to >= cc;
    return SPECIAL_MODES.some(mode => {
      if (unit === u && mode === action) return false;
      const m = specialMapping(p, unit.side, mode);
      return overlaps(m.channel, m.firstCC, m.firstCC + PADS - 1);
    }) || p.ctl.some((x, i) => x.type === 2 &&
      (!isPad(i) || p.layer[Math.floor(i / PADS)].type === LAYER_CUSTOM) && overlaps(x.channel, x.number, x.number));
  };
  const change = (ch: number, cc: number) => {
    if (hasConflict(u, ch, cc)) {
      report(new Error(t('This CC range overlaps another assignment.')));
      return;
    }
    app.error = '';
    setSpecialMapping(profile, action, ch, cc);
    profileEdited(u);
  };
  const slot = inspectedPad?.side === u.side && inspectedPad.action === action && inspectedPad.button === ctl
    ? inspectedPad.slot : undefined;
  const useCC = supportsSpecialCC(u);
  const pad = slot === undefined ? undefined : specialPadPreview(profile, u.side, action, slot, useCC);
  return [
    useCC ? field('CHANNEL', channelSelect(channel, ch => change(ch, firstCC))) : null,
    useCC ? field('FIRST CC', num(firstCC, 0, 112, cc => change(channel, cc)), `CC ${firstCC}–${firstCC + PADS - 1}`) : null,
    useCC && hasConflict(u, channel, firstCC) ? h('p', { class: 'hint' }, 'This CC range overlaps another assignment.') : null,
    useCC && hasConflict(other, channel, firstCC)
      ? h('p', { class: 'hint' }, 'This CC range also matches assignments on the other controller.') : null,
    pad ? h('p', { class: 'hint' }, `${pad.label} · ${t('CHANNEL')} ${pad.channel} · ${pad.type} ${pad.number}`) : null,
  ];
}

let paletteField: 'a' | 'b' | 'c' | undefined;

function controlEditor(u: Unit, ctl: number): HTMLElement {
  if (factoryBluetoothKey(u, ctl))
    return h('p', { class: 'hint' }, 'Hold Bluetooth for one second to turn it on or off, or for three seconds to switch devices.');
  const p = profileOf(u);
  const x = p.ctl[ctl];
  const edit = (fn: () => void) => { fn(); profileEdited(u); };
  const knob = isKnob(ctl), pad = isPad(ctl), button = isButton(ctl);
  const shortcuts = !u.hello || !!u.sim || firmwareAtLeast(u.hello.fw, 9, 9);
  const types = knob ? ['OFF', 'CC'] : button ? [...MSG_TYPES, 'ACTION'] : [...MSG_TYPES];
  const typeIndex = knob ? (x.type ? 1 : 0) : x.type;
  const kids: (Node | null)[] = [
    field('MESSAGE', segmented(types, typeIndex, (v) => edit(() => {
      x.type = knob ? (v ? 2 : 0) : v;
      if (button && x.type !== MSG_ACTION && x.mode > 1) x.mode = 0;
      if (!allowsModeSwitch(x)) x.d &= ~ALLOW_MODE_SWITCH;
      if (x.type === MSG_ACTION) { x.number = 0; x.d = (x.d & ALLOW_MODE_SWITCH) | 1; x.a = freeBank(p); prepareBank(p, x.a, u.side, profileOf(app.units[1 - u.side])); }
    }))),
  ];
  if (x.type === MSG_ACTION) {
    const actions = [ACT_LAYER, ACT_KEYS, ACT_SCALE, ACT_ROOT, ACT_SEQ, ACT_MUTE, ACT_TRACKS].filter(v => supportsModes(u) || v < ACT_KEYS);
    if (shortcuts) actions.push(ACT_MIX, ACT_MASTER);
    if (!actions.includes(x.number)) actions.unshift(-1);
    kids.push(field('ACTION', select(actions.map(v => v < 0 ? 'Choose an action' : ACTIONS[v]), actions.indexOf(x.number), (index) => edit(() => {
      const v = actions[index];
      if (v < 0) return;
      x.number = v;
      if (!supportsButtonMode(v) && x.mode > 1) x.mode = 0;
      inspectedPad = undefined;
      x.d = (x.d & ALLOW_MODE_SWITCH) | +(v === 0);
      x.a = v === 0 ? freeBank(p) : 0;
      if (v === 0) { prepareBank(p, x.a, u.side, profileOf(app.units[1 - u.side])); }
    }))));
    if (x.number >= ACT_SEQ && x.number <= ACT_TRACKS) kids.push(...specialEditor(u, ctl, x.number));
    if (supportsModes(u) && supportsButtonMode(x.number))
      kids.push(field('MODE', segmented(supportsSwitch(u) ? PAD_MODE_BEHAVIORS : BUTTON_MODES, x.mode,
        (v) => edit(() => { x.mode = v; }))));
    if (x.number === 0) kids.push(field('BANK', select(Array.from({ length: LAYERS }, (_, i) => String(i + 1)), x.a, (v) => edit(() => {
      x.a = v;
      prepareBank(p, v, u.side, profileOf(app.units[1 - u.side]));
    }))));
  } else if (x.type) {
    kids.push(field('CHANNEL', channelSelect(x.channel, (v) => edit(() => { x.channel = v; }))));
    kids.push(field(x.type === 1 ? 'NOTE' : x.type === 2 ? 'CC NUMBER' : 'PROGRAM', num(x.number, 0, 127, (v) => edit(() => { x.number = v; })),
      x.type === 1 ? noteName(x.number) : undefined));
    if (knob) {
      kids.push(field('MODE', select(KNOB_MODES, x.mode, (v) => edit(() => { x.mode = v; }))));
      kids.push(field('MIN', num(x.a, 0, 127, (v) => edit(() => { x.a = v; }))));
      kids.push(field('MAX', num(x.b, 0, 127, (v) => edit(() => { x.b = v; })), 'min > max: inverted'));
      kids.push(field('SPEED', num(x.c, 1, 16, (v) => edit(() => { x.c = v; })), 'steps per click'));
    } else {
      kids.push(field('MODE', segmented(BUTTON_MODES, x.mode, (v) => edit(() => { x.mode = v; }))));
    }
  }
  if (shortcuts && button && allowsModeSwitch(x))
    kids.push(h('label', { class: 'field' },
      h('input', { type: 'checkbox', checked: !!(x.d & ALLOW_MODE_SWITCH), onchange: (e: Event) => edit(() => {
        x.d = (x.d & ~ALLOW_MODE_SWITCH) | ((e.target as HTMLInputElement).checked ? ALLOW_MODE_SWITCH : 0);
      }) }),
      t('Allow Mode Switching')));
  if (shortcuts && u.side === Side.LEFT && ctl === CTL_BUTTON0 + 1)
    kids.push(field('Bluetooth + Pad Bank · Scale', segmented(PAD_MODE_BEHAVIORS, x.b, v => edit(() => { x.b = v; }))));
  if (button && x.type !== MSG_ACTION && (!u.hello || u.sim || firmwareAtLeast(u.hello.fw, 8, 7))) {
    const lamps = [['IDLE COLOR', 2, false], ['PRESSED COLOR', 4, true], ['HOST COLOR', 8, true]] as const;
    kids.push(...lamps.map(([label, flag, inverted]) => field(label,
      select(['No color', 'Button LED'], Number(Boolean(x.d & flag) !== inverted), v => edit(() => {
        x.d = (x.d & ~flag) | (Boolean(v) !== inverted ? flag : 0);
      })))));
  }
  if (pad) {
    const extended = supportsModes(u);
    const L = Math.floor(ctl / PADS);
    const colors = [['a', 'IDLE COLOR', 32], ['b', 'PRESSED COLOR', 127], ['c', 'HOST COLOR', 127]] as const;
    const picked = colors.find(([key]) => key === paletteField);
    kids.push(h('div', { class: 'pad-colors' },
      h('div', { class: 'row' }, ...colors.map(([key, label, level]) => {
        const color = paletteRgb(x[key], level);
        const sample = h('span', { class: 'color-chip' + (color ? '' : ' off') });
        if (color) sample.style.background = cssColor(color);
        return h('button', { 'aria-expanded': String(key === paletteField), onclick: () => {
          paletteField = key;
          changed();
        } }, sample, label);
      })),
      picked ? colorSelect(x[picked[0]], value => edit(() => { x[picked[0]] = value; }), extended) : null));
    kids.push(h('div', { class: 'row' },
      h('button', {
        onclick: () => edit(() => {
          for (let q = 0; q < PADS; q++) Object.assign(p.ctl[L * PADS + q], { type: x.type, channel: x.channel, mode: x.mode, a: x.a, b: x.b, c: x.c });
        }),
      }, 'APPLY TO BANK'),
      h('button', {
        onclick: () => edit(() => {
          // numbers upwards from this pad's: bottom row first, left to right, as the unit sits
          let n = x.number;
          for (let row = 3; row >= 0; row--) for (let col = 0; col < 4; col++) p.ctl[L * PADS + padAt(u.side, row, col)].number = Math.min(127, n++);
        }),
      }, 'NUMBER PADS FROM HERE'),
    ));
  }
  return h('div', { class: 'editor' }, h('div', { class: 'title' }, controlName(u, ctl)), ...kids);
}

// the first bank no button opens yet (an OFF one if possible)
function freeBank(p: Profile): number {
  const used = new Set(p.ctl.slice(CTL_BUTTON0, CTL_KNOB0).filter((x) => x.type === MSG_ACTION && x.number === 0).map((x) => x.a));
  for (let L = 0; L < LAYERS; L++) if (!used.has(L) && p.layer[L].type === LAYER_OFF) return L;
  for (let L = 0; L < LAYERS; L++) if (!used.has(L)) return L;
  return 0;
}

// a bank that was off becomes a CUSTOM bank of notes 36..51 on the first free channel
function prepareBank(p: Profile, L: number, side: Side, other?: Profile) {
  const l = p.layer[L];
  if (l.type !== LAYER_OFF) return;
  l.type = LAYER_CUSTOM;
  // a channel neither unit uses yet (JAMbo may listen to both pads on one input)
  const usedCh = new Set<number>();
  for (const pr of other ? [p, other] : [p]) {
    for (let c = CTL_BUTTON0; c < pr.ctl.length; c++) if (pr.ctl[c].type && pr.ctl[c].type !== MSG_ACTION) usedCh.add(pr.ctl[c].channel);
    for (let k = 0; k < LAYERS; k++) {
      if ((pr === p && k === L) || pr.layer[k].type === LAYER_OFF) continue;
      if (pr.layer[k].type === LAYER_KEYS) usedCh.add(pr.layer[k].channel);
      else for (let q = 0; q < PADS; q++) if (pr.ctl[k * PADS + q].type) usedCh.add(pr.ctl[k * PADS + q].channel);
    }
  }
  let ch = 0;
  while (ch < 15 && usedCh.has(ch)) ch++;
  let n = 36;                                 // notes 36..51 from the bottom-left as the unit sits
  for (let row = 3; row >= 0; row--) for (let col = 0; col < 4; col++) {
    Object.assign(p.ctl[L * PADS + padAt(side, row, col)], { type: 1, channel: ch, number: n++, mode: 0, a: 0, b: 1, c: 5 });
  }
}

// the physical buttons that open bank L (ACTION → PAD BANK)
function bankButtons(p: Profile, L: number): number[] {
  return p.ctl.slice(CTL_BUTTON0, CTL_KNOB0).map((x, b) => (x.type === MSG_ACTION && x.number === 0 && x.a === L ? b : -1)).filter((b) => b >= 0);
}

function layerEditor(u: Unit, keyboard = false): HTMLElement {
  const p = profileOf(u);
  const { bank: L } = previewOf(u);
  const l = p.layer[L];
  const edit = (fn: () => void) => { fn(); profileEdited(u); };
  const pickers = bankButtons(p, L).map((b) => BUTTON_NAMES[b]);
  const kids: (Node | null)[] = keyboard ? [] : [
    field('TYPE', segmented(LAYER_TYPES, l.type, (v) => edit(() => {
      if (L === 0 && v === LAYER_OFF) return;   // layer 1 always exists
      l.type = v;
    })), pickers.length ? `picked by ${pickers.join(', ')}` : L === 0 ? 'bank 1 is always there' : 'set a button to ACTION → PAD BANK to pick it'),
    toggle('START BANK', p.startLayer === L, (v) => edit(() => { if (v) p.startLayer = L; }), 'the pads show it after power-up and profile change'),
  ];
  if (l.type === LAYER_KEYS || keyboard) {
    const k = p.keys;
    kids.push(
      field('CHANNEL', channelSelect(l.channel, (v) => edit(() => { l.channel = v; })), 'JAMbo: MIDI → NOTES'),
      field('LAYOUT', segmented(KEYS_LAYOUTS, l.layout, (v) => edit(() => { l.layout = v; l.rowStep = v ? 3 : 4; })),
        l.layout ? 'only the notes of the scale' : 'all notes, the scale lit (as MPC)'),
      h('details', {}, h('summary', {}, 'ADVANCED'),
        field('ROW STEP', num(l.rowStep, 1, 12, (v) => edit(() => { l.rowStep = v; })), l.layout ? 'scale degrees per row' : 'semitones per row')),
      toggle('FOLLOW JAMbo', !!k.followHost, (v) => edit(() => { k.followHost = v ? 1 : 0; }), 'the app sends its scale, key note and octave'),
      field('KEY NOTE', select(NOTE_NAMES, k.root, (v) => edit(() => { k.root = v; }))),
      field('SCALE', select(SCALES.map((x) => x.name), k.scale, (v) => edit(() => { k.scale = v; }))),
      field('OCTAVE', num(k.octave, 0, 7, (v) => edit(() => { k.octave = v; })), `lowest note ${noteName(keysNote(l, k.root, SCALES[k.scale].mask, k.octave, 3, 0).note)}`),
    );
  }
  return h('div', { class: 'editor' }, h('div', { class: 'title' }, keyboard ? 'KEYBOARD' : `BANK ${L + 1}`), ...kids);
}

// which bank the drawing shows and the button that opens it (tap a bank button to show its bank)
function bankLine(u: Unit): HTMLElement {
  const p = profileOf(u);
  const { bank: L } = previewOf(u);
  const by = bankButtons(p, L).filter(b => !factoryBluetoothKey(u, CTL_BUTTON0 + b)).map((b) => BUTTON_NAMES[b]).join(', ');
  // which button, then what it opens (or what the pads show while a KEY NOTE / SCALE button is selected)
  const sel = app.selected && app.selected.side === u.side && isButton(app.selected.ctl) ? app.selected.ctl : -1;
  const sx = sel >= 0 ? p.ctl[sel] : null;
  // a button tapped: that button and what it does; otherwise the bank shown and the button that opens it
  const bankName = (n: number) => `BANK ${n + 1}${p.layer[n].type === LAYER_KEYS ? ' KEYS' : ''}`;
  let who: string, what: string;
  if (sx) {
    who = `BUTTON ${BUTTON_NAMES[sel - CTL_BUTTON0]}`;
    if (factoryBluetoothKey(u, sel)) what = 'BLUETOOTH';
    else if (sx.type === MSG_ACTION) what = sx.number === 0 ? bankName(sx.a) : sx.number === 5 ? `PROFILE ${sx.a + 1}` : ACTIONS[sx.number];
    else if (sx.type) what = `${MSG_TYPES[sx.type]} ${sx.number} · CH ${sx.channel + 1}`;
    else what = 'OFF';
  } else {
    who = by ? `BUTTON ${by}` : L === p.startLayer ? 'START BANK' : 'NO BUTTON';
    what = bankName(L);
  }
  // two lines of fixed height: the drawing below never moves when a tap changes the text
  return h('div', { class: 'bank-line' },
    h('div', { class: 'unit-name' }, u.side === Side.LEFT ? 'LEFT CONTROLLER' : 'RIGHT CONTROLLER', u.dev ? null : h('span', { class: 'hint' }, 'offline')),
    h('div', { class: 'bank-row' },
      h('span', { class: 'bank-who' }, who),
      h('span', { class: 'bank-arrow' }, '→'),
      h('span', { class: 'bank-now' }, what)));
}

export function layoutPage(): HTMLElement {
  const units = shownUnits();
  const sel = app.selected;
  const selUnit = sel ? app.units[sel.side] : null;
  const showLayer = sel && selUnit && isPad(sel.ctl) && previewOf(selUnit).keyboard;
  const cur = app.units[app.cur];
  const anyDev = app.units.some((u) => u.dev);

  const tools = h('div', { class: 'row layout-tools' },
    field('SHOW', segmented(['BOTH', 'LEFT', 'RIGHT'], app.view, (v) => { app.view = v; changed(); })),
    anyDev ? h('div', { class: 'seg' }, h('button', {
      class: app.units.some((u) => u.identify) ? 'on' : '',
      disabled: app.busy === 'identify',
      onclick: () => {
        if (app.busy === 'identify') return;
        void run('identify', async () => {
          const on = !app.units.some((u) => u.dev && u.identify);
          const results = await Promise.allSettled(app.units.flatMap((u) => {
            const dev = u.dev;
            if (!dev) return [];
            return [(async () => {
              await dev.identify(on);
              const connected = app.units.find((unit) => unit.dev === dev);
              if (connected) connected.identify = on;
            })()];
          }));
          const failed = results.find((result) => result.status === 'rejected');
          if (failed) throw failed.reason;
        });
      },
    }, 'IDENTIFY')) : null,
  );
  const help = app.units.some((u) => u.identify)
    ? h('p', { class: 'hint' }, 'IDENTIFY: touch a control on a pad — it lights up here. Check that the drawing matches the device.')
    : h('p', { class: 'hint' }, 'Tap a control to edit it; tap a button that opens a bank to see and set up that bank. Changes go to the pads at once; SAVE writes them to their memory.');

  const edited = selUnit ?? cur;
  const editors = [
    sel && selUnit && !showLayer ? controlEditor(selUnit, sel.ctl) : null,
    // the bank's settings: for its pads and for a button that opens a bank (not for a note, CC or other action)
    !sel || sel.side !== edited.side || isPad(sel.ctl) || (isButton(sel.ctl) && profileOf(edited).ctl[sel.ctl].type === MSG_ACTION && profileOf(edited).ctl[sel.ctl].number === 0)
      ? layerEditor(edited) : null,
    sel && selUnit && isButton(sel.ctl) && profileOf(selUnit).ctl[sel.ctl].type === MSG_ACTION &&
      profileOf(selUnit).ctl[sel.ctl].number === ACT_KEYS ? layerEditor(selUnit, true) : null,
  ];
  // units side by side (wide landscape): the editors below both; stacked (phone): right under the unit edited
  const sideBySide = units.length > 1 && matchMedia(WIDE).matches;
  const placed = sideBySide
    ? [h('div', { class: 'units two' }, ...units.map(unitCard)), ...editors]
    : units.flatMap((u) => [h('div', { class: 'units' }, unitCard(u)), ...(u === edited || units.length === 1 ? editors : [])]);
  return h('div', { class: 'page layout' },
    tools, help,
    ...placed,
  );
}
