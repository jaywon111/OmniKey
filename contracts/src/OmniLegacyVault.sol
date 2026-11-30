// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "../lib/reactive-lib-omni/src/interfaces/IPayer.sol";

contract OmniLegacyVault is ERC721, IPayer, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant MAX_BENEFICIARIES = 20;
    uint256 public constant MAX_NOTE_BYTES = 8192;
    uint256 public constant MIN_INTERVAL_SECONDS = 60;
    uint256 public constant MAX_INTERVAL_SECONDS = 3650 days;
    uint256 public constant MAX_GRACE_SECONDS = 365 days;
    uint64 public constant SETTLEMENT_RETRY_SECONDS = 30;

    enum VaultStatus {
        Active,
        Warning80,
        Unlockable,
        Distributed,
        Closed
    }

    struct Beneficiary {
        address account;
        uint16 shareBps;
        bytes encryptedShard;
        uint256 claimTicketId;
        bool claimed;
    }

    struct VaultConfig {
        address owner;
        uint64 intervalSeconds;
        uint64 graceSeconds;
        uint64 lastActiveAt;
        bytes32 passphraseHash;
        bytes encryptedNote;
        bool sweepAllApproved;
        VaultStatus status;
        bool exists;
    }

    address public immutable _SERVICE_PROVIDER;
    address public immutable reactiveAdmin;
    address public authorizedReactive;
    uint256 public callbackFeeBalance;
    uint256 public nextVaultId = 1;
    uint256 public nextTicketId = 1;

    mapping(uint256 => VaultConfig) private _vaults;
    mapping(uint256 => Beneficiary[]) private _beneficiaries;
    mapping(uint256 => address[]) private _listedTokens;
    mapping(uint256 => mapping(address => bool)) private _isListedToken;
    mapping(uint256 => mapping(address => uint256)) public vaultEthBalance;
    mapping(uint256 => mapping(address => uint256)) public vaultTokenBalance;
    mapping(uint256 => bool) public settlementRequested;
    mapping(uint256 => uint64) public settlementRequestedAt;
    mapping(uint256 => uint64) public timerVersion;
    mapping(uint256 => uint256) public ticketToVault;
    mapping(uint256 => uint64) private _pendingOwnerActivityAt;

    event OwnerActivityRecorded(uint256 indexed vaultId, uint64 activityAt, uint64 timerVersion);
    // Complete Base-side clock; Reactive logs do not include the origin timestamp.
    event VaultTimerSynced(
        uint256 indexed vaultId,
        uint64 intervalSeconds,
        uint64 graceSeconds,
        uint64 lastActiveAt,
        uint64 timerVersion,
        bool warningRecorded
    );
    event AuthorizedReactiveUpdated(address indexed previousReactive, address indexed newReactive);
    event VaultCreated(
        uint256 indexed vaultId,
        address indexed owner,
        uint64 intervalSeconds,
        uint64 graceSeconds,
        uint256 beneficiaryCount,
        bytes32 passphraseHash
    );
    event VaultUpdated(
        uint256 indexed vaultId,
        uint64 intervalSeconds,
        uint64 graceSeconds,
        bytes32 passphraseHash,
        bool sweepAllApproved
    );
    event HeartbeatPinged(uint256 indexed vaultId, address indexed actor, uint64 newLastActiveAt);
    event TimerWarning80(uint256 indexed vaultId, uint64 lastActiveAt, uint64 warningTimestamp);
    event SettlementRequested(uint256 indexed vaultId, address indexed requestedBy, uint64 requestedAt, uint64 timerVersion);
    event VaultUnlocked(uint256 indexed vaultId, address indexed reactiveCaller, uint64 unlockedAt);
    event VaultDistributed(uint256 indexed vaultId, uint256 totalEthDistributed);
    event VaultClosed(uint256 indexed vaultId, address indexed owner, uint256 refundedEth);
    event AssetsDeposited(uint256 indexed vaultId, address indexed depositor, uint256 ethAmount, uint256 tokenCount);

    error NotVaultOwner();
    error NotAuthorizedReactive();
    error InvalidBeneficiaries();
    error InvalidTiming();
    error NoteTooLarge();
    error VaultNotFound();
    error VaultInactive();
    error DeadlineNotReached();
    error SoulboundTransferBlocked();
    error ZeroAddress();
    error InvalidCallbackProxy();
    error NotReactiveAdmin();
    error CallbackNotAuthorized(address sender, address expectedSender);
    error NotAuthorized(address sender, address provider);
    error InsufficientFunds(uint256 required, uint256 available);
    error TransferFailed();
    error StaleTimerVersion();
    error SettlementNotRequested();
    error SettlementRetryTooSoon(uint256 availableAt);

    modifier onlyVaultOwner(uint256 vaultId) {
        VaultConfig storage v = _vaults[vaultId];
        if (!v.exists) revert VaultNotFound();
        if (msg.sender != v.owner) revert NotVaultOwner();
        _;
    }

    modifier onlyServiceProvider() {
        if (msg.sender != _SERVICE_PROVIDER) revert NotAuthorized(msg.sender, _SERVICE_PROVIDER);
        _;
    }

    modifier onlyAuthenticatedReactiveCallback(address rnkSender) {
        if (authorizedReactive == address(0) || rnkSender != authorizedReactive) {
            revert CallbackNotAuthorized(rnkSender, authorizedReactive);
        }
        _;
    }

    constructor(address callbackProxy_, address initialReactive_)
        ERC721("OmniKey Soulbound Claim Pass", "OMNISBT")
    {
        if (callbackProxy_.code.length == 0) revert InvalidCallbackProxy();
        _SERVICE_PROVIDER = callbackProxy_;
        reactiveAdmin = msg.sender;
        authorizedReactive = initialReactive_;
    }

    function setAuthorizedReactive(address newReactive_) external {
        if (msg.sender != reactiveAdmin) revert NotReactiveAdmin();
        if (newReactive_ == address(0)) revert ZeroAddress();
        address prev = authorizedReactive;
        authorizedReactive = newReactive_;
        emit AuthorizedReactiveUpdated(prev, newReactive_);
    }

    // Direct funding and proxy reserves pay for callbacks, never user escrow.
    receive() external payable override {
        callbackFeeBalance += msg.value;
    }

    function pay(uint256 amount_) external override onlyServiceProvider {
        uint256 available = callbackFeeBalance;
        if (amount_ > available) revert InsufficientFunds(amount_, available);
        if (amount_ == 0) return;
        callbackFeeBalance = available - amount_;
        (bool success,) = payable(msg.sender).call{value: amount_}("");
        if (!success) revert TransferFailed();
    }

    function createVault(
        uint64 intervalSeconds_,
        uint64 graceSeconds_,
        bytes32 passphraseHash_,
        bytes calldata encryptedNote_,
        bool sweepAllApproved_,
        address[] calldata accounts_,
        uint16[] calldata shareBps_,
        bytes[] calldata encryptedShards_,
        address[] calldata tokensToList_
    ) external payable nonReentrant returns (uint256 vaultId) {
        if (
            intervalSeconds_ < MIN_INTERVAL_SECONDS ||
            intervalSeconds_ > MAX_INTERVAL_SECONDS ||
            graceSeconds_ > MAX_GRACE_SECONDS
        ) {
            revert InvalidTiming();
        }
        if (encryptedNote_.length > MAX_NOTE_BYTES) revert NoteTooLarge();
        _validateBeneficiaries(accounts_, shareBps_, encryptedShards_);

        vaultId = nextVaultId++;
        uint64 nowTs = uint64(block.timestamp);

        _vaults[vaultId] = VaultConfig({
            owner: msg.sender,
            intervalSeconds: intervalSeconds_,
            graceSeconds: graceSeconds_,
            lastActiveAt: nowTs,
            passphraseHash: passphraseHash_,
            encryptedNote: encryptedNote_,
            sweepAllApproved: sweepAllApproved_,
            status: VaultStatus.Active,
            exists: true
        });

        _storeBeneficiaries(vaultId, accounts_, shareBps_, encryptedShards_);
        _addListedTokens(vaultId, tokensToList_);

        if (msg.value > 0) {
            vaultEthBalance[vaultId][msg.sender] += msg.value;
            emit AssetsDeposited(vaultId, msg.sender, msg.value, tokensToList_.length);
        }

        emit VaultCreated(vaultId, msg.sender, intervalSeconds_, graceSeconds_, accounts_.length, passphraseHash_);
        _restartTimer(vaultId, _vaults[vaultId]);
    }

    function updateVaultConfig(
        uint256 vaultId,
        uint64 intervalSeconds_,
        uint64 graceSeconds_,
        bytes32 passphraseHash_,
        bytes calldata encryptedNote_,
        bool sweepAllApproved_,
        address[] calldata accounts_,
        uint16[] calldata shareBps_,
        bytes[] calldata encryptedShards_
    ) external nonReentrant onlyVaultOwner(vaultId) {
        VaultConfig storage v = _vaults[vaultId];
        if (v.status == VaultStatus.Distributed || v.status == VaultStatus.Closed) {
            revert VaultInactive();
        }
        if (
            intervalSeconds_ < MIN_INTERVAL_SECONDS ||
            intervalSeconds_ > MAX_INTERVAL_SECONDS ||
            graceSeconds_ > MAX_GRACE_SECONDS
        ) {
            revert InvalidTiming();
        }
        if (encryptedNote_.length > MAX_NOTE_BYTES) revert NoteTooLarge();

        uint256 newDeadline = uint256(_lastActivityAt(vaultId, v)) + uint256(intervalSeconds_) + uint256(graceSeconds_);
        if (block.timestamp >= newDeadline) {
            revert DeadlineNotReached();
        }

        _validateBeneficiaries(accounts_, shareBps_, encryptedShards_);
        _replaceBeneficiaries(vaultId, accounts_, shareBps_, encryptedShards_);

        v.intervalSeconds = intervalSeconds_;
        v.graceSeconds = graceSeconds_;
        if (passphraseHash_ != bytes32(0)) {
            v.passphraseHash = passphraseHash_;
        }
        v.encryptedNote = encryptedNote_;
        v.sweepAllApproved = sweepAllApproved_;
        emit VaultUpdated(vaultId, intervalSeconds_, graceSeconds_, v.passphraseHash, sweepAllApproved_);
        _recordOwnerActivity(vaultId, v);
    }

    function depositAssets(uint256 vaultId, address[] calldata tokens_, uint256[] calldata amounts_)
        external
        payable
        nonReentrant
    {
        VaultConfig storage v = _vaults[vaultId];
        if (!v.exists) revert VaultNotFound();
        if (v.status == VaultStatus.Distributed || v.status == VaultStatus.Closed) {
            revert VaultInactive();
        }
        if (tokens_.length != amounts_.length) revert InvalidBeneficiaries();

        if (msg.value > 0) {
            vaultEthBalance[vaultId][v.owner] += msg.value;
        }

        for (uint256 i = 0; i < tokens_.length; i++) {
            if (tokens_[i] == address(0)) revert ZeroAddress();
            if (!_isListedToken[vaultId][tokens_[i]]) {
                _listedTokens[vaultId].push(tokens_[i]);
                _isListedToken[vaultId][tokens_[i]] = true;
            }
            if (amounts_[i] > 0) {
                IERC20(tokens_[i]).safeTransferFrom(msg.sender, address(this), amounts_[i]);
                vaultTokenBalance[vaultId][tokens_[i]] += amounts_[i];
            }
        }

        emit AssetsDeposited(vaultId, msg.sender, msg.value, tokens_.length);
        if (msg.sender == v.owner) _recordOwnerActivity(vaultId, v);
    }

    function ping(uint256 vaultId) external nonReentrant onlyVaultOwner(vaultId) {
        VaultConfig storage v = _vaults[vaultId];
        if (v.status == VaultStatus.Distributed || v.status == VaultStatus.Closed) revert VaultInactive();
        uint64 nowTs = uint64(block.timestamp);
        delete _pendingOwnerActivityAt[vaultId];
        v.lastActiveAt = nowTs;
        emit HeartbeatPinged(vaultId, msg.sender, nowTs);
        _restartTimer(vaultId, v);
    }

    /// @notice Republish the current clock after a watcher replacement. Does not check in or change the plan.
    function syncVaultTimer(uint256 vaultId) external nonReentrant onlyVaultOwner(vaultId) {
        VaultConfig storage v = _vaults[vaultId];
        if (v.status == VaultStatus.Distributed || v.status == VaultStatus.Closed) revert VaultInactive();
        _emitTimer(vaultId, v);
    }

    function requestSettlement(uint256 vaultId) external nonReentrant {
        VaultConfig storage v = _vaults[vaultId];
        if (!v.exists) revert VaultNotFound();
        if (v.status == VaultStatus.Distributed || v.status == VaultStatus.Closed) revert VaultInactive();
        if (block.timestamp < _releaseAt(vaultId, v)) revert DeadlineNotReached();

        if (settlementRequested[vaultId]) {
            uint256 nextRetry = uint256(settlementRequestedAt[vaultId]) + SETTLEMENT_RETRY_SECONDS;
            if (block.timestamp < nextRetry) revert SettlementRetryTooSoon(nextRetry);
        }
        uint64 requestedAt = uint64(block.timestamp);
        settlementRequested[vaultId] = true;
        settlementRequestedAt[vaultId] = requestedAt;
        emit SettlementRequested(vaultId, msg.sender, requestedAt, timerVersion[vaultId]);
    }

    /// @notice Finalize the owner activity previously recorded on Base, using the origin time, not delivery time.
    function onSyncOwnerActivity(address rnkSender, uint256 vaultId, uint64 activityAt, uint64 expectedTimerVersion)
        external
        onlyServiceProvider
        onlyAuthenticatedReactiveCallback(rnkSender)
    {
        VaultConfig storage v = _vaults[vaultId];
        if (!v.exists || v.status == VaultStatus.Distributed || v.status == VaultStatus.Closed ||
            timerVersion[vaultId] != expectedTimerVersion || activityAt == 0 ||
            _pendingOwnerActivityAt[vaultId] != activityAt) return;

        v.lastActiveAt = activityAt;
        delete _pendingOwnerActivityAt[vaultId];
        _emitTimer(vaultId, v);
    }

    function onFlagWarning80(address rnkSender, uint256 vaultId, uint64 expectedTimerVersion)
        external
        onlyServiceProvider
        onlyAuthenticatedReactiveCallback(rnkSender)
    {
        VaultConfig storage v = _vaults[vaultId];
        if (!v.exists || v.status != VaultStatus.Active || timerVersion[vaultId] != expectedTimerVersion) return;
        uint64 lastActivityAt = _lastActivityAt(vaultId, v);
        uint256 elapsed = block.timestamp - lastActivityAt;
        if (elapsed * 100 >= uint256(v.intervalSeconds) * 80 && block.timestamp < _releaseAt(vaultId, v)) {
            v.status = VaultStatus.Warning80;
            emit TimerWarning80(vaultId, lastActivityAt, uint64(block.timestamp));
        }
    }

    function onExecuteDistribution(address rnkSender, uint256 vaultId, uint64 expectedTimerVersion)
        external
        nonReentrant
        onlyServiceProvider
        onlyAuthenticatedReactiveCallback(rnkSender)
    {
        VaultConfig storage v = _vaults[vaultId];
        if (!v.exists) revert VaultNotFound();
        if (v.status == VaultStatus.Distributed || v.status == VaultStatus.Closed) revert VaultInactive();
        if (timerVersion[vaultId] != expectedTimerVersion) revert StaleTimerVersion();
        if (!settlementRequested[vaultId]) revert SettlementNotRequested();
        if (block.timestamp < _releaseAt(vaultId, v)) revert DeadlineNotReached();

        v.status = VaultStatus.Unlockable;
        emit VaultUnlocked(vaultId, rnkSender, uint64(block.timestamp));

        uint256 totalEth = vaultEthBalance[vaultId][v.owner];
        vaultEthBalance[vaultId][v.owner] = 0;

        Beneficiary[] storage heirs = _beneficiaries[vaultId];
        uint256 distributedEth = 0;

        for (uint256 i = 0; i < heirs.length; i++) {
            uint256 shareEth = (totalEth * heirs[i].shareBps) / BPS_DENOMINATOR;
            if (shareEth > 0) {
                distributedEth += shareEth;
                (bool ok,) = payable(heirs[i].account).call{value: shareEth}("");
                require(ok, "ETH transfer failed");
            }

            address[] storage tokens = _listedTokens[vaultId];
            for (uint256 t = 0; t < tokens.length; t++) {
                address tokenAddr = tokens[t];
                uint256 bal = vaultTokenBalance[vaultId][tokenAddr];
                if (bal > 0) {
                    uint256 tokenShare = (bal * heirs[i].shareBps) / BPS_DENOMINATOR;
                    if (tokenShare > 0) {
                        IERC20(tokenAddr).safeTransfer(heirs[i].account, tokenShare);
                    }
                } else if (v.sweepAllApproved) {
                    uint256 allowed = IERC20(tokenAddr).allowance(v.owner, address(this));
                    uint256 ownerBal = IERC20(tokenAddr).balanceOf(v.owner);
                    uint256 sweepable = allowed < ownerBal ? allowed : ownerBal;
                    uint256 sweepShare = (sweepable * heirs[i].shareBps) / BPS_DENOMINATOR;
                    if (sweepShare > 0) {
                        IERC20(tokenAddr).safeTransferFrom(v.owner, heirs[i].account, sweepShare);
                    }
                }
            }
        }

        address[] storage allTokens = _listedTokens[vaultId];
        for (uint256 t = 0; t < allTokens.length; t++) {
            vaultTokenBalance[vaultId][allTokens[t]] = 0;
        }

        if (totalEth > distributedEth) {
            uint256 remainder = totalEth - distributedEth;
            (bool remOk,) = payable(v.owner).call{value: remainder}("");
            require(remOk, "Remainder refund failed");
        }

        v.status = VaultStatus.Distributed;
        _clearSettlement(vaultId);
        emit VaultDistributed(vaultId, distributedEth);
    }

    function closeVault(uint256 vaultId) external nonReentrant onlyVaultOwner(vaultId) {
        VaultConfig storage v = _vaults[vaultId];
        if (v.status == VaultStatus.Distributed || v.status == VaultStatus.Closed) {
            revert VaultInactive();
        }
        v.status = VaultStatus.Closed;
        _clearSettlement(vaultId);

        uint256 refundEth = vaultEthBalance[vaultId][msg.sender];
        vaultEthBalance[vaultId][msg.sender] = 0;

        address[] storage tokens = _listedTokens[vaultId];
        for (uint256 t = 0; t < tokens.length; t++) {
            uint256 tBal = vaultTokenBalance[vaultId][tokens[t]];
            if (tBal > 0) {
                vaultTokenBalance[vaultId][tokens[t]] = 0;
                IERC20(tokens[t]).safeTransfer(msg.sender, tBal);
            }
        }

        if (refundEth > 0) {
            (bool ok,) = payable(msg.sender).call{value: refundEth}("");
            require(ok, "Refund failed");
        }

        emit VaultClosed(vaultId, msg.sender, refundEth);
    }

    function _lastActivityAt(uint256 vaultId, VaultConfig storage v) private view returns (uint64) {
        uint64 pending = _pendingOwnerActivityAt[vaultId];
        return pending != 0 ? pending : v.lastActiveAt;
    }

    function _releaseAt(uint256 vaultId, VaultConfig storage v) private view returns (uint256) {
        return uint256(_lastActivityAt(vaultId, v)) + v.intervalSeconds + v.graceSeconds;
    }

    function _recordOwnerActivity(uint256 vaultId, VaultConfig storage v) private {
        // Protect the new deadline immediately, even if the callback is delayed.
        uint64 activityAt = uint64(block.timestamp);
        _pendingOwnerActivityAt[vaultId] = activityAt;
        _restartTimer(vaultId, v);
        emit OwnerActivityRecorded(vaultId, activityAt, timerVersion[vaultId]);
    }

    function _clearSettlement(uint256 vaultId) private {
        delete settlementRequested[vaultId];
        delete settlementRequestedAt[vaultId];
    }

    function _restartTimer(uint256 vaultId, VaultConfig storage v) private {
        ++timerVersion[vaultId];
        v.status = VaultStatus.Active;
        _clearSettlement(vaultId);
        _emitTimer(vaultId, v);
    }

    function _emitTimer(uint256 vaultId, VaultConfig storage v) private {
        emit VaultTimerSynced(
            vaultId, v.intervalSeconds, v.graceSeconds, _lastActivityAt(vaultId, v), timerVersion[vaultId],
            v.status == VaultStatus.Warning80
        );
    }

    function verifyPassphrase(uint256 vaultId, string calldata passphrase) external view returns (bool) {
        VaultConfig storage v = _vaults[vaultId];
        if (!v.exists) revert VaultNotFound();
        return keccak256(abi.encodePacked(passphrase)) == v.passphraseHash;
    }

    function getVaultSummary(uint256 vaultId)
        external
        view
        returns (
            address owner,
            uint64 intervalSeconds,
            uint64 graceSeconds,
            uint64 lastActiveAt,
            bool sweepAllApproved,
            VaultStatus status,
            uint256 ethEscrowed,
            uint256 beneficiaryCount
        )
    {
        VaultConfig storage v = _vaults[vaultId];
        if (!v.exists) revert VaultNotFound();
        return (
            v.owner,
            v.intervalSeconds,
            v.graceSeconds,
            _lastActivityAt(vaultId, v),
            v.sweepAllApproved,
            v.status,
            vaultEthBalance[vaultId][v.owner],
            _beneficiaries[vaultId].length
        );
    }

    function getEncryptedPayload(uint256 vaultId, uint256 beneficiaryIndex)
        external
        view
        returns (bytes memory encryptedNote, bytes memory encryptedShard, uint16 shareBps, address account)
    {
        VaultConfig storage v = _vaults[vaultId];
        if (!v.exists) revert VaultNotFound();
        Beneficiary storage b = _beneficiaries[vaultId][beneficiaryIndex];
        return (v.encryptedNote, b.encryptedShard, b.shareBps, b.account);
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        address from = _ownerOf(tokenId);
        if (from != address(0) && to != address(0)) {
            revert SoulboundTransferBlocked();
        }
        return super._update(to, tokenId, auth);
    }

    function _validateBeneficiaries(
        address[] calldata accounts_,
        uint16[] calldata shareBps_,
        bytes[] calldata encryptedShards_
    ) internal pure {
        if (
            accounts_.length == 0 ||
            accounts_.length > MAX_BENEFICIARIES ||
            accounts_.length != shareBps_.length ||
            accounts_.length != encryptedShards_.length
        ) {
            revert InvalidBeneficiaries();
        }

        uint256 sumBps = 0;
        for (uint256 i = 0; i < accounts_.length; i++) {
            if (accounts_[i] == address(0) || shareBps_[i] == 0) revert InvalidBeneficiaries();
            sumBps += shareBps_[i];
        }
        if (sumBps != BPS_DENOMINATOR) revert InvalidBeneficiaries();
    }

    function _storeBeneficiaries(
        uint256 vaultId,
        address[] calldata accounts_,
        uint16[] calldata shareBps_,
        bytes[] calldata encryptedShards_
    ) internal {
        for (uint256 i = 0; i < accounts_.length; i++) {
            uint256 ticketId = nextTicketId++;
            _safeMint(accounts_[i], ticketId);
            ticketToVault[ticketId] = vaultId;

            _beneficiaries[vaultId].push(
                Beneficiary({
                    account: accounts_[i],
                    shareBps: shareBps_[i],
                    encryptedShard: encryptedShards_[i],
                    claimTicketId: ticketId,
                    claimed: false
                })
            );
        }
    }

    function _replaceBeneficiaries(
        uint256 vaultId,
        address[] calldata accounts_,
        uint16[] calldata shareBps_,
        bytes[] calldata encryptedShards_
    ) internal {
        Beneficiary[] storage existing = _beneficiaries[vaultId];
        for (uint256 i = 0; i < existing.length; i++) {
            uint256 oldTicket = existing[i].claimTicketId;
            if (_ownerOf(oldTicket) != address(0)) {
                _burn(oldTicket);
            }
        }
        delete _beneficiaries[vaultId];
        _storeBeneficiaries(vaultId, accounts_, shareBps_, encryptedShards_);
    }

    function _addListedTokens(uint256 vaultId, address[] calldata tokensToList_) internal {
        for (uint256 i = 0; i < tokensToList_.length; i++) {
            if (tokensToList_[i] == address(0)) revert ZeroAddress();
            if (!_isListedToken[vaultId][tokensToList_[i]]) {
                _listedTokens[vaultId].push(tokensToList_[i]);
                _isListedToken[vaultId][tokensToList_[i]] = true;
            }
        }
    }
}
