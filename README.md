# OmniKey — Cross-Chain Inheritance Protocol

## Deployment status

[`deployments.json`](./deployments.json) is the source of truth for deployment addresses. A missing `releaseVersion` (or `releaseVersion: 0`) means the top-level records are historical, not a working release 1 pair. After activation, use the top-level `baseSepolia.vaultAddress` and `reactiveLasna.reactiveAddress` from `releaseVersion: 1`; `legacy` retains the previous records for reference.

**A new Base Vault address is required.** The [historical Vault was deployed](https://base-sepolia.blockscout.com/tx/0x802689f4a861c171f692c230dbe791a360bcdc65f5b6244555a5ebb4705444ad) with its immutable `_SERVICE_PROVIDER` set to the deployer wallet, not the Base Sepolia callback proxy. The old Vault rejects calls from the real proxy, and redeploying only the watcher or changing its authorization cannot fix that immutable setting. Activation of a new pair **does not migrate** old vaults, balances, approvals, claim passes, or activity. Do not deposit to the old address expecting the new watcher to manage it.

## Deploy and activate release 1

Run these commands in one **Bash** session from the repository root. You need recent Foundry (`forge`, `cast`), Node.js 22+ with npm, `jq`, and one testnet signer funded with Base Sepolia ETH and Lasna lREACT (deployment values **plus** transaction fees). Set credentialed RPC overrides through your secret manager if needed; do not commit secrets or run with shell tracing (`set -x`).

### 1. Build and check the target networks without broadcasting

```bash
set +x
set -euo pipefail
export BASE_SEPOLIA_RPC="${BASE_SEPOLIA_RPC:-https://sepolia.base.org}"
export REACTIVE_LASNA_RPC="${REACTIVE_LASNA_RPC:-https://lasna-rpc.rnk.dev/}"
DEPLOYER_ACCOUNT=omnikey-testnet-deployer
BASE_CALLBACK_PROXY=0x476F44b11F5C942c58f4c8E3d0300E5710743585
LASNA_SYSTEM=0x8888888888888888888888888888888888888888
ZERO_ADDRESS=0x0000000000000000000000000000000000000000

npm ci --include=dev --prefix contracts
forge build --root contracts

test "$(cast chain-id --rpc-url "$BASE_SEPOLIA_RPC")" = 84532
test "$(cast chain-id --rpc-url "$REACTIVE_LASNA_RPC")" = 5318007
BASE_PROXY_CODE="$(cast code "$BASE_CALLBACK_PROXY" --rpc-url "$BASE_SEPOLIA_RPC")"
LASNA_SYSTEM_CODE="$(cast code "$LASNA_SYSTEM" --rpc-url "$REACTIVE_LASNA_RPC")"
[[ -n "$BASE_PROXY_CODE" && "$BASE_PROXY_CODE" != 0x ]]
[[ -n "$LASNA_SYSTEM_CODE" && "$LASNA_SYSTEM_CODE" != 0x ]]

LEGACY_VAULT="$(node -p 'const m = require("./deployments.json"); (m.legacy ?? m).baseSepolia.vaultAddress')"
cast call "$LEGACY_VAULT" '_SERVICE_PROVIDER()(address)' --rpc-url "$BASE_SEPOLIA_RPC"
cast call "$LEGACY_VAULT" '_CALLBACK_SENDER()(address)' --rpc-url "$BASE_SEPOLIA_RPC"
```

Import the funded key into a Foundry encrypted keystore **once** if not already imported; enter it only at the hidden prompt. Reuse the same account on both chains. Read the public address and balances before broadcasting:

```bash
cast wallet import "$DEPLOYER_ACCOUNT" --interactive
DEPLOYER_ADDRESS="$(cast wallet address --account "$DEPLOYER_ACCOUNT")"
cast balance "$DEPLOYER_ADDRESS" --ether --rpc-url "$BASE_SEPOLIA_RPC"
cast balance "$DEPLOYER_ADDRESS" --ether --rpc-url "$REACTIVE_LASNA_RPC"
```

Official references: [Base Sepolia RPC](https://docs.base.org/get-started/connect-to-base), [Reactive origin/destination chain IDs and callback proxies](https://dev.reactive.network/origins-and-destinations#testnet-chains), and [Lasna RPC, system contract, and testnet funding](https://dev.reactive.network/reactive-mainnet#lasna-testnet).

### 2. Deploy the new Vault, then its watcher

**These commands broadcast transactions.** Keep the printed addresses and hashes. If RPC times out after submission, check the sender’s transactions on the intended chain before retrying a deployment.

```bash
VAULT_CREATE="$(forge create --root contracts --rpc-url "$BASE_SEPOLIA_RPC" \
  --account "$DEPLOYER_ACCOUNT" --broadcast --json \
  src/OmniLegacyVault.sol:OmniLegacyVault \
  --constructor-args "$BASE_CALLBACK_PROXY" "$ZERO_ADDRESS")"
printf '%s\n' "$VAULT_CREATE"
NEW_VAULT="$(jq -er '.deployedTo' <<< "$VAULT_CREATE")"
VAULT_DEPLOY_TX="$(jq -er '.transactionHash' <<< "$VAULT_CREATE")"

WATCHER_CREATE="$(forge create --root contracts --rpc-url "$REACTIVE_LASNA_RPC" \
  --account "$DEPLOYER_ACCOUNT" --broadcast --json --value 0.05ether \
  src/OmniLegacyReactive.sol:OmniLegacyReactive \
  --constructor-args 84532 84532 "$NEW_VAULT" "$NEW_VAULT" 1000000)"
printf '%s\n' "$WATCHER_CREATE"
NEW_WATCHER="$(jq -er '.deployedTo' <<< "$WATCHER_CREATE")"
WATCHER_DEPLOY_TX="$(jq -er '.transactionHash' <<< "$WATCHER_CREATE")"
```

The Vault takes `(callbackProxy_, initialReactive_)`: use the official Base proxy and the zero address. Its immutable `reactiveAdmin` is the deploying wallet. The payable watcher constructor takes `(originChainId_, destinationChainId_, vaultContract_, callbackRecipient_, callbackGasLimit_)`. It watches and calls back to the **new** Vault on Base Sepolia; `1000000` is the release’s callback gas limit. The example sends 0.05 lREACT, the minimum initial funding required by this release workflow. Forge’s `ether` suffix scales the value by 10¹⁸ native units; on Lasna that means lREACT, not Base ETH.

### 3. Authorize the watcher and fund the Base callback reserve

The [modern callback contract protocol](https://dev.reactive.network/callback-contracts#authorizing-callbacks) delivers calls from the official proxy and injects the **Lasna reactive contract address** as the first callback argument. Authorize `NEW_WATCHER` from the deployer/admin; **do not** authorize an EOA, the deployer, or a legacy RVM ID.

```bash
AUTH_RECEIPT="$(cast send --rpc-url "$BASE_SEPOLIA_RPC" --account "$DEPLOYER_ACCOUNT" \
  --json "$NEW_VAULT" 'setAuthorizedReactive(address)' "$NEW_WATCHER")"
AUTH_TX="$(jq -er '.transactionHash' <<< "$AUTH_RECEIPT")"

BASE_RESERVE_RECEIPT="$(cast send --rpc-url "$BASE_SEPOLIA_RPC" --account "$DEPLOYER_ACCOUNT" \
  --json --value 0.01ether "$BASE_CALLBACK_PROXY" 'depositTo(address)' "$NEW_VAULT")"
BASE_RESERVE_TX="$(jq -er '.transactionHash' <<< "$BASE_RESERVE_RECEIPT")"
printf 'Authorization: %s\nBase callback reserve deposit: %s\n' "$AUTH_TX" "$BASE_RESERVE_TX"
```

`depositTo(address)` credits the Vault’s [reserve held by the callback proxy](https://dev.reactive.network/economy#funding-callback-contracts) using ETH from the signer. Do not send ETH directly to the proxy: that credits the sender, not the Vault. The reserve is separate from the Vault's `callbackFeeBalance`: ETH sent directly to the **Vault** via `receive()` goes to that separate fee balance, not to the proxy reserve or any user’s inheritance. The Base reserve and Lasna watcher funding are also separate; monitor and replenish both as needed.

### 4. Verify, then activate the manifest

Preserve the Forge artifacts from the build used for deployment. The script has no signer. It checks the chain IDs; both successful creation receipts, including their initcode and constructor arguments; the authorization and reserve deposit receipts; runtime code on both chains; live watcher routing, gas limit and service provider; the Vault’s proxy, admin and authorized watcher; and live funding and debt on both sides. This is a configuration check, not an end-to-end callback transaction. Test a disposable vault through Reactive before relying on inheritance delivery.

```bash
# Read-only preview: no manifest update and no on-chain writes.
node contracts/scripts/deploy.js verify \
  "$VAULT_DEPLOY_TX" "$WATCHER_DEPLOY_TX" "$AUTH_TX" "$BASE_RESERVE_TX"
```

After reviewing the verification result, run `activate` to recheck the same chain evidence and atomically update the local manifest. Until then the historical records remain unchanged. Review the diff and publish the updated manifest with the app release.

```bash
node contracts/scripts/deploy.js activate \
  "$VAULT_DEPLOY_TX" "$WATCHER_DEPLOY_TX" "$AUTH_TX" "$BASE_RESERVE_TX"
git diff -- deployments.json
```

## Run Dashboard

```bash
npm ci --prefix frontend
npm run dev --prefix frontend
```
