// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/// @title TurboCoin (TBC)
/// @notice Native ERC-20 currency of TurboChain: Neon Racing League.
///         In the game, TBC is your car's POWER: the more TBC you hold,
///         the stronger your nitro and the harder missions you can enter.
/// @dev Only the TurboRacing game contract may mint rewards or burn penalties.
contract TurboCoin is ERC20, Ownable {
    address public game;

    event GameSet(address indexed game);

    modifier onlyGame() {
        require(msg.sender == game, "TBC: caller is not the game");
        _;
    }

    constructor(uint256 initialSupply) ERC20("TurboCoin", "TBC") Ownable(msg.sender) {
        // Initial supply goes to the deployer (for airdrops to classmates / testing)
        _mint(msg.sender, initialSupply * 10 ** decimals());
    }

    /// @notice Link the game contract (owner only, one-time setup after deploy).
    function setGame(address _game) external onlyOwner {
        require(_game != address(0), "TBC: zero address");
        game = _game;
        emit GameSet(_game);
    }

    /// @notice Mint TBC (used when players buy TBC or win a mission).
    function mint(address to, uint256 amount) external onlyGame {
        _mint(to, amount);
    }

    /// @notice Burn TBC from a player (used for mission penalties).
    function gameBurn(address from, uint256 amount) external onlyGame {
        _burn(from, amount);
    }
}
