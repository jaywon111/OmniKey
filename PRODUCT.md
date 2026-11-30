# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People setting up and checking in on a vault, and beneficiaries opening a shared link or checking a ticket. The primary interface is for people without crypto expertise, including people using an in-wallet browser on a phone.

## Product purpose

OmniKey lets someone set aside test funds, name beneficiaries and shares, and set a check-in schedule with extra time after a missed check-in. Beneficiaries can look up a plan, check their ticket, and use a privately shared phrase or recovery shares to open a note on their device.

## Operating context

- The three work areas are My Vault, Create Vault, and Claim.
- The Vault is on Base Sepolia. The Reactive watcher is on Reactive Lasna. `deployments.json` determines which release path is available; Base records confirmed changes and payouts.
- Signed actions require the wallet. Looking up a vault, previewing the timeline, checking a ticket, and opening a note do not. Connecting a wallet lets the app look for vaults it owns.
- A release request is not a payout. Neither a passphrase nor a claim ticket authorizes a withdrawal.
- A beneficiary card conveys public handoff details. Passphrases and recovery shares never belong in that card or its URL.

## Brand commitments

OmniKey. Use familiar words for the main tasks: check in, grace buffer, beneficiaries and shares, and “I’m still here.” Keep contract addresses, chain IDs, and watcher diagnostics in Technical details.
