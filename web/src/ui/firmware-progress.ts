// OTA stage progress is reported separately by JieLi. Reserve the last two
// points for reboot and the live version check.
export function firmwareProgress(current: number, value: number, stage: 'prepare' | 'write') {
  if (!Number.isFinite(value)) return current
  const part = Math.min(100, Math.max(0, value)) / 100
  const overall = stage === 'prepare' ? 10 * part : 10 + 88 * part
  return Math.max(current, Math.floor(overall))
}
