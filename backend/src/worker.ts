export type StopWorker = () => Promise<void>

export function startPeriodic(name: string, intervalMs: number, job: () => Promise<unknown>): StopWorker {
  let running: Promise<void> | null = null
  const tick = () => {
    if (running) return
    running = job()
      .then(() => undefined)
      .catch((err) => console.error(`[${name}] failed:`, err instanceof Error ? err.message : err))
      .finally(() => {
        running = null
      })
  }
  const timer = setInterval(tick, intervalMs)
  return async () => {
    clearInterval(timer)
    await running
  }
}
