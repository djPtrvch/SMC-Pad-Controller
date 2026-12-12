import { expect, it } from 'vitest';
import { padPreview, pickerPadPreview, specialPadPreview } from './pad-preview';
import {
  ACT_KEYS, ACT_LAYER, ACT_MUTE, ACT_ROOT, ACT_SCALE, ACT_SEQ, ACT_TRACKS, CTL_BUTTON0, LAYER_KEYS, MSG_ACTION,
  Side, defaultProfile, deserializeProfile, padAt, padPosition, serializeProfile, setSpecialMapping, specialMapping, SCALES, paletteRgb, DIM_LED,
} from './protocol';

it.each([Side.LEFT, Side.RIGHT])('previews the newly selected action from saved profiles for side %s', side => {
  const profile = defaultProfile(side);
  profile.layer[5].type = LAYER_KEYS;
  const actions = [ACT_LAYER, ACT_KEYS, ACT_SEQ, ACT_MUTE, ACT_TRACKS];
  for (const [offset, number] of actions.entries()) {
    Object.assign(profile.ctl[CTL_BUTTON0 + offset + 1], { type: MSG_ACTION, number, a: 5, d: 1, mode: 0 });
  }
  Object.assign(profile.ctl[CTL_BUTTON0 + 6], { type: 1, d: 12 });
  const saved = deserializeProfile(serializeProfile(profile))!;
  expect(saved.ctl[CTL_BUTTON0 + 6].d).toBe(12);
  expect(padPreview(saved, 0, CTL_BUTTON0 + 1)).toEqual({ bank: 5, action: ACT_LAYER, keyboard: true });
  expect(padPreview(saved, 0, CTL_BUTTON0 + 2)).toMatchObject({ action: ACT_KEYS, keyboard: true });
  for (const [offset, action] of actions.slice(2).entries()) {
    const preview = padPreview(saved, 0, CTL_BUTTON0 + offset + 3);
    expect(preview).toEqual({ bank: 0, action, keyboard: false });
    const [row, col] = padPosition(side, padAt(side, 0, 3));
    expect(specialPadPreview(saved, side, preview.action, (3 - row) * 4 + col)).toEqual({
      label: ['STEP 16', 'MUTE 16', 'TRACK 16'][offset],
      channel: (side === Side.LEFT ? 11 : 14) + offset, number: 51, type: 'CC',
    });
  }
  expect(padPreview(saved, 0, CTL_BUTTON0 + 6)).toEqual({ bank: 0, action: undefined, keyboard: false });
});

it.each([Side.LEFT, Side.RIGHT])('stores CC ranges independently of pad banks on side %s', side => {
  const p = defaultProfile(side);
  const previous = { ...p.ctl[0] };
  for (const [offset, action] of [ACT_SEQ, ACT_MUTE, ACT_TRACKS].entries()) {
    setSpecialMapping(p, action, offset + 2, 127);
  }
  const restored = deserializeProfile(serializeProfile(p))!;
  expect(restored.ctl[0]).toEqual(previous);
  expect(specialMapping(restored, side, ACT_SEQ)).toEqual({ channel: 2, firstCC: 112 });
  expect(specialPadPreview(restored, side, ACT_MUTE, 15)).toMatchObject({ channel: 4, number: 127, type: 'CC' });
  expect(specialPadPreview(restored, side, ACT_TRACKS, 15, false)).toMatchObject({ channel: 6, number: 51, type: 'NOTE' });
});

it('shows each valid picker slot in bright white or yellow independently of scale membership', () => {
  const p = defaultProfile(Side.RIGHT);
  p.keys.root = 4;
  p.keys.scale = 9;
  for (const [action, count, selected] of [[ACT_ROOT, 12, 4], [ACT_SCALE, SCALES.length, 9]]) {
    for (let slot = 0; slot < 16; slot++) {
      expect(pickerPadPreview(p, action, slot).color).toBe(slot >= count ? 0 : slot === selected ? 5 : 1);
    }
  }
  expect(paletteRgb(0, 127)).toBe(0);
  expect(paletteRgb(17, 127)).toBe(paletteRgb(1, DIM_LED));
  expect(paletteRgb(1, 127)).toBe(0xffffff);
  expect(paletteRgb(5, 127)).toBe(0xffc000);
});
