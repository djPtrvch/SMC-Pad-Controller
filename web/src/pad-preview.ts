import {
  ACT_KEYS, ACT_LAYER, ACT_ROOT, ACT_SCALE, ACT_SEQ, ACT_TRACKS,
  LAYER_KEYS, MSG_ACTION, PADS, type Profile, Side, SCALES, NOTE_NAMES, isButton, isPad, specialMapping,
} from './protocol';

export function padPreview(profile: Profile, liveBank: number, selected?: number) {
  let bank = selected !== undefined && isPad(selected) ? Math.floor(selected / PADS) : liveBank;
  const button = selected !== undefined && isButton(selected) ? profile.ctl[selected] : undefined;
  const action = button?.type === MSG_ACTION ? button.number : undefined;
  if (action === ACT_LAYER && button) bank = button.a;
  if (action === ACT_KEYS && profile.layer[bank].type !== LAYER_KEYS)
    bank = Math.max(0, profile.layer.findIndex(layer => layer.type === LAYER_KEYS));
  return { bank, action, keyboard: action === ACT_KEYS || profile.layer[bank].type === LAYER_KEYS };
}

export function specialPadPreview(profile: Profile, side: Side, action: number | undefined, slot: number, useCC = true) {
  if (action === undefined || action < ACT_SEQ || action > ACT_TRACKS) return undefined;
  const label = `${['STEP', 'MUTE', 'TRACK'][action - ACT_SEQ]} ${slot + 1}`;
  const { channel, firstCC } = specialMapping(profile, side, action);
  return useCC ? { label, channel: channel + 1, number: firstCC + slot, type: 'CC' }
    : { label, channel: [2, 5, 6][action - ACT_SEQ], number: 36 + slot, type: 'NOTE' };
}

export function pickerPadPreview(profile: Profile, action: number, slot: number) {
  const root = action === ACT_ROOT;
  const label = root ? NOTE_NAMES[slot] : SCALES[slot]?.short;
  const selected = slot === (root ? profile.keys.root : profile.keys.scale);
  return { label: label ?? '', selected: !!label && selected, color: label ? selected ? 5 : 1 : 0 };
}

export const isPickerPreview = (action: number | undefined) => action === ACT_ROOT || action === ACT_SCALE;
