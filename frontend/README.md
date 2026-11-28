# OmniKey frontend

From the repository root:

```sh
npm --prefix frontend install
npm --prefix frontend run dev
npm --prefix frontend test
npm --prefix frontend run build
```

Open `http://localhost:5173`. A browser wallet on Base Sepolia is needed for transactions, not for vault lookup, the inline timeline previews, or note recovery on your device. Production output is `frontend/dist/`. Use HTTPS or localhost for note encryption and recovery.

## What the deployment does

- Base Sepolia vault reads are authoritative. A vault ID is not an ERC-721 ticket ID. The Lasna read is optional diagnostics and never determines whether the UI considers Base funds distributed.
- The earliest 80% warning time is rounded up to the next whole second. The grace buffer starts at `lastActiveAt + intervalSeconds`, and Base Sepolia accepts a settlement request from `lastActiveAt + intervalSeconds + graceSeconds`. The Reactive Lasna watcher evaluates warning and release when it sees `SettlementRequested` for a tracked vault; it does not run a reminder schedule. Only a completed, authorized callback releases funds. The watcher does not subscribe to `VaultUpdated`, and its creation decoder expects the owner in the event data even though the Vault puts it in an indexed topic. This mismatch prevents it from tracking new vaults from those logs. The inline timelines preview the Base timing rules independently of the callback path.
- Quick Test writes `intervalSeconds = 60` and `graceSeconds = 30` when you submit the preset without changes. There is no separate contract or simulated transaction. Before creation the app checks the selected account and Base chain, simulates the exact transaction, and compares the balance with the deposit plus an estimated execution fee. The wallet shows the final fee, including Base's L1 data component.
- The owner can check in until distribution or closure. Updating the config leaves the last check-in unchanged and burns/reissues all tickets. The ticket check uses `ticketToVault` and `ownerOf`; the contract does not expose an array of ticket IDs by beneficiary. The app picks up ticket numbers from confirmed creation/edit receipts in the current session, and it can verify a number supplied by a beneficiary link or entered manually. A ticket may still exist after release or closure and is not a withdrawal right.
- Setup can list token addresses but cannot approve or deposit them. Depositing tokens requires approval from the depositing wallet. The approved-wallet option affects only listed tokens with zero credited token deposits. It uses the owner’s allowance and balance *as each beneficiary is processed*. The simulator models deposited ETH only; it floors each share in wei and sends any rounding remainder back to the owner in the estimate, like the contract.
- The app submits a `keccak256` fingerprint of a passphrase, never the phrase as a transaction. The optional `verifyPassphrase` read sends the phrase to one public RPC only after an explicit user action. Browser-only note opening does not send it. Anyone can read the stored hash or note ciphertext, so use a strong, unique phrase and never store a wallet recovery phrase here.
- Private notes use a versioned AES-GCM envelope. The passphrase mode derives a key with PBKDF2-SHA256. Threshold mode splits a random note key over GF(256), and only the ciphertext goes on chain. Export the recovery shares privately before submitting the plan and keep them separate. Share links contain public routing details only.

These are test networks. The app does not call the privileged callback functions or send any operations on the watcher chain.
