// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import "../lib/reactive-lib-omni/src/base/AbstractReactive.sol";
import "../lib/reactive-lib-omni/src/interfaces/ISystemContract.sol";
import {OmniLegacyVault} from "./OmniLegacyVault.sol";

contract OmniLegacyReactive is AbstractReactive {
    bytes32 public constant VAULT_TIMER_SYNCED_TOPIC0 = keccak256("VaultTimerSynced(uint256,uint64,uint64,uint64,uint64,bool)");
    bytes32 private constant OWNER_ACTIVITY_RECORDED_TOPIC0 = keccak256("OwnerActivityRecorded(uint256,uint64,uint64)");
    bytes32 public constant SETTLEMENT_REQUESTED_TOPIC0 = keccak256("SettlementRequested(uint256,address,uint64,uint64)");
    bytes32 public constant VAULT_DISTRIBUTED_TOPIC0 = keccak256("VaultDistributed(uint256,uint256)");
    bytes32 public constant VAULT_CLOSED_TOPIC0 = keccak256("VaultClosed(uint256,address,uint256)");

    // The legacy system contract emits Cron10 roughly every ten seconds on Lasna.
    address private constant CRON_CONTRACT = 0x0000000000000000000000000000000000fffFfF;
    bytes32 private constant CRON_TOPIC = keccak256("Cron10(uint256)");
    uint256 private constant CHECKS_PER_TICK = 16;
    uint256 private constant CALLBACKS_PER_TICK = 4;

    struct MonitoredVault {
        uint64 intervalSeconds;
        uint64 graceSeconds;
        uint64 lastActiveAt;
        uint64 timerVersion;
        bool warningDispatched;
        bool settled;
        bool active;
        bool closed;
        uint64 lastRequestAt;
        uint64 lastRequestVersion;
    }

    uint256 public immutable originChainId;
    uint256 public immutable destinationChainId;
    address public immutable vaultContract;
    address public immutable callbackRecipient;
    uint64 public immutable callbackGasLimit;

    mapping(uint256 => MonitoredVault) public monitoredVaults;
    mapping(uint256 => uint64) private _activityCallbackVersion;
    uint256[] private _pendingWarnings;
    mapping(uint256 => uint256) private _warningPositions; // index + 1
    uint256 private _cursor;
    bool private _cronSubscribed;

    event VaultTracked(uint256 indexed vaultId, uint64 intervalSeconds, uint64 graceSeconds, uint64 lastActiveAt, uint64 timerVersion);
    event CallbackDispatched(uint256 indexed vaultId, string action, bytes payload);
    error InvalidRoute();

    constructor(
        uint256 originChainId_,
        uint256 destinationChainId_,
        address vaultContract_,
        address callbackRecipient_,
        uint64 callbackGasLimit_
    ) payable {
        if (originChainId_ == 0 || destinationChainId_ == 0 || vaultContract_ == address(0) ||
            callbackRecipient_ == address(0) || callbackGasLimit_ < 100_000) revert InvalidRoute();
        originChainId = originChainId_;
        destinationChainId = destinationChainId_;
        vaultContract = vaultContract_;
        callbackRecipient = callbackRecipient_;
        callbackGasLimit = callbackGasLimit_;

        _subscribe(originChainId_, vaultContract_, VAULT_TIMER_SYNCED_TOPIC0);
        _subscribe(originChainId_, vaultContract_, OWNER_ACTIVITY_RECORDED_TOPIC0);
        _subscribe(originChainId_, vaultContract_, SETTLEMENT_REQUESTED_TOPIC0);
        _subscribe(originChainId_, vaultContract_, VAULT_DISTRIBUTED_TOPIC0);
        _subscribe(originChainId_, vaultContract_, VAULT_CLOSED_TOPIC0);
    }

    function react(LogRecord calldata log_) external override onlySystem {
        bytes32 topic = bytes32(log_.topic0);
        if (log_.chainId == block.chainid && log_.contractAddress == CRON_CONTRACT && topic == CRON_TOPIC) {
            if (log_.opCode == 1 && log_.data.length == 32) _checkWarnings();
            return;
        }
        if (log_.chainId != originChainId || log_.contractAddress != vaultContract) return;
        uint256 vaultId = log_.topic1;
        if (vaultId == 0) return;
        MonitoredVault storage mv = monitoredVaults[vaultId];
        if (mv.settled || mv.closed) return;

        if (topic == VAULT_TIMER_SYNCED_TOPIC0 && log_.opCode == 2 && log_.data.length == 160) {
            _track(vaultId, mv, log_.data);
        } else if (topic == OWNER_ACTIVITY_RECORDED_TOPIC0 && log_.opCode == 2 && log_.data.length == 64) {
            _syncOwnerActivity(vaultId, mv, log_.data);
        } else if (topic == SETTLEMENT_REQUESTED_TOPIC0 && log_.opCode == 3 && log_.data.length == 64) {
            _requestRelease(vaultId, mv, log_.data);
        } else if ((topic == VAULT_DISTRIBUTED_TOPIC0 && log_.opCode == 2 && log_.data.length == 32) ||
                   (topic == VAULT_CLOSED_TOPIC0 && log_.opCode == 3 && log_.data.length == 32)) {
            mv.settled = topic == VAULT_DISTRIBUTED_TOPIC0;
            mv.closed = !mv.settled;
            mv.active = false;
            _removeWarning(vaultId);
        }
        _syncCronSubscription();
    }

    function _track(uint256 vaultId, MonitoredVault storage mv, bytes calldata data) private {
        (uint64 interval, uint64 grace, uint64 lastActiveAt, uint64 version, bool warned) =
            abi.decode(data, (uint64, uint64, uint64, uint64, bool));
        if (version == 0 || version <= mv.timerVersion || interval == 0) return;
        mv.intervalSeconds = interval;
        mv.graceSeconds = grace;
        mv.lastActiveAt = lastActiveAt;
        mv.timerVersion = version;
        mv.warningDispatched = false;
        mv.active = true;
        if (warned || version <= mv.lastRequestVersion) {
            _removeWarning(vaultId);
        } else if (_warningPositions[vaultId] == 0) {
            _pendingWarnings.push(vaultId);
            _warningPositions[vaultId] = _pendingWarnings.length;
        }
        emit VaultTracked(vaultId, interval, grace, lastActiveAt, version);
    }

    function _syncOwnerActivity(uint256 vaultId, MonitoredVault storage mv, bytes calldata data) private {
        (uint64 activityAt, uint64 version) = abi.decode(data, (uint64, uint64));
        if (activityAt == 0 || version < mv.timerVersion || version <= _activityCallbackVersion[vaultId]) return;
        _activityCallbackVersion[vaultId] = version;
        _dispatch(vaultId, "onSyncOwnerActivity", abi.encodeCall(
            OmniLegacyVault.onSyncOwnerActivity, (address(0), vaultId, activityAt, version)
        ));
    }

    function _requestRelease(uint256 vaultId, MonitoredVault storage mv, bytes calldata data) private {
        (uint64 requestedAt, uint64 version) = abi.decode(data, (uint64, uint64));
        if (version == 0 || version < mv.timerVersion || requestedAt <= mv.lastRequestAt) return;
        // Base emits this only after its own deadline. No Lasna timestamp or
        // prior tracking record is required for a valid Base release request.
        if (version == mv.timerVersion && requestedAt < _releaseAt(mv)) return;
        mv.lastRequestAt = requestedAt;
        mv.lastRequestVersion = version;
        _removeWarning(vaultId);
        _dispatch(vaultId, "onExecuteDistribution", abi.encodeCall(
            OmniLegacyVault.onExecuteDistribution, (address(0), vaultId, version)
        ));
        // Only a VaultDistributed log marks this as settled; new requests can retry.
    }

    function _checkWarnings() private {
        uint256 cursor = _cursor;
        uint256 budget = _pendingWarnings.length;
        if (budget > CHECKS_PER_TICK) budget = CHECKS_PER_TICK;
        uint256 dispatched;
        for (uint256 i = 0; i < budget && _pendingWarnings.length != 0; ++i) {
            if (cursor >= _pendingWarnings.length) cursor = 0;
            uint256 vaultId = _pendingWarnings[cursor];
            MonitoredVault storage mv = monitoredVaults[vaultId];
            if (block.timestamp >= _releaseAt(mv)) {
                _removeWarning(vaultId);
            } else if (block.timestamp >= uint256(mv.lastActiveAt) + (uint256(mv.intervalSeconds) * 80 + 99) / 100) {
                mv.warningDispatched = true;
                _removeWarning(vaultId);
                _dispatch(vaultId, "onFlagWarning80", abi.encodeCall(
                    OmniLegacyVault.onFlagWarning80, (address(0), vaultId, mv.timerVersion)
                ));
                if (++dispatched == CALLBACKS_PER_TICK) break;
            } else {
                ++cursor;
            }
        }
        _cursor = cursor;
        _syncCronSubscription();
    }

    function _releaseAt(MonitoredVault storage mv) private view returns (uint256) {
        return uint256(mv.lastActiveAt) + mv.intervalSeconds + mv.graceSeconds;
    }

    function _removeWarning(uint256 vaultId) private {
        uint256 position = _warningPositions[vaultId];
        if (position == 0) return;
        uint256 last = _pendingWarnings.length;
        if (position != last) {
            uint256 moved = _pendingWarnings[last - 1];
            _pendingWarnings[position - 1] = moved;
            _warningPositions[moved] = position;
        }
        _pendingWarnings.pop();
        delete _warningPositions[vaultId];
    }

    function _subscribe(uint256 chainId, address emitter, bytes32 topic) private {
        SYSTEM.subscribe(chainId, emitter, uint256(topic), REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    function _syncCronSubscription() private {
        bool needed = _pendingWarnings.length != 0;
        if (needed == _cronSubscribed) return;
        _cronSubscribed = needed;
        if (needed) _subscribe(block.chainid, CRON_CONTRACT, CRON_TOPIC);
        else SYSTEM.unsubscribe(block.chainid, CRON_CONTRACT, uint256(CRON_TOPIC), REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    function _dispatch(uint256 vaultId, string memory action, bytes memory payload) private {
        // V1.0 inserts this Reactive contract's address into the first argument.
        SYSTEM.requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0({
            chainId: destinationChainId,
            recipient: callbackRecipient,
            gasLimit: callbackGasLimit,
            payload: payload
        }));
        emit CallbackDispatched(vaultId, action, payload);
    }
}
