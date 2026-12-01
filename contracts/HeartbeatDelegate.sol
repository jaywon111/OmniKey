// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IOmniLegacyVaultPing {
    function ping(uint256 vaultId) external;
}

/// @title HeartbeatDelegate
/// @notice EIP-7702 execution delegate allowing an EOA to run a call/ETH transfer
///         and attempt a vault heartbeat ping in a single execution without reverting
///         the primary action if the ping fails.
contract HeartbeatDelegate {
    event DelegatedExecuted(address indexed target, uint256 value, bool pingSucceeded);

    function executeAndPing(
        address vault,
        uint256 vaultId,
        address target,
        uint256 value,
        bytes calldata data
    ) external payable returns (bytes memory result, bool pingSucceeded) {
        require(target != address(0), "Invalid target");
        require(address(this).balance >= value, "Insufficient ETH");

        bool ok;
        (ok, result) = target.call{value: value}(data);
        require(ok, "Target call failed");

        if (vault != address(0)) {
            try IOmniLegacyVaultPing(vault).ping(vaultId) {
                pingSucceeded = true;
            } catch {
                pingSucceeded = false;
            }
        }

        emit DelegatedExecuted(target, value, pingSucceeded);
    }

    receive() external payable {}
}
