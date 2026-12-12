import { expect, it } from 'vitest';
import { padPreview, specialPadPreview } from './pad-preview';
import {
  ACT_KEYS, ACT_LAYER, ACT_MUTE, ACT_SEQ, ACT_TRACKS, CTL_BUTTON0, LAYER_KEYS, MSG_ACTION,
  Side, defaultProfile, deserializeProfile, padAt, padPosition, serializeProfile,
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
    expect(specialPadPreview(preview.action, (3 - row) * 4 + col)).toEqual({
      label: ['STEP 16', 'MUTE 16', 'TRACK 16'][offset],
      channel: [2, 5, 6][offset],
    });
  }
  expect(padPreview(saved, 0, CTL_BUTTON0 + 6)).toEqual({ bank: 0, action: undefined, keyboard: false });
});
