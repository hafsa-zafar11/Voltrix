const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const E = (n) => ethers.parseUnits(String(n), 18);

describe("Voltrix", function () {
  let coin, game, owner, alice, bob, fee;

  beforeEach(async () => {
    [owner, alice, bob] = await ethers.getSigners();
    coin = await (await ethers.getContractFactory("TurboCoin")).deploy(1_000_000);
    game = await (await ethers.getContractFactory("TurboRacing")).deploy(await coin.getAddress());
    await coin.setGame(await game.getAddress());
    fee = await game.entryFee();
  });

  describe("TurboCoin (ERC-20)", () => {
    it("has name, symbol and initial supply for the owner", async () => {
      expect(await coin.name()).to.equal("TurboCoin");
      expect(await coin.symbol()).to.equal("TBC");
      expect(await coin.balanceOf(owner.address)).to.equal(E(1_000_000));
    });
    it("only the game can mint or burn", async () => {
      await expect(coin.mint(alice.address, 1)).to.be.revertedWith("TBC: caller is not the game");
      await expect(coin.gameBurn(owner.address, 1)).to.be.revertedWith("TBC: caller is not the game");
    });
    it("players can transfer TBC", async () => {
      await coin.transfer(alice.address, E(50));
      await coin.connect(alice).transfer(bob.address, E(20));
      expect(await coin.balanceOf(bob.address)).to.equal(E(20));
    });
  });

  describe("buyTokens (pay SepoliaETH)", () => {
    it("0.001 ETH buys 100 TBC", async () => {
      await expect(game.connect(alice).buyTokens({ value: ethers.parseEther("0.001") }))
        .to.emit(game, "TokensBought").withArgs(alice.address, ethers.parseEther("0.001"), E(100));
      expect(await coin.balanceOf(alice.address)).to.equal(E(100));
    });
    it("rejects zero ETH", async () => {
      await expect(game.connect(alice).buyTokens()).to.be.revertedWith("Send some SepoliaETH");
    });
  });

  describe("missions", () => {
    beforeEach(async () => { await game.connect(alice).buyTokens({ value: ethers.parseEther("0.002") }); }); // 200 TBC

    it("lists 3 missions with target distance and time limit", async () => {
      const m = await game.getMissions();
      expect(m.length).to.equal(3);
      expect(m[0].name).to.equal("Rookie Run");
      expect(m[0].distance).to.equal(2500n);
      expect(m[2].timeLimit).to.equal(100n);
    });
    it("needs the SepoliaETH entry fee", async () => {
      await expect(game.connect(alice).startMission(0)).to.be.revertedWith("Entry fee not paid");
      await expect(game.connect(alice).startMission(0, { value: fee })).to.emit(game, "MissionStarted");
      expect(await ethers.provider.getBalance(await game.getAddress())).to.equal(ethers.parseEther("0.002") + fee);
    });
    it("needs enough TBC power", async () => {
      await expect(game.connect(alice).startMission(1, { value: fee })).to.be.revertedWith("Not enough TBC power");
    });
    it("blocks a second mission while one is active", async () => {
      await game.connect(alice).startMission(0, { value: fee });
      await expect(game.connect(alice).startMission(0, { value: fee })).to.be.revertedWith("Finish your current mission first");
    });
    it("win mints the reward and stores best score", async () => {
      await game.connect(alice).startMission(0, { value: fee });
      await time.increase(60);
      await game.connect(alice).finishMission(true, 4200);
      expect(await coin.balanceOf(alice.address)).to.equal(E(350));
      const r = await game.getRacer(alice.address);
      expect(r.wins).to.equal(1n); expect(r.bestScore).to.equal(4200n); expect(r.active).to.equal(0n);
    });
    it("each win raises the level and makes the target harder", async () => {
      let t = await game.getLevelTarget(alice.address, 0);
      expect(t.distance).to.equal(2500n); expect(t.timeLimit).to.equal(60n);
      await game.connect(alice).startMission(0, { value: fee });
      await time.increase(60);
      await expect(game.connect(alice).finishMission(true, 1)).to.emit(game, "LevelUp").withArgs(alice.address, 1);
      expect((await game.getRacer(alice.address)).level).to.equal(1n);
      t = await game.getLevelTarget(alice.address, 0);
      expect(t.distance).to.equal(3000n); expect(t.timeLimit).to.equal(67n);
    });
    it("a loss does not change the level", async () => {
      await game.connect(alice).startMission(0, { value: fee });
      await time.increase(60);
      await game.connect(alice).finishMission(false, 1);
      expect((await game.getRacer(alice.address)).level).to.equal(0n);
    });
    it("a win that is too fast counts as a loss (anti-cheat)", async () => {
      await game.connect(alice).startMission(0, { value: fee });
      await game.connect(alice).finishMission(true, 999);
      expect((await game.getRacer(alice.address)).losses).to.equal(1n);
      expect(await coin.balanceOf(alice.address)).to.equal(E(150));
    });
    it("loss burns the penalty", async () => {
      await game.connect(alice).startMission(0, { value: fee });
      await time.increase(60);
      await game.connect(alice).finishMission(false, 100);
      expect(await coin.balanceOf(alice.address)).to.equal(E(150));
    });
    it("cannot finish without starting", async () => {
      await expect(game.connect(bob).finishMission(true, 1)).to.be.revertedWith("No active mission");
    });
  });

  describe("owner", () => {
    it("can change the fee and withdraw the SepoliaETH", async () => {
      await game.setEntryFee(ethers.parseEther("0.0002"));
      expect(await game.entryFee()).to.equal(ethers.parseEther("0.0002"));
      await game.connect(alice).buyTokens({ value: ethers.parseEther("0.01") });
      await expect(game.withdraw()).to.changeEtherBalance(owner, ethers.parseEther("0.01"));
    });
    it("non-owners cannot", async () => {
      await expect(game.connect(alice).setEntryFee(0)).to.be.revertedWithCustomError(game, "OwnableUnauthorizedAccount");
      await expect(game.connect(alice).withdraw()).to.be.revertedWithCustomError(game, "OwnableUnauthorizedAccount");
    });
  });
});
