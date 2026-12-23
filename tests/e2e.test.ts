import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  concatHex,
  createTestClient,
  encodeFunctionData,
  http,
  maxUint256,
  parseEther,
  publicActions,
  toHex,
  walletActions,
  type Abi,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { Config } from "../src/config.ts"
import { createKeeper } from "../src/keeper.ts"

// Uses the compiled contracts next door. Run `forge build` in pq-contracts first.
const OUT = join(import.meta.dirname, "../../pq-contracts/out")
const available = existsSync(join(OUT, "Sweeper.sol/Sweeper.json")) && spawnSync("anvil", ["--version"]).status === 0

const PORT = 18_545
const RPC = `http://127.0.0.1:${PORT}`
const MNEMONIC = "test test test test test test test test test test test junk"
const [deployer, user, payer] = [0, 1, 2].map((addressIndex) => mnemonicToAccount(MNEMONIC, { addressIndex })) as [
  ReturnType<typeof mnemonicToAccount>,
  ReturnType<typeof mnemonicToAccount>,
  ReturnType<typeof mnemonicToAccount>,
]

const chain = createTestClient({ mode: "anvil", chain: foundry, transport: http(RPC), cacheTime: 0, pollingInterval: 50 })
  .extend(publicActions)
  .extend(walletActions)

type Artifact = { abi: Abi; bytecode: { object: Hex } }
function artifact(name: string): Artifact {
  return JSON.parse(readFileSync(join(OUT, `${name}.sol/${name}.json`), "utf8")) as Artifact
}

async function deploy(name: string, args: unknown[] = []): Promise<Address> {
  const { abi, bytecode } = artifact(name)
  const hash = await chain.deployContract({ account: deployer, abi, bytecode: bytecode.object, args })
  return (await chain.waitForTransactionReceipt({ hash })).contractAddress!
}

async function send(account: typeof user, address: Address, name: string, functionName: string, args: unknown[]) {
  const hash = await chain.writeContract({ account, address, abi: artifact(name).abi, functionName, args })
  const receipt = await chain.waitForTransactionReceipt({ hash })
  expect(receipt.status).toBe("success")
}

describe.skipIf(!available)("keeper on Anvil", () => {
  let anvil: ChildProcess
  let register: Address
  let factory: Address
  let token: Address
  let sweeper: Address
  let config: Config
  const events: { event: string; fields?: Record<string, unknown> }[] = []
  const log = (event: string, fields?: Record<string, unknown>) => { events.push({ event, fields }) }

  const balance = (owner: Address) =>
    chain.readContract({ address: token, abi: artifact("DemoERC20").abi, functionName: "balanceOf", args: [owner] })
  const smartAccount = () =>
    chain.readContract({ address: register, abi: artifact("PQRegister").abi, functionName: "getSmartAccount", args: [user.address] }) as Promise<Address>

  beforeAll(async () => {
    anvil = spawn("anvil", ["--port", String(PORT), "--silent"], { stdio: "ignore" })
    for (let attempt = 0; ; attempt++) {
      try {
        await chain.getChainId()
        break
      } catch (error) {
        if (attempt > 100) throw error
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }

    const precompile = await deploy("MockPQPrecompile")
    const verify = await deploy("PQVerify", [precompile])
    register = await deploy("PQRegister")
    factory = await deploy("SmartAccountFactory", [register, verify])
    await send(deployer, register, "PQRegister", "setFactory", [factory])
    token = await deploy("DemoERC20")
    sweeper = await deploy("Sweeper", [register])
    await send(deployer, token, "DemoERC20", "mint", [payer.address, parseEther("1000")])

    const privateKey = generatePrivateKey()
    await chain.setBalance({ address: privateKeyToAccount(privateKey).address, value: parseEther("1") })
    config = {
      chainId: foundry.id,
      rpcUrl: RPC,
      privateKey,
      sweeper,
      startBlock: 0n,
      tokens: [{ address: token, minimum: "1" }],
      confirmations: 0n,
      pollIntervalMs: 100,
      rescanIntervalMs: 3_600_000,
      logRange: 3n,
      stateFile: join(mkdtempSync(join(tmpdir(), "pq-keeper-")), "state.json"),
    }
  }, 30_000)

  afterAll(() => { anvil?.kill() })

  it("follows deposits, survives a restart, stops on revoke, and leaves funds spendable", async () => {
    let keeper = await createKeeper(config, log)

    // Approved and funded, but not registered yet: nothing may move.
    await send(user, token, "DemoERC20", "approve", [sweeper, maxUint256])
    await send(payer, token, "DemoERC20", "transfer", [user.address, parseEther("5")])
    await keeper.tick()
    expect(await balance(user.address)).toBe(parseEther("5"))
    expect(events.at(-1)?.fields?.reason).toBe("not-registered")

    // After a restart the saved user is picked up again, now with an account.
    await send(user, factory, "SmartAccountFactory", "createAccount", [user.address, 1, toHex(1, { size: 1952 }), toHex(0, { size: 32 })])
    const account = await smartAccount()
    keeper = await createKeeper(config, log)
    await keeper.tick()
    expect(await balance(user.address)).toBe(0n)
    expect(await balance(account)).toBe(parseEther("5"))

    // A plain transfer to the EOA is enough from here on.
    await send(payer, token, "DemoERC20", "transfer", [user.address, parseEther("7")])
    await keeper.tick()
    expect(await balance(account)).toBe(parseEther("12"))

    // Dust stays until the balance reaches the minimum.
    await send(payer, token, "DemoERC20", "transfer", [user.address, parseEther("0.4")])
    await keeper.tick()
    expect(await balance(user.address)).toBe(parseEther("0.4"))
    await send(payer, token, "DemoERC20", "transfer", [user.address, parseEther("0.6")])
    await keeper.tick()
    expect(await balance(account)).toBe(parseEther("13"))

    // Deposits made while the keeper is down are caught up.
    await send(payer, token, "DemoERC20", "transfer", [user.address, parseEther("2")])
    keeper = await createKeeper(config, log)
    await keeper.tick()
    expect(await balance(account)).toBe(parseEther("15"))

    // Revoked: tokens stay in the EOA.
    await send(user, token, "DemoERC20", "approve", [sweeper, 0n])
    await send(payer, token, "DemoERC20", "transfer", [user.address, parseEther("3")])
    await keeper.tick()
    expect(await balance(user.address)).toBe(parseEther("3"))
    expect(events.at(-1)?.fields?.reason).toBe("allowance-too-low")

    // Swept tokens can leave through execute. The local precompile stub accepts any ML-DSA signature.
    const accountAbi = artifact("SmartAccount").abi
    const data = encodeFunctionData({ abi: artifact("DemoERC20").abi, functionName: "transfer", args: [payer.address, parseEther("15")] })
    const deadline = (await chain.getBlock()).timestamp + 3_600n
    const [innerHash] = (await chain.readContract({
      address: account, abi: accountAbi, functionName: "hashIntent", args: [token, 0n, data, deadline],
    })) as [Hex, Hex]
    const ecdsaSig = await user.signMessage({ message: { raw: innerHash } })
    await send(user, account, "SmartAccount", "execute", [token, 0n, data, deadline, ecdsaSig, concatHex([toHex(0, { size: 3309 })])])
    expect(await balance(account)).toBe(0n)

    expect(events.filter((item) => item.event === "sweep-failed" || item.event === "scan-failed")).toEqual([])
  }, 60_000)

  it("refuses an RPC on the wrong chain", async () => {
    await expect(createKeeper({ ...config, chainId: 97 }, log)).rejects.toThrow("CHAIN_ID is 97")
  })
})
