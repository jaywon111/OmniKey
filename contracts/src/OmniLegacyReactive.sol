// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import "../lib/reactive-lib-omni/src/base/AbstractReactive.sol";
import "../lib/reactive-lib-omni/src/interfaces/ISystemContract.sol";

contract OmniLegacyReactive is AbstractReactive {

    bytes32 public constant VAULT_CREATED_TOPIC0 =
        keccak256("VaultCreated(uint256,address,uint64,uint64,uint256,bytes32)");
    bytes32 public constant HEARTBEAT_PINGED_TOPIC0 =
        keccak256("HeartbeatPinged(uint256,address,uint64)");
    bytes32 public constant SETTLEMENT_REQUESTED_TOPIC0 =
        keccak256("SettlementRequested(uint256,address,uint64)");

    struct MonitoredVault {
        uint64 intervalSeconds;
        uint64 graceSeconds;
        uint64 lastActiveAt;
        bool warning80Emitted;
        bool settled;
        bool active;
    }

    uint256 public immutable originChainId;
    uint256 public immutable destinationChainId;
    address public immutable vaultContract;
    address public immutable callbackRecipient;
    uint64 public immutable callbackGasLimit;

    mapping(uint256 => MonitoredVault) public monitoredVaults;
    uint256[] public trackedVaultIds;

    event VaultTracked(uint256 indexed vaultId, uint64 intervalSeconds, uint64 graceSeconds);
    event HeartbeatObserved(uint256 indexed vaultId, uint64 newLastActiveAt);
    event CallbackDispatched(uint256 indexed vaultId, string action, bytes payload);

    constructor(
        uint256 originChainId_,
        uint256 destinationChainId_,
        address vaultContract_,
        address callbackRecipient_,
        uint64 callbackGasLimit_
    ) payable {
        originChainId = originChainId_;
        destinationChainId = destinationChainId_;
        vaultContract = vaultContract_;
        callbackRecipient = callbackRecipient_;
        callbackGasLimit = callbackGasLimit_;

        SYSTEM.subscribe(
            originChainId_,
            vaultContract_,
            uint256(VAULT_CREATED_TOPIC0),
            REACTIVE_IGNORE,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE
        );
        SYSTEM.subscribe(
            originChainId_,
            vaultContract_,
            uint256(HEARTBEAT_PINGED_TOPIC0),
            REACTIVE_IGNORE,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE
        );
        SYSTEM.subscribe(
            originChainId_,
            vaultContract_,
            uint256(SETTLEMENT_REQUESTED_TOPIC0),
            REACTIVE_IGNORE,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE
        );
    }

    function react(LogRecord calldata log_) external override onlySystem {
        if (log_.chainId != originChainId || log_.contractAddress != vaultContract) {
            return;
        }

        if (log_.topic0 == uint256(VAULT_CREATED_TOPIC0)) {
            uint256 vaultId = uint256(log_.topic1);
            (, uint64 intervalSeconds, uint64 graceSeconds,,) =
                abi.decode(log_.data, (address, uint64, uint64, uint256, bytes32));

            if (!monitoredVaults[vaultId].active) {
                trackedVaultIds.push(vaultId);
            }
            monitoredVaults[vaultId] = MonitoredVault({
                intervalSeconds: intervalSeconds,
                graceSeconds: graceSeconds,
                lastActiveAt: uint64(block.timestamp),
                warning80Emitted: false,
                settled: false,
                active: true
            });
            emit VaultTracked(vaultId, intervalSeconds, graceSeconds);
            return;
        }

        if (log_.topic0 == uint256(HEARTBEAT_PINGED_TOPIC0)) {
            uint256 vaultId = uint256(log_.topic1);
            uint64 newLastActiveAt = abi.decode(log_.data, (uint64));

            MonitoredVault storage mv = monitoredVaults[vaultId];
            if (mv.active && !mv.settled) {
                mv.lastActiveAt = newLastActiveAt;
                mv.warning80Emitted = false;
                emit HeartbeatObserved(vaultId, newLastActiveAt);
            }
            return;
        }

        if (log_.topic0 == uint256(SETTLEMENT_REQUESTED_TOPIC0)) {
            uint256 vaultId = uint256(log_.topic1);
            MonitoredVault storage mv = monitoredVaults[vaultId];
            if (!mv.active || mv.settled) return;

            uint256 elapsed = block.timestamp > mv.lastActiveAt ? block.timestamp - mv.lastActiveAt : 0;
            if (!mv.warning80Emitted && elapsed * 100 >= uint256(mv.intervalSeconds) * 80) {
                mv.warning80Emitted = true;
                bytes memory warnPayload = abi.encodeWithSignature(
                    "onFlagWarning80(address,uint256)",
                    address(0),
                    vaultId
                );
                SYSTEM.requestCallbackV_1_0(
                    ISystemContract.CallbackConfiguration_V_1_0({
                        chainId: destinationChainId,
                        recipient: callbackRecipient,
                        gasLimit: callbackGasLimit,
                        payload: warnPayload
                    })
                );
                emit CallbackDispatched(vaultId, "onFlagWarning80", warnPayload);
            }

            uint256 unlockTime = uint256(mv.lastActiveAt) + uint256(mv.intervalSeconds) + uint256(mv.graceSeconds);
            if (block.timestamp >= unlockTime) {
                mv.settled = true;
                bytes memory execPayload = abi.encodeWithSignature(
                    "onExecuteDistribution(address,uint256)",
                    address(0),
                    vaultId
                );
                SYSTEM.requestCallbackV_1_0(
                    ISystemContract.CallbackConfiguration_V_1_0({
                        chainId: destinationChainId,
                        recipient: callbackRecipient,
                        gasLimit: callbackGasLimit,
                        payload: execPayload
                    })
                );
                emit CallbackDispatched(vaultId, "onExecuteDistribution", execPayload);
            }
        }
    }
}
