#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONTRACTS_DIR = path.join(ROOT, 'contracts');
const ARTIFACTS_DIR = path.join(ROOT, 'artifacts');

const resolvedSources = {};
function findImports(importPath) {
  const candidates = [
    path.join(CONTRACTS_DIR, importPath),
    path.join(ROOT, 'node_modules', importPath),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const contents = fs.readFileSync(p, 'utf8');
      resolvedSources[importPath] = { content: contents };
      return { contents };
    }
  }
  return { error: `File not found: ${importPath}` };
}

const input = {
  language: 'Solidity',
  sources: {
    'MockERC20.sol': { content: fs.readFileSync(path.join(CONTRACTS_DIR, 'MockERC20.sol'), 'utf8') },
    'BlindBidAuction.sol': { content: fs.readFileSync(path.join(CONTRACTS_DIR, 'BlindBidAuction.sol'), 'utf8') },
  },
  settings: {
    viaIR: true,
    optimizer: { enabled: true, runs: 200 },
    evmVersion: 'cancun',
    outputSelection: {
      '*': {
        '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'],
      },
    },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));

if (output.errors) {
  const fatal = output.errors.filter((e) => e.severity === 'error');
  for (const err of output.errors) {
    console.error(err.formattedMessage);
  }
  if (fatal.length > 0) {
    process.exit(1);
  }
}

fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

// Save self-contained Standard JSON Input for BscScan / Sourcify verification
const standardInput = {
  language: input.language,
  sources: {
    ...input.sources,
    ...resolvedSources,
  },
  settings: {
    viaIR: input.settings.viaIR,
    optimizer: input.settings.optimizer,
    evmVersion: input.settings.evmVersion,
  },
};
fs.writeFileSync(
  path.join(ARTIFACTS_DIR, 'BlindBidAuction.standard-input.json'),
  JSON.stringify(standardInput, null, 2)
);
console.log(`[VERIFY ARTIFACT] Standard JSON Input (${Object.keys(standardInput.sources).length} sources) -> artifacts/BlindBidAuction.standard-input.json`);

for (const [sourceName, contracts] of Object.entries(output.contracts)) {
  for (const [contractName, artifact] of Object.entries(contracts)) {
    const bytecode = `0x${artifact.evm.bytecode.object}`;
    const deployedBytes = artifact.evm.deployedBytecode.object.length / 2;
    const outPath = path.join(ARTIFACTS_DIR, `${contractName}.json`);
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          contractName,
          sourceName,
          compiler: solc.version(),
          fhevmSolidity: '0.14.9',
          deployedBytecodeSize: deployedBytes,
          abi: artifact.abi,
          bytecode,
        },
        null,
        2
      )
    );
    console.log(`[COMPILE OK] ${contractName} (${deployedBytes} bytes) -> artifacts/${contractName}.json`);
  }
}
