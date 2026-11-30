#!/usr/bin/env node
/**
 * Unified local benchmark runner, in-repo history tracker, and regression gate.
 *
 * Usage:
 *   node scripts/bench.mjs                # run all benchmarks & compare against benchmarks/baseline.json
 *   node scripts/bench.mjs --check        # fail (exit 1) if any benchmark regresses past threshold
 *   node scripts/bench.mjs --record       # append run to benchmarks/history.json
 *   node scripts/bench.mjs --update-baseline --i-have-owner-approval
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "..");
const BASELINE_PATH = path.join(ROOT, "benchmarks", "baseline.json");
const HISTORY_PATH = path.join(ROOT, "benchmarks", "history.json");

const argv = process.argv.slice(2);
const args = new Set(argv);
const checkMode = args.has("--check");
const recordMode = args.has("--record");
const updateBaseline = args.has("--update-baseline");
const ownerApproved = args.has("--i-have-owner-approval");
const nodeOnly = args.has("--node-only");
const pythonOnly = args.has("--python-only");
const labelIdx = argv.indexOf("--label");
const runLabel = labelIdx !== -1 && argv[labelIdx + 1] ? argv[labelIdx + 1] : undefined;

if (updateBaseline && !ownerApproved) {
  console.error("Refused: updating benchmarks/baseline.json requires explicit owner authorisation (--i-have-owner-approval).");
  process.exit(2);
}

async function runTsBench(filename) {
  const tmpOut = path.join(ROOT, "benchmarks", `.${filename.replace(/\.ts$/, "")}-${process.pid}.mjs`);
  try {
    await build({
      entryPoints: [path.join(ROOT, "benchmarks", filename)],
      bundle: true,
      packages: "external",
      format: "esm",
      platform: "node",
      target: "node22",
      outfile: tmpOut,
      logLevel: "silent",
    });
    const stdout = execFileSync(process.execPath, [tmpOut], { cwd: ROOT, encoding: "utf8" });
    return JSON.parse(stdout).benchmarks;
  } finally {
    fs.rmSync(tmpOut, { force: true });
  }
}

function runPixelsBench() {
  const python = process.env.PYTHON || "python3";
  const stdout = execFileSync(python, [path.join(ROOT, "benchmarks", "bench_pixels.py")], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return JSON.parse(stdout).benchmarks;
}

function gitSha() {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).trim().length > 0;
    return dirty ? `${sha}-dirty` : sha;
  } catch {
    return "unknown";
  }
}

const benchmarks = {};
if (!pythonOnly) {
  Object.assign(benchmarks, await runTsBench("bench-outreach.ts"));
  Object.assign(benchmarks, await runTsBench("bench-batch2.ts"));
}
if (!nodeOnly) Object.assign(benchmarks, runPixelsBench());

const hasBaseline = fs.existsSync(BASELINE_PATH);
const baseline = hasBaseline ? JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")) : null;

const rows = [];
const regressions = [];
const missingBaselines = [];

const currentPlatform = `${os.platform()}-${os.arch()}-${os.cpus().length}cpu`;

for (const [name, current] of Object.entries(benchmarks)) {
  const base = baseline?.benchmarks?.[name];
  const basePlatform = base?.platform ?? baseline?.platform;
  const crossRunnerCi = process.env.CI === "true" && Boolean(basePlatform) && basePlatform !== currentPlatform;
  const maxPct =
    base?.maxRegressionPct ??
    (crossRunnerCi && baseline?.defaultCiMaxRegressionPct !== undefined
      ? baseline.defaultCiMaxRegressionPct
      : baseline?.defaultMaxRegressionPct ?? 25);
  const minDeltaMs = base?.minRegressionMs ?? baseline?.defaultMinRegressionMs ?? 2.0;
  let status = "NO BASELINE";
  let deltaStr = "—";
  if (!base) {
    missingBaselines.push(name);
  } else {
    const diffMs = current.medianMs - base.medianMs;
    const pct = base.medianMs > 0 ? (diffMs / base.medianMs) * 100 : 0;
    deltaStr = `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% (${diffMs >= 0 ? "+" : ""}${diffMs.toFixed(2)}ms)`;
    if (pct > maxPct && diffMs > minDeltaMs) {
      status = `REGRESSION (>${maxPct}% & >${minDeltaMs}ms)`;
      regressions.push({ name, baseMs: base.medianMs, currentMs: current.medianMs, pct, diffMs, maxPct });
    } else if (pct < -10) {
      status = "FASTER";
    } else {
      status = "OK";
    }
  }
  rows.push({
    name,
    medianMs: current.medianMs,
    iqrMs: current.iqrMs,
    baselineMs: base ? base.medianMs : null,
    deltaStr,
    status,
  });
}

console.log("\nBenchmark results (median ms, lower is better):");
console.log("| Benchmark | Median (ms) | IQR (ms) | Baseline (ms) | Delta | Status |");
console.log("|---|---:|---:|---:|---|---|");
for (const r of rows) {
  console.log(`| ${r.name} | ${r.medianMs.toFixed(2)} | ${r.iqrMs.toFixed(2)} | ${r.baselineMs !== null ? r.baselineMs.toFixed(2) : "—"} | ${r.deltaStr} | ${r.status} |`);
}

if (updateBaseline) {
  const partialUpdate = nodeOnly || pythonOnly;
  const mergedBenchmarks = {
    ...(baseline?.benchmarks ?? {}),
    ...Object.fromEntries(
      Object.entries(benchmarks).map(([name, m]) => [
        name,
        { medianMs: m.medianMs, iqrMs: m.iqrMs, p95Ms: m.p95Ms, platform: currentPlatform },
      ]),
    ),
  };
  const nextBaseline = {
    version: 1,
    updatedAt: new Date().toISOString(),
    commit: gitSha(),
    platform: partialUpdate && baseline?.platform ? baseline.platform : currentPlatform,
    defaultMaxRegressionPct: baseline?.defaultMaxRegressionPct ?? 25,
    defaultCiMaxRegressionPct: baseline?.defaultCiMaxRegressionPct ?? 50,
    defaultMinRegressionMs: baseline?.defaultMinRegressionMs ?? 2.0,
    benchmarks: mergedBenchmarks,
  };
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(nextBaseline, null, 2)}\n`);
  console.log(`\nUpdated ${path.relative(ROOT, BASELINE_PATH)} at commit ${nextBaseline.commit}.`);
}

if (recordMode) {
  const history = fs.existsSync(HISTORY_PATH) ? JSON.parse(fs.readFileSync(HISTORY_PATH, "utf8")) : { runs: [] };
  history.runs.push({
    at: new Date().toISOString(),
    commit: gitSha(),
    ...(runLabel ? { label: runLabel } : {}),
    platform: currentPlatform,
    benchmarks: Object.fromEntries(Object.entries(benchmarks).map(([name, m]) => [name, { medianMs: m.medianMs, iqrMs: m.iqrMs, p95Ms: m.p95Ms }])),
  });
  fs.writeFileSync(HISTORY_PATH, `${JSON.stringify(history, null, 2)}\n`);
  console.log(`Recorded run to ${path.relative(ROOT, HISTORY_PATH)} (${history.runs.length} total runs).`);
}

if (checkMode) {
  if (!hasBaseline) {
    console.error("\nFAIL: benchmarks/baseline.json is missing.");
    process.exit(1);
  }
  const expectedNames = Object.keys(baseline.benchmarks ?? {});
  const unrunBaselines = !nodeOnly && !pythonOnly ? expectedNames.filter((name) => !(name in benchmarks)) : [];
  if (missingBaselines.length > 0 || unrunBaselines.length > 0) {
    if (missingBaselines.length > 0) console.error(`\nFAIL: missing baseline entries for: ${missingBaselines.join(", ")}`);
    if (unrunBaselines.length > 0) console.error(`\nFAIL: baseline entries were not executed: ${unrunBaselines.join(", ")}`);
    process.exit(1);
  }
  if (regressions.length > 0) {
    console.error(`\nFAIL: ${regressions.length} benchmark regression(s) detected:`);
    for (const r of regressions) {
      console.error(`  - ${r.name}: ${r.baseMs.toFixed(2)}ms -> ${r.currentMs.toFixed(2)}ms (+${r.pct.toFixed(1)}%, limit +${r.maxPct}%)`);
    }
    console.error("Regressions require explicit owner authorisation before updating benchmarks/baseline.json.");
    process.exit(1);
  }
  console.log("\nPASS: all benchmarks within regression gate.");
}
