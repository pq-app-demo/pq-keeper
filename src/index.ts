import { setTimeout as sleep } from "node:timers/promises"
import { loadConfig } from "./config.ts"
import { createKeeper } from "./keeper.ts"
import { errorText, log } from "./log.ts"

const stop = new AbortController()
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  // The current tick finishes first, so a submitted transaction is still tracked.
  process.on(signal, () => stop.abort())
}

try {
  const config = loadConfig(process.env)
  const keeper = await createKeeper(config, log)
  if (process.argv.includes("--once")) {
    await keeper.tick()
  } else {
    while (!stop.signal.aborted) {
      try {
        await keeper.tick()
      } catch (error) {
        log("tick-failed", { error: errorText(error) })
      }
      await sleep(config.pollIntervalMs, undefined, { signal: stop.signal }).catch(() => {})
    }
    log("stopped")
  }
} catch (error) {
  log("fatal", { error: errorText(error) })
  process.exitCode = 1
}
