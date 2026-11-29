// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "./TurboCoin.sol";

/// @title TurboRacing: main game contract of TurboChain
/// @notice Players pay SepoliaETH to fuel up (buy TBC) and to enter races.
///         Winning a mission mints TBC, losing burns a penalty.
contract TurboRacing is Ownable {
    struct Mission {
        string name;
        uint256 minPower;   // TBC needed to enter
        uint256 reward;     // TBC minted on win
        uint256 penalty;    // TBC burned on loss
        uint256 minTime;    // seconds: a "win" faster than this is rejected (anti-cheat)
        uint256 distance;   // target distance in meters the car must reach
        uint256 timeLimit;  // seconds allowed to reach the target
    }

    struct Racer {
        uint256 active;     // 0 = no mission, otherwise missionId + 1
        uint256 startedAt;
        uint256 wins;
        uint256 losses;
        uint256 bestScore;
        uint256 level;      // 0-based difficulty level, +1 after every completed mission
    }

    TurboCoin public immutable token;
    uint256 public constant RATE = 100_000;     // 1 SepoliaETH = 100,000 TBC  (0.001 ETH = 100 TBC)
    uint256 public entryFee = 0.001 ether;      // SepoliaETH paid to enter every race
    uint256 public constant MAX_LEVEL = 10;

    Mission[] private missions;
    mapping(address => Racer) private racers;

    event TokensBought(address indexed player, uint256 ethPaid, uint256 tbcReceived);
    event MissionStarted(address indexed player, uint256 indexed missionId, uint256 feePaid);
    event MissionFinished(address indexed player, uint256 indexed missionId, bool won, uint256 score, uint256 tbcChange);
    event LevelUp(address indexed player, uint256 newLevel);
    event EntryFeeChanged(uint256 newFee);
    event Withdrawn(address indexed to, uint256 amount);

    constructor(address tokenAddress) Ownable(msg.sender) {
        token = TurboCoin(tokenAddress);
        uint256 d = 1e18;
        //                    name               minPower  reward    penalty  minTime distance(m) timeLimit(s)
        missions.push(Mission("Rookie Run",       100 * d,  150 * d,  50 * d, 20, 2500,  60));
        missions.push(Mission("Midnight Sprint",  500 * d,  700 * d, 250 * d, 30, 4000,  80));
        missions.push(Mission("Neon Inferno",    1500 * d, 2500 * d, 800 * d, 45, 6000, 100));
    }

    // ---------------------------------------------------------------- 1
    /// @notice Pay SepoliaETH, receive TBC (the "Pit Shop").
    function buyTokens() external payable {
        require(msg.value > 0, "Send some SepoliaETH");
        uint256 amount = msg.value * RATE;
        token.mint(msg.sender, amount);
        emit TokensBought(msg.sender, msg.value, amount);
    }

    // ---------------------------------------------------------------- 2
    /// @notice Pay the SepoliaETH entry fee and lock in a mission.
    function startMission(uint256 id) external payable {
        require(id < missions.length, "Unknown mission");
        require(msg.value >= entryFee, "Entry fee not paid");
        Racer storage r = racers[msg.sender];
        require(r.active == 0, "Finish your current mission first");
        require(token.balanceOf(msg.sender) >= missions[id].minPower, "Not enough TBC power");
        r.active = id + 1;
        r.startedAt = block.timestamp;
        emit MissionStarted(msg.sender, id, msg.value);
    }

    // ---------------------------------------------------------------- 3
    /// @notice Record the race result: win mints the reward, loss burns the penalty.
    function finishMission(bool completed, uint256 score) external {
        Racer storage r = racers[msg.sender];
        require(r.active != 0, "No active mission");
        uint256 id = r.active - 1;
        Mission memory m = missions[id];
        uint256 elapsed = block.timestamp - r.startedAt;
        r.active = 0;

        uint256 change;
        bool won = completed && elapsed >= m.minTime;
        if (won) {
            r.wins++;
            if (r.level < MAX_LEVEL) { r.level++; emit LevelUp(msg.sender, r.level); }
            change = m.reward;
            token.mint(msg.sender, change);
        } else {
            r.losses++;
            uint256 bal = token.balanceOf(msg.sender);
            change = m.penalty > bal ? bal : m.penalty;
            if (change > 0) token.gameBurn(msg.sender, change);
        }
        if (score > r.bestScore) r.bestScore = score;
        emit MissionFinished(msg.sender, id, won, score, change);
    }

    // ---------------------------------------------------------------- 4
    function getRacer(address player)
        external view
        returns (uint256 active, uint256 wins, uint256 losses, uint256 bestScore, uint256 level)
    {
        Racer memory r = racers[player];
        return (r.active, r.wins, r.losses, r.bestScore, r.level);
    }

    // ---------------------------------------------------------------- 5
    function getMissions() external view returns (Mission[] memory) {
        return missions;
    }

    // ---------------------------------------------------------------- 8
    /// @notice Target for this player at their current level: every level the distance
    ///         grows 20% but the time only 12%, so a higher average speed is needed.
    function getLevelTarget(address player, uint256 id)
        public view
        returns (uint256 distance, uint256 timeLimit)
    {
        require(id < missions.length, "Unknown mission");
        uint256 lv = racers[player].level;
        distance  = missions[id].distance  * (100 + 20 * lv) / 100;
        timeLimit = missions[id].timeLimit * (100 + 12 * lv) / 100;
    }

    // ---------------------------------------------------------------- 6
    function setEntryFee(uint256 newFee) external onlyOwner {
        entryFee = newFee;
        emit EntryFeeChanged(newFee);
    }

    // ---------------------------------------------------------------- 7
    /// @notice Owner collects the SepoliaETH paid into the game.
    function withdraw() external onlyOwner {
        uint256 amount = address(this).balance;
        require(amount > 0, "Nothing to withdraw");
        (bool ok, ) = payable(owner()).call{value: amount}("");
        require(ok, "Withdraw failed");
        emit Withdrawn(owner(), amount);
    }
}
