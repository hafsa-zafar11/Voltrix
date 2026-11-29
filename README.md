# 🏎️ Voltrix: Neon Racing League

Instructor: Dr. Usama Arshad

| | |
|---|---|
| **Team** | _Name 1 (Roll no.)_, _Name 2 (Roll no.)_, _Name 3 (Roll no.)_ |
| **Network** | Ethereum **Sepolia** testnet (chainId 11155111) |
| **Token** | TurboCoin (**TBC**), ERC-20, 18 decimals |
| **TurboCoin address** | `0x...` ← paste after deploy |
| **TurboRacing address** | `0x...` ← paste after deploy |
| **GitHub** | https://github.com/hafsa-zafar11/Voltrix |
| **Demo video** | _link (optional)_ |

---

## 1. Theme

Voltrix is a synthwave / cyberpunk street-racing league. Neon city skyline, a retro sun, a 5-lane highway and a purple sports car with a roof-mounted blaster that can also transform into a battle robot.

**Tokens are power.** Your TurboCoin balance is your car's engine: more TBC gives a higher top speed and faster acceleration (about 195 km/h with no TBC, up to 360 km/h at full power) and unlocks harder missions with bigger rewards.

**Goal of every race:** reach the 🏁 **target distance** before the timer runs out (for example 2.5 km in 60 s). The target and time limit of each mission are stored in the smart contract.

**Levels:** every completed mission moves you up one level (max level 11). The level counts only while you keep playing in the same session; closing or reloading the game starts again from level 1. Each level makes the target 20% longer while the time grows only 12%, so you need a higher average speed, and traffic, rush-hour waves and roadblocks come more often.

## 2. How the blockchain is used

| Action in the game | What happens on Sepolia |
|---|---|
| **Connect MetaMask** | Wallet is switched to Sepolia; the game screen stays **locked** until this succeeds |
| **Fuel up** (Pit Shop) | You **pay SepoliaETH** → `buyTokens()` mints TBC to you (0.001 SepoliaETH = 100 TBC) |
| **Start Mission** | You **pay a 0.001 SepoliaETH entry fee** → `startMission(id)` checks your TBC power and locks the mission |
| **Finish race** | `finishMission(won, score)` mints the reward on a win or burns the penalty on a loss, and stores your best score |
| **Transfer** | Standard ERC-20 `transfer()` of TBC to any address |
| **Driver profile** | `getRacer()` reads wins, losses and best score from the chain |
| **Practice run** | Free, no transaction (still needs a connected wallet) |

## 3. Game features & controls

* **Speed control:** hold **Space** to accelerate, **↓** to brake; release both and the car slowly coasts down. Live km/h gauge.
* **Target distance:** progress bar shows `km driven / target km`; a checkered 🏁 TARGET line appears on the road for the last 160 m.
* **Nitro boost:** +70 km/h for 2.5 s, then recharges (6 s).
* **5 lanes** (instead of 3), with smooth lane changes.
* **Auto-shield blaster:** the car **can never crash**. When a car in your lane gets close it is **target-locked** (red reticle) and the roof blaster **blasts it** before impact.
* **Manual blast:** shoot the nearest car ahead for bonus points.
* **Robot mode (TRANSFORM button on the game screen, or `B`):** when a car comes at you in your lane the car transforms into a battle robot within about 0.3 s and blasts that car (robot mode lasts about 1.7 s). It transforms by itself, or on the button; there is no crash and no time penalty during the transform. If the auto-shield has to stop a car outside robot mode, 5 s are taken off the clock. 8 s cooldown.
* **Sounds (Web Audio, no files):** engine that follows your speed with gear shifts, synthwave music loop (`U` to switch off), laser, explosion, nitro whoosh, robot transform, near-miss, rush-hour horn, roadblock alarm, win fanfare, lose sound. `M` mutes everything.
* Near miss = dodging a locked car by changing lane at the last moment (+1.2 s bonus time); rush-hour waves; nitro flames, explosions, shockwaves, screen shake, sound effects.

| Control | Keyboard | On-screen |
|---|---|---|
| Accelerate (hold) | `Space`, `↑` or `W` | ⏫ GAS (hold) |
| Brake (hold) | `↓` or `S` | ⏬ BRAKE (hold) |
| Change lane | `←` `→` or `A` `D` | ◀ / ▶ buttons, or swipe on the track |
| Nitro boost | `N` or `Shift` | big NITRO button |
| Blast the car ahead | `F` | 💥 BLAST |
| Robot mode | `B` | 🤖 ROBOT |
| Pause | `P` or `Esc` | ⏸ PAUSE (on the screen) |
| Start / End race | - | ▶ START / ■ END (on the screen) |
| Mute | `M` | 🔊 |

Win = reach the target distance before the timer ends. **Near miss:** only when a car is about to hit you (target locked) and you change lane at the last moment to dodge it: +1.2 s and bonus points. Cars that simply pass in other lanes give nothing.

| Mission | Target (level 1) | Time (level 1) | Level 2 | Needs | Win | Loss |
|---|---|---|---|---|---|---|
| Rookie Run | 2.5 km | 60 s | 3.0 km / 67 s | 100 TBC | +150 TBC | −50 TBC |
| Midnight Sprint | 4.0 km | 80 s | 4.8 km / 89 s | 500 TBC | +700 TBC | −250 TBC |
| Neon Inferno | 6.0 km | 100 s | 7.2 km / 112 s | 1500 TBC | +2500 TBC | −800 TBC |

Formula (in `getLevelTarget`): distance × (100 + 20·level) / 100, time × (100 + 12·level) / 100. A loss keeps your level.

Score = distance driven (m) + blasts + near misses + time left bonus on a win. The best score is saved on-chain.

## 4. Smart contracts (`contracts/`)

**`TurboCoin.sol`**: ERC-20 (OpenZeppelin v5) + Ownable. 1,000,000 TBC initial supply to the deployer. Only the linked game contract may `mint` and `gameBurn`.

**`TurboRacing.sol`**: main game contract, 8 functions:

| # | Function | Type | Purpose |
|---|---|---|---|
| 1 | `buyTokens()` | payable | Pay SepoliaETH, receive TBC (`RATE = 100,000` TBC per ETH) |
| 2 | `startMission(uint256 id)` | payable | Pay the entry fee, check TBC power, lock a mission |
| 3 | `finishMission(bool completed, uint256 score)` | write | Mint reward / burn penalty, record wins, losses, best score; a win raises the level |
| 4 | `getRacer(address)` | view | active mission, wins, losses, best score, level |
| 5 | `getMissions()` | view | all missions: power needed, reward, penalty, target distance, time limit |
| 6 | `setEntryFee(uint256)` | onlyOwner | Change the race entry fee |
| 7 | `withdraw()` | onlyOwner | Owner collects the SepoliaETH paid into the game |
| 8 | `getLevelTarget(address, uint256 id)` | view | Target distance and time limit for this player's current level |

Events: `TokensBought`, `MissionStarted`, `MissionFinished`, `LevelUp`, `EntryFeeChanged`, `Withdrawn`.
Anti-cheat: a "win" submitted faster than the mission's `minTime` is recorded as a loss.

## 5. Tools used

Solidity 0.8.24 · OpenZeppelin Contracts 5 · Hardhat 2 (+ toolbox, chai/mocha tests) · ethers.js v6 · MetaMask · Sepolia testnet · HTML5 Canvas, CSS, vanilla JavaScript · Web Audio API (sound effects).

## 6. Folder structure

```
Voltrix/
├── contracts/
│   ├── TurboCoin.sol          # ERC-20 token (TBC)
│   └── TurboRacing.sol        # main game contract
├── frontend/
│   ├── index.html
│   ├── script.js              # game engine + wallet / contract logic
│   ├── style.css
│   └── config.js              # contract addresses (written by the deploy script)
├── demo/
│   └── Voltrix-Demo.html   # single-file demo, opens with a double-click
├── scripts/
│   ├── deploy.js              # deploys both contracts, links them, writes frontend/config.js
│   └── verify.js              # Etherscan verification
├── test/TurboRacing.test.js   # 17 unit tests
├── hardhat.config.js
├── package.json
├── .env.example
└── README.md
```

## 7. Setup and deployment

### 7.1 Prerequisites
1. **Node.js 18+** and **MetaMask** (browser extension).
2. In MetaMask, turn on *Show test networks* and select **Sepolia**.
3. Get free SepoliaETH: [Google Cloud faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia) or [Alchemy faucet](https://www.alchemy.com/faucets/ethereum-sepolia). About 0.05 SepoliaETH is enough for deploying and playing.

### 7.2 Install and test
```bash
npm install
npx hardhat test        # 17 passing
```

### 7.3 Deploy to Sepolia
```bash
cp .env.example .env    # then edit .env: PRIVATE_KEY of a TEST account, optional RPC URL
npm run deploy:sepolia
```
The script prints both addresses and **automatically writes `frontend/config.js`**. Copy the addresses into the table at the top of this README.
Optional: put `ETHERSCAN_API_KEY` in `.env` and run `npm run verify:sepolia`.

### 7.4 Run the frontend
MetaMask does not work on `file://` pages, so serve the folder:
```bash
npm run serve           # http://localhost:8080
```
(or VS Code *Live Server*, or GitHub Pages: keep `index.html`, `style.css`, `script.js` and `config.js` in the repository root and turn on Pages for the `main` branch).
On a phone, open the site inside the **MetaMask mobile app browser**.

### 7.5 Alternative: deploy with Remix (no Node.js)
1. Open https://remix.ethereum.org and create `TurboCoin.sol` and `TurboRacing.sol` with the code from `contracts/`.
2. Compile with **0.8.24**. In *Deploy & Run*, choose **Injected Provider – MetaMask** (Sepolia).
3. Deploy `TurboCoin` with `initialSupply = 1000000`.
4. Deploy `TurboRacing` with the TurboCoin address.
5. On TurboCoin call `setGame(<TurboRacing address>)`. **The game cannot mint rewards without this step.**
6. Paste both addresses into `frontend/config.js`.

## 8. Testing

* **Unit tests:** 17 Hardhat tests cover token metadata, mint/burn permissions, transfers, buying TBC with ETH, entry-fee enforcement, the power gate, one-mission-at-a-time, win reward, loss penalty, anti-cheat timing, owner-only fee change and withdrawal, level-up on a win and the harder level target.
* **End-to-end:** the full browser flow (connect → buy TBC → pay entry fee → race → result on-chain → transfer) was run against a local Hardhat node. Screenshots `02`–`04` come from that local test run (network pill reads LOCALHOST). Add Sepolia screenshots after your own deployment.

## 9. Demo script (2–3 minutes)

1. Show the locked track → **Connect MetaMask** (Sepolia) → the track unlocks.
2. **Fuel up:** pay 0.005 SepoliaETH → 500 TBC appears; show the transaction on Etherscan.
3. **Start Rookie Run:** confirm the 0.001 SepoliaETH entry fee in MetaMask.
4. Race: hold **Space** to speed up, tap **↓** to show braking, change lanes, show **TARGET LOCKED → auto-blast**, drive into a roadblock so the car **auto-transforms into the robot** (or press the **TRANSFORM** button), fire **N** nitro, cross the 🏁 target line and show **LEVEL UP** (next target is longer).
5. Confirm `finishMission` → +150 TBC, wins and best score update.
6. **Send TBC** to a teammate's address.
7. Open the contract on Sepolia Etherscan and show the events.

## 10. Limitations

The race itself runs in the browser, so a determined player could send `finishMission(true, ...)` without playing. The `minTime` check and the entry fee reduce abuse; a production game would use a signed result from a game server or an oracle. All tokens are test tokens on a testnet with no real value.
