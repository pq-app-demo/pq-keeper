import { getAddress, isAddress, isHex, size, type Address, type Hex } from "viem"

export type TokenConfig = { address: Address; minimum: string }

export type Config = {
  chainId: number
  rpcUrl: string
  privateKey: Hex
  sweeper: Address
  startBlock: bigint
  tokens: TokenConfig[]
  confirmations: bigint
  pollIntervalMs: number
  rescanIntervalMs: number
  logRange: bigint
  stateFile: string
}

type Env = Record<string, string | undefined>

export function loadConfig(env: Env): Config {
  const privateKey = required(env, "KEEPER_PRIVATE_KEY")
  // The value itself is never put into an error message.
  if (!isHex(privateKey) || size(privateKey) !== 32) throw new Error("KEEPER_PRIVATE_KEY must be 0x followed by 64 hex characters")
  return {
    chainId: integer(env, "CHAIN_ID", undefined, 1),
    rpcUrl: required(env, "RPC_URL"),
    privateKey,
    sweeper: address(required(env, "SWEEPER"), "SWEEPER"),
    startBlock: BigInt(integer(env, "START_BLOCK", undefined, 0)),
    tokens: parseTokens(required(env, "TOKENS")),
    confirmations: BigInt(integer(env, "CONFIRMATIONS", 5, 0)),
    pollIntervalMs: integer(env, "POLL_INTERVAL_MS", 5_000, 100),
    rescanIntervalMs: integer(env, "RESCAN_INTERVAL_MS", 300_000, 1_000),
    logRange: BigInt(integer(env, "LOG_RANGE", 5_000, 1)),
    stateFile: env.STATE_FILE?.trim() || "data/state.json",
  }
}

export function parseTokens(value: string): TokenConfig[] {
  const tokens = value.split(",").map((item) => item.trim()).filter(Boolean).map((item) => {
    const [rawAddress = "", minimum = "0", ...rest] = item.split(":").map((part) => part.trim())
    if (rest.length > 0 || !/^\d+(\.\d+)?$/.test(minimum)) throw new Error(`TOKENS has an invalid entry: ${item}`)
    return { address: address(rawAddress, "TOKENS"), minimum }
  })
  if (tokens.length === 0) throw new Error("TOKENS is required")
  if (new Set(tokens.map((token) => token.address)).size !== tokens.length) throw new Error("TOKENS lists the same address twice")
  return tokens
}

function required(env: Env, name: string): string {
  const value = env[name]?.trim()
  if (!value) throw new Error(`${name} is required`)
  return value
}

function address(value: string, name: string): Address {
  if (!isAddress(value)) throw new Error(`${name} has an invalid address: ${value}`)
  return getAddress(value)
}

function integer(env: Env, name: string, fallback: number | undefined, min: number): number {
  const raw = env[name]?.trim()
  if (!raw && fallback !== undefined) return fallback
  const value = Number(raw || Number.NaN)
  if (!Number.isSafeInteger(value) || value < min) throw new Error(`${name} must be a whole number of at least ${min}`)
  return value
}
