// Verifies both contracts on Sepolia Etherscan using deployments/sepolia.json
// Needs ETHERSCAN_API_KEY in .env.   Usage: npx hardhat run scripts/verify.js --network sepolia
const hre = require("hardhat");
const d = require("../deployments/sepolia.json");
async function main() {
  await hre.run("verify:verify", { address: d.TurboCoin, constructorArguments: [1_000_000] }).catch((e) => console.log(e.message));
  await hre.run("verify:verify", { address: d.TurboRacing, constructorArguments: [d.TurboCoin] }).catch((e) => console.log(e.message));
}
main();
