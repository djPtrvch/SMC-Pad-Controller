/** Bound the whole operation, including browser GATT calls that can stay pending. */
export async function withBleDeadline<T>(
  ms: number, stage: () => string, run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`Bluetooth timeout · ${stage()}`)
      controller.abort(error)
      reject(error)
    }, ms)
  })
  try {
    return await Promise.race([timeout, run(controller.signal)])
  } finally {
    clearTimeout(timer)
  }
}
