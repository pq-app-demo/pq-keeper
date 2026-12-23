import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import type { Address } from "viem"

/** Per token: the next block to scan, and every EOA that has ever approved the Sweeper. */
export type TokenState = { nextBlock: bigint; users: Set<Address> }
export type State = Map<Address, TokenState>

type Identity = { chainId: number; sweeper: Address }
type StateFile = Identity & { tokens: Record<Address, { nextBlock: string; users: Address[] }> }

export function loadState(file: string, identity: Identity): State {
  let raw: string
  try {
    raw = readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map()
    throw error
  }
  const parsed = JSON.parse(raw) as StateFile
  if (parsed.chainId !== identity.chainId || parsed.sweeper !== identity.sweeper) {
    throw new Error(`${file} belongs to another chain or Sweeper. Move it away or set a different STATE_FILE.`)
  }
  return new Map(
    Object.entries(parsed.tokens).map(([token, entry]) => [
      token as Address,
      { nextBlock: BigInt(entry.nextBlock), users: new Set(entry.users) },
    ]),
  )
}

/** Writes to a temporary file first, so a crash cannot leave a half-written state file. */
export function saveState(file: string, identity: Identity, state: State): void {
  const content: StateFile = {
    ...identity,
    tokens: Object.fromEntries(
      [...state].map(([token, entry]) => [token, { nextBlock: entry.nextBlock.toString(), users: [...entry.users] }]),
    ),
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, `${JSON.stringify(content, null, 2)}\n`)
  renameSync(`${file}.tmp`, file)
}
