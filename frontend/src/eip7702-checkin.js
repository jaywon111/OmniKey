import { ethers } from "ethers";

export const HEARTBEAT_DELEGATE_ABI = [
  "function executeAndPing(address vault, uint256 vaultId, address target, uint256 value, bytes calldata data) external payable returns (bytes memory result, bool pingSucceeded)",
];

const delegateIface = new ethers.Interface(HEARTBEAT_DELEGATE_ABI);

export function encodeExecuteAndPing({ vaultAddress, vaultId, target, valueEth = "0", data = "0x" }) {
  if (!ethers.isAddress(vaultAddress)) throw new Error("Invalid vault contract address.");
  if (!ethers.isAddress(target)) throw new Error("Invalid recipient or target address.");
  const valueWei = ethers.parseEther(String(valueEth || "0"));
  return {
    valueWei,
    calldata: delegateIface.encodeFunctionData("executeAndPing", [
      vaultAddress,
      BigInt(vaultId),
      target,
      valueWei,
      data || "0x",
    ]),
  };
}

export async function sendDelegatedCheckInTx({
  ethereum,
  fromAddress,
  delegateAddress,
  vaultAddress,
  vaultId,
  target,
  valueEth = "0",
  chainIdHex = "0x14a34",
}) {
  if (!ethereum?.request) {
    throw new Error("No injected EVM wallet detected.");
  }
  if (!ethers.isAddress(delegateAddress)) {
    throw new Error("Set a deployed HeartbeatDelegate address on Base Sepolia first.");
  }
  const { valueWei, calldata } = encodeExecuteAndPing({
    vaultAddress,
    vaultId,
    target,
    valueEth,
  });

  const txParams = {
    from: fromAddress,
    to: fromAddress,
    chainId: chainIdHex,
    value: valueWei > 0n ? `0x${valueWei.toString(16)}` : "0x0",
    data: calldata,
  };

  if (typeof ethereum.signAuthorization === "function") {
    try {
      const auth = await ethereum.signAuthorization({
        contractAddress: delegateAddress,
        chainId: Number.parseInt(chainIdHex, 16),
      });
      if (auth) txParams.authorizationList = [auth];
    } catch {
      // Wallet may already have EIP-7702 code delegated or handle authorization during send.
    }
  }

  return ethereum.request({
    method: "eth_sendTransaction",
    params: [txParams],
  });
}
