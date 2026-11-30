const { expect } = require('chai');
const { ethers, artifacts, network } = require('hardhat');
const { loadFixture, time } = require('@nomicfoundation/hardhat-network-helpers');

const BASE = 84532n;
const SYSTEM = '0x8888888888888888888888888888888888888888';
const CRON = '0x0000000000000000000000000000000000fffFfF';
const CRON_TOPIC = ethers.id('Cron10(uint256)');
const DEPOSIT = ethers.parseEther('1');

function event(receipt, contract, name) {
  const topic = contract.interface.getEvent(name).topicHash;
  return receipt.logs.find(log => log.address === contract.target && log.topics[0] === topic);
}

function record(log, chainId = BASE) {
  const [topic0, topic1 = 0, topic2 = 0, topic3 = 0] = log.topics;
  return {
    chainId, contractAddress: log.address, topic0, topic1, topic2, topic3,
    data: log.data, blockNumber: log.blockNumber, opCode: log.topics.length,
    blockHash: log.blockHash, txHash: log.transactionHash, logIndex: log.index,
  };
}

async function fixture() {
  const [admin, owner, heirA, heirB, stranger] = await ethers.getSigners();
  const { deployedBytecode } = await artifacts.readArtifact('MockReactiveSystem');
  await network.provider.send('hardhat_setCode', [SYSTEM, deployedBytecode]);
  const system = await ethers.getContractAt('MockReactiveSystem', SYSTEM);
  const proxy = await ethers.deployContract('MockCallbackProxy');
  const vault = await ethers.deployContract('OmniLegacyVault', [proxy.target, ethers.ZeroAddress]);
  const watcher = await ethers.deployContract('OmniLegacyReactive', [BASE, BASE, vault.target, vault.target, 1_000_000]);
  await vault.setAuthorizedReactive(watcher.target);

  const people = [heirA.address, heirB.address];
  const shares = [7000, 3000];
  const create = async (interval = 60, grace = 30) => {
    const receipt = await (await vault.connect(owner).createVault(interval, grace, ethers.ZeroHash, '0x', false,
      people, shares, ['0x', '0x'], [], { value: DEPOSIT })).wait();
    const created = event(receipt, vault, 'VaultCreated');
    return { receipt, created, id: vault.interface.parseLog(created).args.vaultId,
      start: (await ethers.provider.getBlock(receipt.blockNumber)).timestamp };
  };
  const relay = async (log, change = {}) => (await system.relay(watcher.target, { ...record(log), ...change })).wait();
  const cron = async (timestamp) => {
    await time.setNextBlockTimestamp(timestamp);
    const { chainId } = await ethers.provider.getNetwork();
    return relay({ address: CRON, topics: [CRON_TOPIC], data: ethers.AbiCoder.defaultAbiCoder().encode(['uint256'], [10]),
      blockNumber: 10, blockHash: 0, transactionHash: 0, index: 0 }, { chainId });
  };
  const queued = receipt => {
    const log = event(receipt, system, 'CallbackQueued');
    if (!log) return null;
    const { sender, chainId, recipient, gasLimit, payload } = system.interface.parseLog(log).args;
    expect(sender).to.equal(watcher.target);
    expect(chainId).to.equal(BASE);
    expect(recipient).to.equal(vault.target);
    expect(gasLimit).to.equal(1_000_000n);
    return payload;
  };
  const deliver = payload => proxy.deliver(watcher.target, vault.target, payload);
  return { admin, owner, heirA, heirB, stranger, vault, watcher, proxy, system, people, shares, create, relay, cron, queued, deliver };
}

describe('OmniKey Base → Lasna → Base', function () {
  it('tracks a real 60s/30s creation, warns at 80%, and pays only after the release request', async function () {
    const { vault, watcher, system, heirA, heirB, stranger, create, relay, cron, queued, deliver } = await loadFixture(fixture);
    const { id, receipt, created, start } = await create();
    // Original VaultCreated still serves receipts: owner is a topic, not data.
    expect(created.topics).to.have.length(3);
    expect(ethers.dataLength(created.data)).to.equal(128);
    expect(await vault.ownerOf(1)).to.equal(heirA.address);
    await expect(vault.connect(heirA).transferFrom(heirA.address, heirB.address, 1))
      .to.be.revertedWithCustomError(vault, 'SoulboundTransferBlocked');
    await relay(created);
    expect((await watcher.monitoredVaults(id)).active).to.equal(false);
    const track = await relay(event(receipt, vault, 'VaultTimerSynced'));
    expect(event(track, system, 'FilterChanged')).to.exist;
    const tracked = await watcher.monitoredVaults(id);
    expect([tracked.intervalSeconds, tracked.graceSeconds, tracked.lastActiveAt, tracked.timerVersion, tracked.active])
      .to.deep.equal([60n, 30n, BigInt(start), 1n, true]);

    expect(queued(await cron(start + 47))).to.equal(null);
    const warning = queued(await cron(start + 48));
    expect(vault.interface.decodeFunctionData('onFlagWarning80', warning).toArray()).to.deep.equal([ethers.ZeroAddress, id, 1n]);
    expect((await vault.getVaultSummary(id)).status).to.equal(0n);
    await expect(deliver(warning)).to.emit(vault, 'TimerWarning80').withArgs(id, start, start + 49);
    expect((await vault.getVaultSummary(id)).status).to.equal(1n);
    expect(queued(await cron(start + 89))).to.equal(null);
    await expect(vault.connect(stranger).requestSettlement.staticCall(id)).to.be.revertedWithCustomError(vault, 'DeadlineNotReached');

    await time.setNextBlockTimestamp(start + 90);
    const requested = await (await vault.connect(stranger).requestSettlement(id)).wait();
    const reaction = await relay(event(requested, vault, 'SettlementRequested'));
    const payload = queued(reaction);
    expect(vault.interface.decodeFunctionData('onExecuteDistribution', payload).toArray()).to.deep.equal([ethers.ZeroAddress, id, 1n]);
    expect((await watcher.monitoredVaults(id)).settled).to.equal(false);
    expect((await vault.getVaultSummary(id)).ethEscrowed).to.equal(DEPOSIT);
    const before = await Promise.all([heirA, heirB].map(heir => ethers.provider.getBalance(heir.address)));
    const paid = await (await deliver(payload)).wait();
    expect((await ethers.provider.getBalance(heirA.address)) - before[0]).to.equal(ethers.parseEther('0.7'));
    expect((await ethers.provider.getBalance(heirB.address)) - before[1]).to.equal(ethers.parseEther('0.3'));
    expect((await vault.getVaultSummary(id)).status).to.equal(3n);
    expect(await vault.settlementRequested(id)).to.equal(false);
    await relay(event(paid, vault, 'VaultDistributed'));
    const final = await watcher.monitoredVaults(id);
    expect([final.active, final.settled]).to.deep.equal([false, true]);
    if (process.env.OMNI_TRACE === '1') {
      console.log(`Origin (release request): ${requested.hash}\nReactive (settlement relay): ${reaction.hash}\nCallback (Base payout): ${paid.hash}`);
    }
  });

  it('replaces timing on edit and heartbeat, ignores stale events, and stops for close', async function () {
    const { vault, watcher, owner, people, shares, create, relay, cron, queued, deliver } = await loadFixture(fixture);
    const { id, receipt, start } = await create();
    const original = event(receipt, vault, 'VaultTimerSynced');
    await relay(original);
    const oldWarning = queued(await cron(start + 48));
    const edited = await (await vault.connect(owner).updateVaultConfig(id, 125, 20, ethers.ZeroHash, '0x', false, people, shares, ['0x', '0x'])).wait();
    const updated = event(edited, vault, 'VaultTimerSynced');
    await relay(updated);
    await relay(original);
    const afterEdit = await watcher.monitoredVaults(id);
    const editedAt = (await ethers.provider.getBlock(edited.blockNumber)).timestamp;
    expect([afterEdit.lastActiveAt, afterEdit.timerVersion, afterEdit.intervalSeconds, afterEdit.graceSeconds]).to.deep.equal([BigInt(editedAt), 2n, 125n, 20n]);
    await expect(deliver(oldWarning)).not.to.emit(vault, 'TimerWarning80');
    await time.setNextBlockTimestamp(start + 55);
    const ping = await (await vault.connect(owner).ping(id)).wait();
    await relay(event(ping, vault, 'VaultTimerSynced'));
    await relay(updated);
    const afterPing = await watcher.monitoredVaults(id);
    expect([afterPing.lastActiveAt, afterPing.timerVersion]).to.deep.equal([BigInt(start + 55), 3n]);
    const closed = await (await vault.connect(owner).closeVault(id)).wait();
    await relay(event(closed, vault, 'VaultClosed'));
    await relay(updated);
    const final = await watcher.monitoredVaults(id);
    expect([final.active, final.closed, final.settled]).to.deep.equal([false, true, false]);
    expect(queued(await cron(start + 155))).to.equal(null);
  });

  it('resets on an owner deposit without a check-in, with Base protection before callback delivery', async function () {
    const { vault, watcher, proxy, owner, stranger, create, relay, cron, queued, deliver } = await loadFixture(fixture);
    const { id, receipt, start } = await create();
    await relay(event(receipt, vault, 'VaultTimerSynced'));
    const warning = queued(await cron(start + 48));
    await expect(deliver(warning)).to.emit(vault, 'TimerWarning80');

    const outsideDeposit = await (await vault.connect(stranger).depositAssets(id, [], [], { value: 1n })).wait();
    expect(event(outsideDeposit, vault, 'OwnerActivityRecorded')).to.be.undefined;
    const unchanged = await vault.getVaultSummary(id);
    expect([unchanged.lastActiveAt, unchanged.status]).to.deep.equal([BigInt(start), 1n]);

    await time.setNextBlockTimestamp(start + 90);
    const request = await (await vault.requestSettlement(id)).wait();
    const oldPayout = queued(await relay(event(request, vault, 'SettlementRequested')));
    const activityAt = start + 95;
    await time.setNextBlockTimestamp(activityAt);
    const deposit = await (await vault.connect(owner).depositAssets(id, [], [], { value: 1n })).wait();
    expect(event(deposit, vault, 'HeartbeatPinged')).to.be.undefined;
    const reset = await vault.getVaultSummary(id);
    expect([reset.lastActiveAt, reset.status]).to.deep.equal([BigInt(activityAt), 0n]);
    expect(await vault.settlementRequested(id)).to.equal(false);
    await expect(deliver(oldPayout)).to.be.revertedWithCustomError(vault, 'StaleTimerVersion');
    await expect(vault.requestSettlement.staticCall(id)).to.be.revertedWithCustomError(vault, 'DeadlineNotReached');

    await relay(event(deposit, vault, 'VaultTimerSynced'));
    const recorded = event(deposit, vault, 'OwnerActivityRecorded');
    const payload = queued(await relay(recorded));
    expect(vault.interface.decodeFunctionData('onSyncOwnerActivity', payload).toArray())
      .to.deep.equal([ethers.ZeroAddress, id, BigInt(activityAt), 2n]);
    expect(queued(await relay(recorded))).to.equal(null);
    await expect(proxy.deliver(stranger.address, vault.target, payload)).to.be.revertedWithCustomError(vault, 'CallbackNotAuthorized');
    await expect(deliver(payload)).to.emit(vault, 'VaultTimerSynced').withArgs(id, 60, 30, activityAt, 2, false);
    await expect(deliver(payload)).not.to.emit(vault, 'VaultTimerSynced');
    expect((await watcher.monitoredVaults(id)).lastActiveAt).to.equal(BigInt(activityAt));
    expect((await vault.getVaultSummary(id)).lastActiveAt).to.equal(BigInt(activityAt));
  });

  it('relays valid requests without prior monitoring, deduplicates logs, and allows retry', async function () {
    const { vault, watcher, owner, create, relay, queued, deliver } = await loadFixture(fixture);
    const { id, start } = await create();
    await time.setNextBlockTimestamp(start + 90);
    const requested = await (await vault.requestSettlement(id)).wait();
    const log = event(requested, vault, 'SettlementRequested');
    expect(queued(await relay(log, { chainId: 1n }))).to.equal(null);
    expect(queued(await relay(log, { contractAddress: owner.address }))).to.equal(null);
    const first = queued(await relay(log));
    expect(first).not.to.equal(null);
    expect(queued(await relay(log))).to.equal(null);
    expect((await watcher.monitoredVaults(id)).settled).to.equal(false);
    await expect(vault.requestSettlement.staticCall(id)).to.be.revertedWithCustomError(vault, 'SettlementRetryTooSoon').withArgs(start + 120);
    await time.setNextBlockTimestamp(start + 120);
    const retry = await (await vault.requestSettlement(id)).wait();
    const retryPayload = queued(await relay(event(retry, vault, 'SettlementRequested')));
    expect(retryPayload).to.equal(first);
    await expect(deliver(retryPayload)).to.emit(vault, 'VaultDistributed');
  });

  it('authenticates each hop and rejects an old payout after a cancelled request', async function () {
    const { vault, watcher, proxy, owner, stranger, create, relay, queued, deliver } = await loadFixture(fixture);
    const { id, start, receipt } = await create();
    await expect(watcher.react(record(event(receipt, vault, 'VaultTimerSynced')))).to.be.revertedWithCustomError(watcher, 'NotAuthorized');
    await expect(vault.connect(stranger).setAuthorizedReactive(stranger.address)).to.be.revertedWithCustomError(vault, 'NotReactiveAdmin');
    const payload = vault.interface.encodeFunctionData('onExecuteDistribution', [ethers.ZeroAddress, id, 1]);
    await expect(vault.onExecuteDistribution(watcher.target, id, 1)).to.be.revertedWithCustomError(vault, 'NotAuthorized');
    await expect(proxy.deliver(stranger.address, vault.target, payload)).to.be.revertedWithCustomError(vault, 'CallbackNotAuthorized');
    await expect(deliver(payload)).to.be.revertedWithCustomError(vault, 'SettlementNotRequested');
    await time.setNextBlockTimestamp(start + 90);
    const requested = await (await vault.requestSettlement(id)).wait();
    const old = queued(await relay(event(requested, vault, 'SettlementRequested')));
    await vault.connect(owner).ping(id);
    expect(await vault.settlementRequested(id)).to.equal(false);
    await time.increase(90);
    await vault.requestSettlement(id);
    await expect(deliver(old)).to.be.revertedWithCustomError(vault, 'StaleTimerVersion');
    expect((await vault.getVaultSummary(id)).ethEscrowed).to.equal(DEPOSIT);
  });

  it('pays callback charges from fee funds, not deposits', async function () {
    const { admin, vault, proxy, create } = await loadFixture(fixture);
    const { id } = await create();
    await expect(proxy.charge(vault.target, 1)).to.be.revertedWithCustomError(vault, 'InsufficientFunds').withArgs(1, 0);
    await admin.sendTransaction({ to: vault.target, value: 2n });
    await proxy.charge(vault.target, 1);
    expect(await vault.callbackFeeBalance()).to.equal(1n);
    expect(await ethers.provider.getBalance(vault.target)).to.equal(DEPOSIT + 1n);
    expect((await vault.getVaultSummary(id)).ethEscrowed).to.equal(DEPOSIT);
  });
});
