#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import solc from 'solc';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONTRACTS_DIR = path.join(ROOT, 'contracts');
const ARTIFACTS_DIR = path.join(ROOT, 'artifacts');

function findImports(importPath) {
  const candidates = [
    path.join(CONTRACTS_DIR, importPath),
    path.join(ROOT, 'node_modules', importPath),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return { contents: fs.readFileSync(p, 'utf8') };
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
