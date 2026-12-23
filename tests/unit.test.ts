import { mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { zeroAddress, type Address } from "viem"
import { describe, expect, it } from "vitest"
import { loadConfig, parseTokens } from "../src/config.ts"
import { retryDelay, skipReason } from "../src/keeper.ts"
import { loadState, saveState, type State } from "../src/state.ts"

const A: Address = "0x1111111111111111111111111111111111111111"
const B: Address = "0x2222222222222222222222222222222222222222"

const env = {
  CHAIN_ID: "97",
  RPC_URL: "http://localhost",
  KEEPER_PRIVATE_KEY: `0x${"1".repeat(64)}`,
  SWEEPER: A,
  START_BLOCK: "10",
  TOKENS: `${B}:1.5`,
}

describe("config", () => {
  it("applies defaults", () => {
    expect(loadConfig(env)).toMatchObject({
      chainId: 97,
      startBlock: 10n,
      confirmations: 5n,
      logRange: 5_000n,
      stateFile: "data/state.json",
      tokens: [{ address: B, minimum: "1.5" }],
    })
  })

  it("names the missing or invalid setting and never prints the key", () => {
    expect(() => loadConfig({ ...env, SWEEPER: "" })).toThrow("SWEEPER is required")
    expect(() => loadConfig({ ...env, START_BLOCK: "" })).toThrow("START_BLOCK must be a whole number")
    expect(() => loadConfig({ ...env, CONFIRMATIONS: "-1" })).toThrow("CONFIRMATIONS")
    try {
      loadConfig({ ...env, KEEPER_PRIVATE_KEY: "0xsecret" })
      expect.unreachable()
    } catch (error) {
      expect(String(error)).toContain("KEEPER_PRIVATE_KEY")
      expect(String(error)).not.toContain("secret")
    }
  })

  it("parses tokens", () => {
    expect(parseTokens(`${A}, ${B}:2`)).toEqual([{ address: A, minimum: "0" }, { address: B, minimum: "2" }])
    for (const bad of [",", "0x12", `${A}:-1`, `${A}:1:2`, `${A},${A}`]) expect(() => parseTokens(bad)).toThrow("TOKENS")
  })
})

describe("sweep decision", () => {
  const ready = { smartAccount: B, balance: 5n, allowance: 5n, minimum: 5n }
  it("sweeps only when registered, above the minimum, and fully approved", () => {
    expect(skipReason(ready)).toBeNull()
    expect(skipReason({ ...ready, minimum: 0n, balance: 0n })).toBe("below-minimum")
    expect(skipReason({ ...ready, minimum: 6n })).toBe("below-minimum")
    expect(skipReason({ ...ready, smartAccount: zeroAddress })).toBe("not-registered")
    expect(skipReason({ ...ready, allowance: 4n })).toBe("allowance-too-low")
  })

  it("backs off up to five minutes", () => {
    expect([1, 2, 3, 20].map(retryDelay)).toEqual([5_000, 10_000, 20_000, 300_000])
  })
})

describe("state", () => {
  it("round-trips, leaves no temporary file, and rejects another deployment", () => {
    const dir = mkdtempSync(join(tmpdir(), "pq-keeper-"))
    const file = join(dir, "state.json")
    const identity = { chainId: 97, sweeper: A }
    const state: State = new Map([[B, { nextBlock: 12n, users: new Set([A]) }]])

    expect(loadState(file, identity).size).toBe(0)
    saveState(file, identity, state)
    expect(loadState(file, identity)).toEqual(state)
    expect(readdirSync(dir)).toEqual(["state.json"])
    expect(() => loadState(file, { ...identity, chainId: 1 })).toThrow("another chain or Sweeper")

    writeFileSync(file, "{")
    expect(() => loadState(file, identity)).toThrow()
  })
})
