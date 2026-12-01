# OmniKey frontend

From the repository root, use Node 22 LTS and npm:

```sh
npm --prefix frontend ci
npm --prefix frontend run typecheck
npm --prefix frontend run lint
npm --prefix frontend test
npm --prefix frontend run build
npm --prefix frontend run dev
```

`typecheck` runs TypeScript with `checkJs` and no emit across all of `src`, including JSX components and the JSDoc-typed clock and release-route models. It checks inferred and declared types; it does not require a full migration to strict TypeScript. Tests run separately with Node.

`lint` runs ESLint's recommended correctness rules across frontend JavaScript, JSX, tests, and configuration. The compiler, rules and globals are in the frontend lockfile. The ESLint CLI itself is requested at the exact version in `package.json` using `npm exec`; a cold npm cache requires registry access, and the CLI’s transitive dependency tree is not part of `npm ci`.

Open `http://localhost:5173`. A browser wallet on Base Sepolia is needed for transactions, not for vault lookup, the inline timeline previews, or note recovery on your device. Production output is `frontend/dist/`. Use HTTPS or localhost for note encryption and recovery.

## What the deployment does

- New plans use the v1 pair from `../deployments-v1.json`: `0x0F6776A36F7040c9ecc7C0A9602Bc4aE9F0D4977` on Base Sepolia and `0x11f862ad127ffa60e7eff367ad6b1e7a309e9178` on Reactive Lasna. Shared links include the vault contract so identical vault numbers from two deployments never get mixed up. Unqualified historical links still open the older contract.
- The live clock starts from a confirmed Base block, estimates seconds using monotonic elapsed time, and pauses on a failed read or after 45 seconds without a new block. It does not advance the confirmed phase or enable transactions. An older or stalled Base read keeps the last confirmed record visible and holds signed vault actions until a fresh read. Warning starts at `lastActiveAt + ceil(intervalSeconds × 80 / 100)`; grace starts at `lastActiveAt + intervalSeconds`; requests become eligible at the end of grace. The scrubber is a separate, local preview.
- Release route shows three independent observations: the request on Base, the watcher’s matching record on Lasna, and the outcome on Base. A matched request or warning flag is not evidence of payout delivery. A failed watcher read does not disable Base actions. My Vault, Claim and Technical details share the same watcher read for a selected vault.
- Quick Test writes `intervalSeconds = 60` and `graceSeconds = 30` when you submit the preset without changes. There is no separate contract or simulated transaction. Before creation the app checks the selected account and Base chain, then compares its balance with the deposit plus an estimated execution fee for the exact transaction. If the wallet cannot read the balance, the app checks it through a verified Base Sepolia RPC; only the wallet can sign. The wallet shows the final fee, including Base's L1 data component.
- The owner can check in until distribution or closure. On v1, a confirmed owner deposit or saved plan edit also restarts the clock. Saving the plan replaces its claim tickets. The ticket check uses `ticketToVault` and `ownerOf`; the contract does not expose an array of ticket IDs by beneficiary. The app picks up ticket numbers from confirmed creation/edit receipts in the current session, and it can verify a number supplied by a beneficiary link or entered manually. A ticket may still exist after release or closure and is not a withdrawal right.
- Setup can list token addresses but cannot approve or deposit them. Depositing tokens requires approval from the depositing wallet. The approved-wallet option affects only listed tokens with zero credited token deposits. It uses the owner’s allowance and balance *as each beneficiary is processed*. The simulator models deposited ETH only; it floors each share in wei and sends any rounding remainder back to the owner in the estimate, like the contract.
- The setup and claim passphrase fields show the words as they’re typed. The vault stores a hash, not the words. Claim compares the hash on the device without sending the words to a provider. A passphrase-protected note uses the same words to derive a separate AES-GCM key with PBKDF2-SHA256. The phrase does not authorize withdrawals.
- My Vault looks for recent creation events owned by the connected wallet and checks vault numbers saved on this device. Open older vaults by number. Wallet activity in the app keeps receipt links and can recover a vault number from a confirmed creation receipt.
- Private notes use a versioned AES-GCM envelope. The encrypted note is public, so use a strong, unique phrase and never include wallet recovery words. Threshold mode splits a random note key over GF(256). Export the recovery shares privately before submitting the plan and keep them separate. Share links contain public routing details only.

These are test networks. The app does not call the privileged callback functions or send any operations on the watcher chain.

## Browser acceptance check

After running the four verification commands above, open the app on desktop and at a 360px viewport, then repeat with reduced motion enabled. A Quick Test vault has an 80% warning at 48s, grace at 60s, and release eligibility at 90s, all measured from its last owner activity on Base. Check in once to verify the reset. In Claim, verify a ticket and open a note without connecting a wallet; preview the shared card and confirm it includes neither the phrase nor the note. Interrupt each read network separately: a Lasna failure must not become a Base error, and neither a countdown at zero nor a watcher flag is a payout receipt.
