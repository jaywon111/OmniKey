const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("OmniLegacyVault & OmniLegacyReactive", function () {
  async function deployFixture() {
    const [deployer, owner, heirA, heirB, stranger] = await ethers.getSigners();

    const Vault = await ethers.getContractFactory("OmniLegacyVault");
    const vault = await Vault.connect(deployer).deploy(
      deployer.address,
      ethers.ZeroAddress
    );
    await vault.waitForDeployment();

    const Reactive = await ethers.getContractFactory("OmniLegacyReactive");
    const reactive = await Reactive.connect(deployer).deploy(
      84532,
      84532,
      await vault.getAddress(),
      await vault.getAddress(),
      500000
    );
    await reactive.waitForDeployment();

    await vault.connect(deployer).setAuthorizedReactive(await reactive.getAddress());

    return { deployer, owner, heirA, heirB, stranger, vault, reactive };
  }

  it("creates a vault, mints soulbound tickets, blocks transfers, and distributes ETH by bps", async function () {
    const { owner, heirA, heirB, vault, reactive } = await deployFixture();

    const interval = 100;
    const grace = 20;
    const passHash = ethers.keccak256(ethers.toUtf8Bytes("secret-phrase"));
    const note = ethers.toUtf8Bytes("encrypted-note-blob");
    const shardA = ethers.toUtf8Bytes("shard-heir-a");
    const shardB = ethers.toUtf8Bytes("shard-heir-b");

    const tx = await vault.connect(owner).createVault(
      interval,
      grace,
      passHash,
      note,
      false,
      [heirA.address, heirB.address],
      [7000, 3000],
      [shardA, shardB],
      [],
      { value: ethers.parseEther("1.0") }
    );
    await tx.wait();

    // Soulbound tickets minted to heirs (ticket IDs 1 and 2)
    expect(await vault.ownerOf(1)).to.equal(heirA.address);
    expect(await vault.ownerOf(2)).to.equal(heirB.address);

    await expect(
      vault.connect(heirA).transferFrom(heirA.address, heirB.address, 1)
    ).to.be.revertedWithCustomError(vault, "SoulboundTransferBlocked");

    // Advance past interval + grace
    await time.increase(interval + grace + 1);

    const heirABefore = await ethers.provider.getBalance(heirA.address);
    const heirBBefore = await ethers.provider.getBalance(heirB.address);

    // Simulate callback proxy calling vault with reactive contract address as rnkSender
    const callbackExecData = vault.interface.encodeFunctionData(
      "onExecuteDistribution",
      [await reactive.getAddress(), 1]
    );

    const [proxySigner] = await ethers.getSigners();
    await proxySigner.sendTransaction({
      to: await vault.getAddress(),
      data: callbackExecData,
    });

    const heirAAfter = await ethers.provider.getBalance(heirA.address);
    const heirBAfter = await ethers.provider.getBalance(heirB.address);

    expect(heirAAfter - heirABefore).to.equal(ethers.parseEther("0.7"));
    expect(heirBAfter - heirBBefore).to.equal(ethers.parseEther("0.3"));

    const summary = await vault.getVaultSummary(1);
    expect(summary.status).to.equal(3); // VaultStatus.Distributed
  });
});
