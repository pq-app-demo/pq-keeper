import { parseAbi } from "viem"

export const sweeperAbi = parseAbi([
  "constructor(address register_)",
  "function register() view returns (address)",
  "function sweep(address eoa, address token) returns (uint256 amount)",
  "event Swept(address indexed eoa, address indexed token, address indexed smartAccount, uint256 amount)",
])

export const registerAbi = parseAbi(["function getSmartAccount(address eoa) view returns (address)"])

export const erc20Abi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "event Transfer(address indexed from, address indexed to, uint256 amount)",
  "event Approval(address indexed owner, address indexed spender, uint256 amount)",
])
