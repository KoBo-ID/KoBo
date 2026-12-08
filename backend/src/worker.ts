export type StopWorker = () => Promise<void>

export function startPeriodic(
  name: string,
  intervalMs: number,
  job: () => Promise<unknown>,
): StopWorker {
  let running: Promise<void> | null = null
  const runJob = async () => {
    try {
      await job()
    } catch (error) {
      console.error(`[${name}] failed:`, error instanceof Error ? error.message : error)
    } finally {
      running = null
    }
  }
  const tick = () => {
    if (running) {
      return
    }

    running = runJob()
  }
  const timer = setInterval(tick, intervalMs)

  return async () => {
    clearInterval(timer)
    await running
  }
}
