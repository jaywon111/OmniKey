import { readFile, writeFile } from "node:fs/promises";

const contracts = [
  ["VAULT_ABI", "OmniLegacyVault"],
  ["REACTIVE_ABI", "OmniLegacyReactive"],
];

const sections = await Promise.all(contracts.map(async ([exportName, contractName]) => {
  const artifact = new URL(`../contracts/artifacts/src/${contractName}.sol/${contractName}.json`, import.meta.url);
  const { abi } = JSON.parse(await readFile(artifact, "utf8"));
  if (!Array.isArray(abi)) throw new Error(`No ABI array in the ${contractName} artifact.`);
  const fragments = abi.map((fragment) => `  ${JSON.stringify(fragment)},`).join("\n");
  return `export const ${exportName} = Object.freeze([\n${fragments}\n]);`;
}));

await writeFile(new URL("./src/abi.generated.js", import.meta.url), [
  "// Extracted from the Hardhat artifacts. Do not edit by hand.",
  "// After compiling the contracts, run: npm --prefix frontend run sync:abis",
  "",
  sections.join("\n\n"),
  "",
].join("\n"));
