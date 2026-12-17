#!/usr/bin/env node
// Read-only environment and readiness check for any AI agent or human engineer on a11-wild.
//
//   npm run doctor
//   npm run doctor -- --profile a11-wild
//
// Prints local tool status, git sync state, and (when signed in to AWS) the live
// dashboard and MCP endpoints from CloudFormation. Never modifies state or prints secrets.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const STACK = "A11WildStudio";

function parseArgs(argv) {
  let profile = process.env.AWS_PROFILE || "a11-wild";
  let region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "";
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--profile" && argv[i + 1]) {
      profile = argv[i + 1];
      i += 1;
    } else if (argv[i].startsWith("--profile=")) {
      profile = argv[i].slice("--profile=".length);
    } else if (argv[i] === "--region" && argv[i + 1]) {
      region = argv[i + 1];
      i += 1;
    } else if (argv[i].startsWith("--region=")) {
      region = argv[i].slice("--region=".length);
    }
  }
  return { profile, region };
}

function run(cmd, args, options = {}) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: options.timeout ?? 10_000,
      env: options.env ?? process.env,
    });
    return { ok: true, out: out.trim() };
  } catch (err) {
    const stderr = typeof err?.stderr === "string" ? err.stderr.trim() : "";
    const stdout = typeof err?.stdout === "string" ? err.stdout.trim() : "";
    return { ok: false, out: stdout || stderr || String(err?.message ?? err) };
  }
}

function line(status, label, detail) {
  const tag = status === "ok" ? "[OK]  " : status === "warn" ? "[WARN]" : "[FAIL]";
  console.log(`${tag} ${label}: ${detail}`);
}

const { profile, region: explicitRegion } = parseArgs(process.argv.slice(2));
let hardFailures = 0;

// 1. Node.js >= 22
const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor >= 22) {
  line("ok", "Node.js", `v${process.versions.node}`);
} else {
  line("fail", "Node.js", `v${process.versions.node} (requires >= 22)`);
  hardFailures += 1;
}

// 2. Dependencies installed
if (existsSync(resolve(process.cwd(), "node_modules"))) {
  line("ok", "Dependencies", "node_modules present");
} else {
  line("fail", "Dependencies", "node_modules missing — run `npm ci`");
  hardFailures += 1;
}

// 3. Python pixel environment (needed for services/pixels tests and bench:check)
const py = run("python3", ["-c", "import sys, PIL, numpy, cv2; print(sys.version.split()[0])"]);
if (py.ok) {
  line("ok", "Python pixels", `Python ${py.out} (Pillow, NumPy, OpenCV ready)`);
} else {
  line("warn", "Python pixels", "missing Pillow/NumPy/OpenCV (needed for pixel tests and `npm run bench:check`)");
}

// 4. Docker (only needed for manual CDK deploy)
const docker = run("docker", ["info", "--format", "{{.ServerVersion}}"], { timeout: 5_000 });
if (docker.ok) {
  line("ok", "Docker", `v${docker.out} (manual CDK deploy ready)`);
} else {
  line("warn", "Docker", "not running (optional — GitHub Actions deploys build the pixel container)");
}

// 5. Git branch and remotes
const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
const remotes = run("git", ["remote"]);
const status = run("git", ["status", "--porcelain"]);
if (branch.ok) {
  const remoteList = remotes.ok ? remotes.out.split(/\s+/).filter(Boolean).join(", ") : "none";
  const dirty = status.ok && status.out.length > 0 ? "uncommitted changes" : "clean";
  line("ok", "Git", `branch ${branch.out} (${dirty}; remotes: ${remoteList})`);
} else {
  line("warn", "Git", "not in a git working tree");
}

// 6. GitHub CLI
const gh = run("gh", ["auth", "status"]);
if (gh.ok) {
  line("ok", "GitHub CLI", "authenticated");
} else {
  line("warn", "GitHub CLI", "not authenticated (optional — run `gh auth login` for PR/CI CLI commands)");
}

// 7. AWS CLI and live stack discovery
const awsVer = run("aws", ["--version"]);
if (!awsVer.ok) {
  line("warn", "AWS CLI", "not installed (install AWS CLI v2 to inspect live stacks or deploy manually)");
} else {
  const who = run("aws", ["sts", "get-caller-identity", "--profile", profile, "--output", "json"]);
  if (!who.ok) {
    line("warn", "AWS session", `profile "${profile}" not active — run \`aws login --remote --profile ${profile}\``);
  } else {
    let roleLabel = "authenticated";
    try {
      const parsed = JSON.parse(who.out);
      const arn = String(parsed.Arn ?? "");
      const role = arn.split("/")[1] || arn.split(":").pop();
      if (role) roleLabel = `authenticated (${role})`;
    } catch {
      // Keep default label
    }
    const profileRegion = run("aws", ["configure", "get", "region", "--profile", profile]);
    const resolvedRegion = explicitRegion || (profileRegion.ok ? profileRegion.out : "");
    const regionArgs = resolvedRegion ? ["--region", resolvedRegion] : [];
    line("ok", "AWS session", `profile "${profile}" ${roleLabel}${resolvedRegion ? ` in ${resolvedRegion}` : ""}`);

    const stack = run("aws", [
      "cloudformation",
      "describe-stacks",
      "--profile",
      profile,
      ...regionArgs,
      "--stack-name",
      STACK,
      "--query",
      "Stacks[0].Outputs[?OutputKey=='PublicOrigin'].OutputValue | [0]",
      "--output",
      "text",
    ]);
    if (stack.ok && stack.out && stack.out !== "None") {
      line("ok", "Live studio", `${stack.out} (local only — never commit or paste into public PRs/issues)`);
      line("ok", "MCP endpoint", `${stack.out}/mcp`);
    } else {
      line("warn", "Live studio", `could not read ${STACK} PublicOrigin output — try \`npm run doctor -- --profile ${profile} --region <region>\``);
    }
  }
}

console.log("");
if (hardFailures > 0) {
  console.log(`Doctor finished with ${hardFailures} required item(s) missing.`);
  process.exit(1);
}
console.log("Doctor passed. Next: run `npm run check` and read `docs/onboarding.md`.");
