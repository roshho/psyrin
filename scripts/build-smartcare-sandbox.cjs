const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdir, mkdtemp, readFile, rename, rm, writeFile } = require("node:fs/promises");
const { join, relative } = require("node:path");
const { promisify } = require("node:util");
const ts = require("typescript");

const run = promisify(execFile);
const root = join(__dirname, "..");
const output = join(root, "dist");
const patchPath = join(__dirname, "smartcare-sandbox.patch");
// Pin the last filing runner on main before reviewed deployment enrollment.
const revision = "b99429c541e503e0fcad1ff1b1445fe78e2bbc7c";
const files = [
  "tsconfig.json", "tsconfig.panel.json", "scripts/smartcare-api.mts", "scripts/smartcare-readback.ts",
  "scripts/smartcare-preflight.ts", "scripts/smartcare-file.ts",
];

async function buildSandboxPanel() {
  const cache = join(output, "smartcare-sandbox.cache");
  const [builder, patch, panel, cached] = await Promise.all([
    readFile(__filename),
    readFile(patchPath),
    readFile(join(__dirname, "smartcare-panel.ts"), "utf8"),
    readFile(cache, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return "";
    }),
  ]);
  const digest = createHash("sha256").update(revision).update(ts.version)
    .update(builder).update(patch).update(panel).digest("hex");
  const header = `${digest}\n`;
  if (cached.startsWith(header)) return cached.slice(header.length);

  await mkdir(output, { recursive: true });
  const directory = await mkdtemp(join(output, ".sandbox-build-"));
  try {
    let sources;
    try {
      sources = await Promise.all(files.map(async path => {
        const { stdout } = await run("git", ["show", `${revision}:${path}`], { cwd: root });
        return [path, stdout];
      }));
    } catch {
      throw new Error(`The live sandbox runner requires Git history containing ${revision}. Use a full clone.`);
    }
    await mkdir(join(directory, "scripts"));
    await Promise.all(sources.map(([path, source]) => writeFile(join(directory, path), source)));
    try {
      await run("git", ["apply", "--no-index", "--whitespace=nowarn", "--directory", relative(root, directory), patchPath], { cwd: root });
    } catch (error) {
      throw new Error(`Could not apply the sandbox runner changes. ${error.stderr?.trim() || error.message}`);
    }
    try {
      const path = join(directory, "tsconfig.panel.json");
      const config = JSON.parse(await readFile(path, "utf8"));
      config.files = config.files.filter(file => file !== "scripts/smartcare-panel.ts");
      await writeFile(path, JSON.stringify(config));
      await run(process.execPath, [require.resolve("typescript/bin/tsc"), "--project", "tsconfig.panel.json"], { cwd: directory });
    } catch (error) {
      throw new Error(error.stdout?.trim() || error.message);
    }
    const runner = await readFile(join(directory, "dist", "smartcare.js"), "utf8");
    const bundle = runner + ts.transpileModule(panel, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const temporaryCache = join(directory, "smartcare-sandbox.cache");
    await writeFile(temporaryCache, header + bundle);
    await rename(temporaryCache, cache);
    return bundle;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

module.exports = { buildSandboxPanel };
