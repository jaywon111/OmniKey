// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IReactive} from "../../lib/reactive-lib-omni/src/interfaces/IReactive.sol";
import {ISystemContract} from "../../lib/reactive-lib-omni/src/interfaces/ISystemContract.sol";
import {IPayer} from "../../lib/reactive-lib-omni/src/interfaces/IPayer.sol";

/// @dev Install its runtime at the system address in local tests.
contract MockReactiveSystem {
    event FilterChanged(uint256 chainId, address emitter, uint256 topic, bool added);
    event CallbackQueued(address sender, uint256 chainId, address recipient, uint64 gasLimit, bytes payload);

    function subscribe(uint256 chain, address emitter, uint256 topic, uint256, uint256, uint256) external {
        emit FilterChanged(chain, emitter, topic, true);
    }

    function unsubscribe(uint256 chain, address emitter, uint256 topic, uint256, uint256, uint256) external {
        emit FilterChanged(chain, emitter, topic, false);
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 calldata config) external {
        emit CallbackQueued(msg.sender, config.chainId, config.recipient, config.gasLimit, config.payload);
    }

    function relay(IReactive target, IReactive.LogRecord calldata log) external {
        target.react(log);
    }
}

contract MockCallbackProxy {
    function deliver(address reactive, address target, bytes calldata payload) external {
        bytes memory rewritten = abi.encodePacked(payload[:4], bytes32(uint256(uint160(reactive))), payload[36:]);
        (bool ok, bytes memory reason) = target.call(rewritten);
        if (!ok) assembly ("memory-safe") { revert(add(reason, 32), mload(reason)) }
    }

    function charge(IPayer target, uint256 amount) external {
        target.pay(amount);
    }

    receive() external payable {}
}
