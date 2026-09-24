// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev Test-only ERC-20. Not deployed by `scripts/deploy.js`.
contract TestToken is ERC20 {
    constructor() ERC20("EdFirst Test Token", "EDUT") {
        _mint(msg.sender, 1_000_000 ether);
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Rejects incoming native transfers, to exercise the failure path.
contract RejectingReceiver {
    receive() external payable {
        revert("no thanks");
    }
}
