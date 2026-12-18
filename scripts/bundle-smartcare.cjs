const { readFile, writeFile } = require("node:fs/promises");
const { join } = require("node:path");

async function bundleSmartCare() {
  const dist = join(__dirname, "../dist");
  const files = ["smartcare-readback.js", "smartcare-preflight.js", "smartcare-file.js", "smartcare-panel.js"];
  const [readback, preflight, filing, panel] = await Promise.all(files.map(name => readFile(join(dist, name), "utf8")));
  const withoutDirective = source => source.replace(/^"use strict";\r?\n/, "");
  const core = readback + withoutDirective(preflight) + withoutDirective(filing);
  await Promise.all([
    writeFile(join(dist, "smartcare-core.js"), core),
    writeFile(join(dist, "smartcare.js"), core + withoutDirective(panel)),
  ]);
}

bundleSmartCare().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
