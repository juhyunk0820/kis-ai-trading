const { mkdirSync } = require("node:fs");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const output = join(__dirname, "..", ".bundle");
mkdirSync(output, { recursive: true });
const cli = require.resolve("react-native/cli.js");
const result = spawnSync(
  process.execPath,
  [
    cli,
    "bundle",
    "--platform",
    "windows",
    "--entry-file",
    "index.js",
    "--dev",
    "false",
    "--bundle-output",
    join(output, "index.windows.bundle"),
    "--assets-dest",
    output,
  ],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
