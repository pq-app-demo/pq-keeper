export type Log = (event: string, fields?: Record<string, unknown>) => void

/** One JSON object per line, so any log collector can read it. */
export const log: Log = (event, fields = {}) => {
  console.log(
    JSON.stringify({ time: new Date().toISOString(), event, ...fields }, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    ),
  )
}

export function errorText(error: unknown): string {
  if (typeof error === "object" && error && "shortMessage" in error) {
    const { shortMessage, details } = error as { shortMessage: string; details?: string }
    return details && !shortMessage.includes(details) ? `${shortMessage} ${details}` : shortMessage
  }
  return error instanceof Error ? error.message : String(error)
}
