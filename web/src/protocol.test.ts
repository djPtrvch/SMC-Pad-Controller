import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ACT_MIX, ACT_SEQ, ALLOW_MODE_SWITCH, CTL_BUTTON0, CTL_KNOB0, CURVES, MSG_ACTION, PROFILE_BYTES, SCALES, Side, defaultProfile, deserializeProfile, keysNote, pack7, packedSize, paletteRgb, serializeProfile, unpack7, velocityLut,
} from './protocol';

// written by the firmware's host tests (tests/host/run.sh)
const vectors = JSON.parse(readFileSync(new URL('../../tests/vectors/vectors.json', import.meta.url), 'utf8'));

describe('same bytes as the firmware', () => {
  it('profile size', () => expect(vectors.profileBytes).toBe(PROFILE_BYTES));
  it('default profiles', () => {
    expect(Array.from(serializeProfile(defaultProfile(Side.RIGHT)))).toEqual(vectors.defaultRight);
    expect(Array.from(serializeProfile(defaultProfile(Side.LEFT)))).toEqual(vectors.defaultLeft);
  });
  it('velocity curves', () => {
    const s = { ...defaultProfile(Side.RIGHT).sens, ...vectors.lutSens };
    CURVES.forEach((_, c) => expect(velocityLut({ ...s, curve: c })).toEqual(vectors.luts[c]));
  });
  it('KEYS notes', () => {
    for (const [layout, rowStep, root, scale, octave, row, col, note, kind] of vectors.keys) {
      const l = { type: 2, channel: 0, layout, rowStep, rootColor: 0, scaleColor: 0, outColor: 0, pressedColor: 0 };
      expect(keysNote(l, root, SCALES[scale].mask, octave, row, col)).toEqual({ note, kind });
    }
  });
});

describe('packing and round trip', () => {
  it('pack7', () => {
    const b = Uint8Array.from({ length: 300 }, (_, i) => (i * 37 + 11) & 255);
    const p = pack7(b);
    expect(p.length).toBe(packedSize(300));
    expect(p.every((v) => v < 128)).toBe(true);
    expect(Array.from(unpack7(p))).toEqual(Array.from(b));
  });
  it('profile', () => {
    const p = defaultProfile(Side.LEFT);
    p.name = 'Drums';
    p.sens.curve = 7;
    const q = deserializeProfile(serializeProfile(p))!;
    expect(q).toEqual(p);
  });
});


it('migrates explicit dim swatches while keeping off and saving Switch only for mode actions', () => {
  const p = defaultProfile(Side.LEFT);
  Object.assign(p.ctl[0], { a: 18, b: 23, c: 16 });
  p.ctl[1].c = 27;
  Object.assign(p.ctl[CTL_BUTTON0 + 3], { type: MSG_ACTION, number: ACT_SEQ, mode: 2 });
  Object.assign(p.ctl[CTL_BUTTON0 + 4], { type: 2, mode: 2 });
  const q = deserializeProfile(serializeProfile(p))!;
  expect(q.ctl[0]).toMatchObject({ a: 34, b: 39, c: 0 });
  expect(q.ctl[1].c).toBe(43);
  expect(q.ctl[CTL_BUTTON0 + 3].mode).toBe(2);
  expect(q.ctl[CTL_BUTTON0 + 4].mode).toBe(0);
});

it('keeps saved MIDI assignments while migrating old Bank actions and retaining palette codes', () => {
  const old = defaultProfile(Side.LEFT);
  old.ctl[CTL_KNOB0].channel = 12;
  const bank = old.ctl.slice(CTL_BUTTON0, CTL_KNOB0).find(x => x.type === MSG_ACTION)!;
  bank.d = 0;
  bank.mode = 0; // 0.8.5 treated Bank as latched irrespective of this field.
  old.ctl[0].a = 2;
  old.ctl[0].b = 34;
  old.ctl[0].c = 0;
  const migrated = deserializeProfile(serializeProfile(old))!;
  expect(migrated.ctl[CTL_KNOB0].channel).toBe(12);
  expect(migrated.ctl.slice(CTL_BUTTON0, CTL_KNOB0).find(x => x.type === MSG_ACTION)).toMatchObject({ d: 1, mode: 1 });
  expect(migrated.ctl[0]).toMatchObject({ a: 2, b: 34, c: 0 });
  expect(paletteRgb(0, 127)).toBe(0);
  expect(paletteRgb(18, 127)).toBe(0x180000);
  expect(paletteRgb(23, 127)).toBe(0x001800);
  expect(paletteRgb(27, 127)).toBe(0x000018);
  expect(paletteRgb(34, 16)).toBe(0xff0000);
});

it('preserves the mode-switch flag and the separate Bluetooth Scale mode in v3 profiles', () => {
  const p = defaultProfile(Side.LEFT);
  Object.assign(p.ctl[CTL_BUTTON0 + 1], { type: MSG_ACTION, number: 0, mode: 0, b: 2, d: 1 | ALLOW_MODE_SWITCH });
  Object.assign(p.ctl[CTL_BUTTON0 + 2], { type: MSG_ACTION, number: ACT_MIX, mode: 2, d: ALLOW_MODE_SWITCH });
  Object.assign(p.ctl[CTL_BUTTON0 + 3], { type: 2, mode: 1, d: 6 | ALLOW_MODE_SWITCH });
  const q = deserializeProfile(serializeProfile(p))!;
  expect(q.ctl[CTL_BUTTON0 + 1]).toMatchObject({ mode: 0, b: 2, d: 17 });
  expect(q.ctl[CTL_BUTTON0 + 2]).toMatchObject({ number: ACT_MIX, mode: 2, d: 16 });
  expect(q.ctl[CTL_BUTTON0 + 3]).toMatchObject({ mode: 1, d: 22 });
});
