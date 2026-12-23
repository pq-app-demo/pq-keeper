import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAbiItem,
  http,
  parseEther,
  parseUnits,
  zeroAddress,
  type Address,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { erc20Abi, registerAbi, sweeperAbi } from "./abi.ts"
import type { Config } from "./config.ts"
import { errorText, type Log } from "./log.ts"
import { loadState, saveState } from "./state.ts"

const LOW_GAS_BALANCE = parseEther("0.005")
const MAX_RETRY_MS = 300_000
/** RPC nodes limit how many values one topic filter may hold. */
const USERS_PER_QUERY = 200

type Job = { token: Address; eoa: Address; attempts: number; notBefore: number }

export type SkipReason = "not-registered" | "below-minimum" | "allowance-too-low"

export function skipReason(input: {
  smartAccount: Address
  balance: bigint
  allowance: bigint
  minimum: bigint
}): SkipReason | null {
  if (input.balance === 0n || input.balance < input.minimum) return "below-minimum"
  if (input.smartAccount === zeroAddress) return "not-registered"
  if (input.allowance < input.balance) return "allowance-too-low"
  return null
}

export function retryDelay(attempts: number): number {
  return Math.min(5_000 * 2 ** (attempts - 1), MAX_RETRY_MS)
}

export type Keeper = {
  /** Scans new blocks, then sweeps whatever is due. */
  tick: () => Promise<void>
}

export async function createKeeper(config: Config, log: Log): Promise<Keeper> {
  const chain = defineChain({
    id: config.chainId,
    name: `Chain ${config.chainId}`,
    nativeCurrency: { name: "Native", symbol: "NATIVE", decimals: 18 },
    rpcUrls: { default: { http: [config.rpcUrl] } },
  })
  const account = privateKeyToAccount(config.privateKey)
  // cacheTime 0: a cached block number would hide new blocks from fast polling.
  const client = createPublicClient({ chain, transport: http(), cacheTime: 0, pollingInterval: 1_000 })
  const wallet = createWalletClient({ account, chain, transport: http() })
  const identity = { chainId: config.chainId, sweeper: config.sweeper }

  const actualChainId = await client.getChainId()
  if (actualChainId !== config.chainId) throw new Error(`RPC_URL is chain ${actualChainId}, but CHAIN_ID is ${config.chainId}`)
  const register = await client.readContract({ address: config.sweeper, abi: sweeperAbi, functionName: "register" })

  const minimums = new Map<Address, bigint>()
  const state = loadState(config.stateFile, identity)
  for (const token of config.tokens) {
    const decimals = await client.readContract({ address: token.address, abi: erc20Abi, functionName: "decimals" })
    minimums.set(token.address, parseUnits(token.minimum, decimals))
    if (!state.has(token.address)) state.set(token.address, { nextBlock: config.startBlock, users: new Set() })
  }

  const jobs = new Map<string, Job>()
  let nextRescan = 0

  function enqueue(token: Address, eoa: Address): void {
    const id = `${token}:${eoa}`
    if (!jobs.has(id)) jobs.set(id, { token, eoa, attempts: 0, notBefore: 0 })
  }

  async function scanToken(token: Address, safeBlock: bigint): Promise<void> {
    const entry = state.get(token)!
    while (entry.nextBlock <= safeBlock) {
      const fromBlock = entry.nextBlock
      const last = fromBlock + config.logRange - 1n
      const toBlock = last < safeBlock ? last : safeBlock

      // Approvals first: a new user's existing balance is checked even if no later transfer arrives.
      const approvals = await client.getLogs({
        address: token,
        event: getAbiItem({ abi: erc20Abi, name: "Approval" }),
        args: { spender: config.sweeper },
        fromBlock,
        toBlock,
        strict: true,
      })
      const approved = approvals.map((item) => item.args.owner)

      const users = [...entry.users]
      const received: Address[] = []
      for (let start = 0; start < users.length; start += USERS_PER_QUERY) {
        const transfers = await client.getLogs({
          address: token,
          event: getAbiItem({ abi: erc20Abi, name: "Transfer" }),
          args: { to: users.slice(start, start + USERS_PER_QUERY) },
          fromBlock,
          toBlock,
          strict: true,
        })
        received.push(...transfers.map((item) => item.args.to))
      }

      for (const eoa of approved) {
        if (!entry.users.has(eoa)) log("user-added", { token, eoa })
        entry.users.add(eoa)
      }
      for (const eoa of [...approved, ...received]) enqueue(token, eoa)
      entry.nextBlock = toBlock + 1n
      saveState(config.stateFile, identity, state)
    }
  }

  async function sweep({ token, eoa }: Job): Promise<void> {
    const [smartAccount, balance, allowance] = await Promise.all([
      client.readContract({ address: register, abi: registerAbi, functionName: "getSmartAccount", args: [eoa] }),
      client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [eoa] }),
      client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [eoa, config.sweeper] }),
    ])
    const reason = skipReason({ smartAccount, balance, allowance, minimum: minimums.get(token)! })
    if (reason) {
      // Empty balances are the normal idle case, so they are not logged.
      if (balance > 0n) log("skipped", { token, eoa, balance, reason })
      return
    }

    const { request } = await client.simulateContract({
      account,
      address: config.sweeper,
      abi: sweeperAbi,
      functionName: "sweep",
      args: [eoa, token],
    })
    const hash = await wallet.writeContract(request)
    log("submitted", { token, eoa, balance, hash })
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 })
    if (receipt.status !== "success") throw new Error(`Transaction ${hash} reverted`)
    log("swept", { token, eoa, smartAccount, amount: balance, hash })
  }

  async function runJobs(): Promise<void> {
    // One at a time: a single key sends every transaction, so nonces stay in order.
    for (const [id, job] of [...jobs]) {
      if (job.notBefore > Date.now()) continue
      try {
        await sweep(job)
        jobs.delete(id)
      } catch (error) {
        job.attempts += 1
        const delay = retryDelay(job.attempts)
        job.notBefore = Date.now() + delay
        log("sweep-failed", { token: job.token, eoa: job.eoa, attempts: job.attempts, retryInMs: delay, error: errorText(error) })
      }
    }
  }

  async function rescan(): Promise<void> {
    // Covers missed events, late registrations, and jobs lost in a restart.
    for (const token of minimums.keys()) {
      for (const eoa of state.get(token)!.users) enqueue(token, eoa)
    }
    const gasBalance = await client.getBalance({ address: account.address })
    if (gasBalance < LOW_GAS_BALANCE) log("low-gas-balance", { keeper: account.address, balance: gasBalance })
  }

  log("started", {
    chainId: config.chainId,
    keeper: account.address,
    sweeper: config.sweeper,
    register,
    tokens: config.tokens.map((token) => token.address),
  })

  return {
    async tick() {
      const safeBlock = (await client.getBlockNumber()) - config.confirmations
      for (const token of minimums.keys()) {
        try {
          await scanToken(token, safeBlock)
        } catch (error) {
          // A failed scan must not stop sweeps for users that are already known.
          log("scan-failed", { token, nextBlock: state.get(token)!.nextBlock, error: errorText(error) })
        }
      }
      if (Date.now() >= nextRescan) {
        await rescan()
        nextRescan = Date.now() + config.rescanIntervalMs
      }
      await runJobs()
    },
  }
}
