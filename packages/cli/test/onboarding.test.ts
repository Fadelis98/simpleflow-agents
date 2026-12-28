import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

const CLI_BIN = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const INSTALL_SCRIPT = join(REPO_ROOT, "scripts", "install.sh");
const PACK_SCRIPT = join(REPO_ROOT, "scripts", "pack-release.sh");

let defaultOnboardingHome: string;
before(() => {
  defaultOnboardingHome = mkdtempSync(join(tmpdir(), "sf-onboard-home-"));
});
after(() => {
  rmSync(defaultOnboardingHome, { recursive: true, force: true });
});

function runCli(args: string[], extraEnv?: Record<string, string | undefined>) {
  const env: NodeJS.ProcessEnv = { ...process.env, SIMPLEFLOW_HOME: defaultOnboardingHome };
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: "utf8",
    env,
  });
}

test("onboarding: doctor detects CLI binaries (including agy), non-executable files, and pi-only defaults", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-doctor-"));
  const fakeBinDir = join(tmp, "bin");
  const fakeHome = join(tmp, "sf-home");
  mkdirSync(fakeBinDir, { recursive: true });
  const fakeClaude = join(fakeBinDir, "claude");
  writeFileSync(fakeClaude, "#!/usr/bin/env sh\necho claude\n", "utf8");
  chmodSync(fakeClaude, 0o755);
  const fakeAgy = join(fakeBinDir, "agy");
  writeFileSync(fakeAgy, "#!/usr/bin/env sh\necho agy\n", "utf8");
  chmodSync(fakeAgy, 0o755);
  const fakeDsh = join(fakeBinDir, "dsh");
  writeFileSync(fakeDsh, "#!/usr/bin/env sh\necho dsh\n", "utf8");
  chmodSync(fakeDsh, 0o755);
  const fakeQwen = join(fakeBinDir, "qwen");
  writeFileSync(fakeQwen, "#!/usr/bin/env sh\necho qwen\n", "utf8");
  chmodSync(fakeQwen, 0o755);
  const nonExecCodex = join(fakeBinDir, "codex");
  writeFileSync(nonExecCodex, "#!/usr/bin/env sh\necho codex\n", "utf8");
  chmodSync(nonExecCodex, 0o644);

  try {
    const res = runCli(["doctor", "--cwd", tmp, "--json"], {
      SIMPLEFLOW_HOME: fakeHome,
      PATH: fakeBinDir,
      CLAUDE_BIN: undefined,
      CODEX_BIN: undefined,
      PI_BIN: undefined,
      AGY_BIN: undefined,
      DSH_BIN: undefined,
      QWEN_BIN: undefined,
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const parsed = JSON.parse(res.stdout) as {
      ok: boolean;
      data: {
        presetsAvailable: boolean;
        cliProviders: Array<{ id: string; bin: string; available: boolean; status: string; resolvedPath?: string }>;
        recommended: { codingProvider: string; decisionProvider: string };
      };
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.data.presetsAvailable, true);
    const claudeProbe = parsed.data.cliProviders.find((p) => p.id === "claude");
    assert.equal(claudeProbe?.available, true);
    assert.equal(claudeProbe?.status, "ok");
    assert.equal(claudeProbe?.resolvedPath, fakeClaude);
    const agyProbe = parsed.data.cliProviders.find((p) => p.id === "antigravity");
    assert.equal(agyProbe?.bin, "agy");
    assert.equal(agyProbe?.available, true);
    assert.equal(agyProbe?.resolvedPath, fakeAgy);
    const dshProbe = parsed.data.cliProviders.find((p) => p.id === "dsh");
    assert.equal(dshProbe?.bin, "dsh");
    assert.equal(dshProbe?.available, true);
    assert.equal(dshProbe?.resolvedPath, fakeDsh);
    const qwenProbe = parsed.data.cliProviders.find((p) => p.id === "qwen");
    assert.equal(qwenProbe?.bin, "qwen");
    assert.equal(qwenProbe?.available, true);
    assert.equal(qwenProbe?.resolvedPath, fakeQwen);
    const codexProbe = parsed.data.cliProviders.find((p) => p.id === "codex");
    assert.equal(codexProbe?.available, false);
    assert.equal(codexProbe?.status, "not_executable");
    assert.equal(codexProbe?.resolvedPath, nonExecCodex);
    assert.equal(parsed.data.recommended.codingProvider, "claude");
    assert.equal(parsed.data.recommended.decisionProvider, "claude");

    // pi-only recommends pi for both coding and decision (pi supports access=none via --no-tools)
    const piOnlyBin = join(tmp, "bin-pi");
    mkdirSync(piOnlyBin, { recursive: true });
    const fakePi = join(piOnlyBin, "pi");
    writeFileSync(fakePi, "#!/usr/bin/env sh\necho pi\n", "utf8");
    chmodSync(fakePi, 0o755);
    const piRes = runCli(["doctor", "--cwd", tmp, "--json"], {
      SIMPLEFLOW_HOME: fakeHome,
      PATH: piOnlyBin,
      CLAUDE_BIN: undefined,
      CODEX_BIN: undefined,
      PI_BIN: undefined,
      AGY_BIN: undefined,
      DSH_BIN: undefined,
      QWEN_BIN: undefined,
    });
    assert.equal(piRes.status, 0);
    const piParsed = JSON.parse(piRes.stdout) as {
      data: { recommended: { codingProvider: string; decisionProvider: string; warnings: string[] } };
    };
    assert.equal(piParsed.data.recommended.codingProvider, "pi");
    assert.equal(piParsed.data.recommended.decisionProvider, "pi");

    // Missing presets via invalid SIMPLEFLOW_PRESETS_DIR causes exit 1
    const badPresets = runCli(["doctor", "--cwd", tmp, "--json"], {
      SIMPLEFLOW_HOME: fakeHome,
      SIMPLEFLOW_PRESETS_DIR: join(tmp, "nonexistent-presets"),
    });
    assert.equal(badPresets.status, 1);
    const badParsed = JSON.parse(badPresets.stdout) as { ok: boolean; data: { presetsAvailable: boolean } };
    assert.equal(badParsed.ok, false);
    assert.equal(badParsed.data.presetsAvailable, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("onboarding: init preserves custom providers on --force and respects commented .gitignore lines", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-init-"));
  const fakeHome = join(tmp, "sf-home");
  const repoDir = join(tmp, "repo");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(fakeHome, { recursive: true });
  try {
    // Seed a custom CLI provider in global config
    writeFileSync(
      join(fakeHome, "config.yaml"),
      [
        "defaultCodingProvider: mock",
        "defaultDecisionProvider: mock",
        "providers:",
        "  my-custom-cli:",
        "    tier: cli",
        "    kind: claude",
        "    model: custom-model",
        "",
      ].join("\n"),
      "utf8"
    );

    // Refuses overwrite without --force
    const blocked = runCli(["init", "--global", "--provider", "codex", "--json"], {
      SIMPLEFLOW_HOME: fakeHome,
    });
    assert.equal(blocked.status, 1);
    const blockedEnv = JSON.parse(blocked.stdout) as { ok: boolean; error: string };
    assert.equal(blockedEnv.ok, false);
    assert.match(blockedEnv.error, /already exists/);

    // --force updates defaults, accepts custom provider name, and preserves existing providers
    const forced = runCli(
      ["init", "--global", "--provider", "codex", "--decision-provider", "my-custom-cli", "--force", "--json"],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(forced.status, 0, forced.stderr || forced.stdout);
    const forcedEnv = JSON.parse(forced.stdout) as {
      ok: boolean;
      data: { preservedProviders: string[]; config: { defaultDecisionProvider: string } };
    };
    assert.equal(forcedEnv.ok, true);
    assert.deepEqual(forcedEnv.data.preservedProviders, ["my-custom-cli"]);
    assert.equal(forcedEnv.data.config.defaultDecisionProvider, "my-custom-cli");
    const yamlContent = readFileSync(join(fakeHome, "config.yaml"), "utf8");
    assert.match(yamlContent, /my-custom-cli:/);

    // Commented .gitignore entry should still trigger hint
    writeFileSync(join(repoDir, ".gitignore"), "# .simpleflow/\nnode_modules/\n", "utf8");
    const proj = runCli(["init", "--project", "--cwd", repoDir, "--provider", "mock", "--json"], {
      SIMPLEFLOW_HOME: fakeHome,
    });
    assert.equal(proj.status, 0, proj.stderr || proj.stdout);
    const projParsed = JSON.parse(proj.stdout) as { data: { hints: string[]; configPath: string } };
    assert.equal(projParsed.data.configPath, join(repoDir, ".simpleflow", "config.yaml"));
    assert.ok(projParsed.data.hints.some((h) => h.includes(".gitignore")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("onboarding: ui loopback guard, IPv6/port validation, and skill install work cleanly", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-ui-skill-"));
  try {
    // Default loopback dry-run succeeds
    const uiDry = runCli(["ui", "--cwd", tmp, "--port", "4399", "--dry-run", "--json"]);
    assert.equal(uiDry.status, 0, uiDry.stderr || uiDry.stdout);
    const uiJson = JSON.parse(uiDry.stdout) as {
      ok: boolean;
      data: { dryRun: boolean; url: string; serverEntry: string };
    };
    assert.equal(uiJson.ok, true);
    assert.equal(uiJson.data.url, "http://127.0.0.1:4399");
    assert.ok(existsSync(uiJson.data.serverEntry));

    // IPv6 loopback gets bracketed properly
    const ipv6Dry = runCli(["ui", "--cwd", tmp, "--host", "::1", "--port", "4399", "--dry-run", "--json"]);
    assert.equal(ipv6Dry.status, 0, ipv6Dry.stderr || ipv6Dry.stdout);
    const ipv6Json = JSON.parse(ipv6Dry.stdout) as { data: { url: string } };
    assert.equal(ipv6Json.data.url, "http://[::1]:4399");

    // Non-loopback host rejected without --allow-non-loopback
    const blockedHost = runCli(["ui", "--host", "0.0.0.0", "--dry-run", "--json"]);
    assert.equal(blockedHost.status, 1);
    const blockedEnv = JSON.parse(blockedHost.stdout) as { ok: boolean; error: string };
    assert.equal(blockedEnv.ok, false);
    assert.match(blockedEnv.error, /--allow-non-loopback/);

    // Non-loopback host allowed with explicit flag + loud warning
    const allowedHost = runCli([
      "ui",
      "--host",
      "0.0.0.0",
      "--allow-non-loopback",
      "--dry-run",
      "--json",
    ]);
    assert.equal(allowedHost.status, 0, allowedHost.stderr || allowedHost.stdout);
    const allowedEnv = JSON.parse(allowedHost.stdout) as {
      data: { warnings: string[]; browserUrl: string };
    };
    assert.ok(allowedEnv.data.warnings.some((w) => w.includes("SECURITY WARNING")));
    assert.equal(allowedEnv.data.browserUrl, "http://127.0.0.1:4310");

    // Strict port validation rejects trailing garbage and out-of-range
    assert.equal(runCli(["ui", "--port", "4310abc", "--dry-run", "--json"]).status, 1);
    assert.equal(runCli(["ui", "--port", "99999", "--dry-run", "--json"]).status, 1);
    assert.equal(runCli(["serve", "--cwd", tmp, "--dry-run", "--json"]).status, 0);

    // Skill path, print, and install
    const skillPath = runCli(["skill", "path", "--json"]);
    assert.equal(skillPath.status, 0);
    const pathData = JSON.parse(skillPath.stdout) as { data: { path: string } };
    assert.ok(existsSync(pathData.data.path));

    const installDestRoot = join(tmp, "custom-skills");
    const skillInstall = runCli([
      "skill",
      "install",
      "--target",
      "custom",
      "--dir",
      installDestRoot,
      "--json",
    ]);
    assert.equal(skillInstall.status, 0, skillInstall.stderr || skillInstall.stdout);
    assert.equal(existsSync(join(installDestRoot, "simpleflow-orchestrator", "SKILL.md")), true);
    assert.equal(
      runCli(["skill", "install", "--target", "custom", "--dir", installDestRoot, "--json"]).status,
      1
    );
    assert.equal(
      runCli(["skill", "install", "--target", "custom", "--dir", installDestRoot, "--force", "--json"]).status,
      0
    );

    // Native Antigravity target (and 'agy' alias): global -> ~/.gemini/config/skills/, project -> <cwd>/.agents/skills/
    const fakeUserHome = join(tmp, "user-home");
    mkdirSync(fakeUserHome, { recursive: true });
    const agyGlobal = runCli(["skill", "install", "--target", "antigravity", "--json"], {
      HOME: fakeUserHome,
      USERPROFILE: fakeUserHome,
    });
    assert.equal(agyGlobal.status, 0, agyGlobal.stderr || agyGlobal.stdout);
    const agyGlobalJson = JSON.parse(agyGlobal.stdout) as {
      ok: boolean;
      data: { target: string; scope: string; destDir: string; destPath: string };
    };
    assert.equal(agyGlobalJson.ok, true);
    assert.equal(agyGlobalJson.data.target, "antigravity");
    assert.equal(agyGlobalJson.data.scope, "global");
    assert.equal(
      agyGlobalJson.data.destDir,
      join(fakeUserHome, ".gemini", "config", "skills", "simpleflow-orchestrator")
    );
    assert.equal(existsSync(agyGlobalJson.data.destPath), true);

    const agyAliasDry = runCli(["skill", "install", "--target", "agy", "--dry-run", "--json"], {
      HOME: fakeUserHome,
      USERPROFILE: fakeUserHome,
    });
    assert.equal(agyAliasDry.status, 0, agyAliasDry.stderr || agyAliasDry.stdout);
    const agyAliasJson = JSON.parse(agyAliasDry.stdout) as {
      ok: boolean;
      data: { target: string; scope: string; destDir: string; alreadyExists: boolean };
    };
    assert.equal(agyAliasJson.ok, true);
    assert.equal(agyAliasJson.data.target, "antigravity");
    assert.equal(agyAliasJson.data.scope, "global");
    assert.equal(agyAliasJson.data.alreadyExists, true);
    assert.equal(
      agyAliasJson.data.destDir,
      join(fakeUserHome, ".gemini", "config", "skills", "simpleflow-orchestrator")
    );

    const agyProject = runCli(["skill", "install", "--target", "agy", "--project", "--cwd", tmp, "--json"], {
      HOME: fakeUserHome,
      USERPROFILE: fakeUserHome,
    });
    assert.equal(agyProject.status, 0, agyProject.stderr || agyProject.stdout);
    const agyProjectJson = JSON.parse(agyProject.stdout) as {
      ok: boolean;
      data: { target: string; scope: string; destDir: string; destPath: string };
    };
    assert.equal(agyProjectJson.ok, true);
    assert.equal(agyProjectJson.data.target, "antigravity");
    assert.equal(agyProjectJson.data.scope, "project");
    assert.equal(agyProjectJson.data.destDir, join(tmp, ".agents", "skills", "simpleflow-orchestrator"));
    assert.equal(existsSync(agyProjectJson.data.destPath), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("onboarding: starter presets validate cleanly and diff-review-gate runs end-to-end in mock mode", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-presets-"));
  const fakeHome = join(tmp, "sf-home");
  try {
    const val = runCli(["validate", "--cwd", tmp, "--json"], { SIMPLEFLOW_HOME: fakeHome });
    assert.equal(val.status, 0, val.stderr || val.stdout);
    const valJson = JSON.parse(val.stdout) as {
      ok: boolean;
      data: { flowCount: number; flowErrors: unknown[]; flowWarnings: unknown[] };
    };
    assert.equal(valJson.ok, true);
    assert.ok(valJson.data.flowCount >= 3);
    assert.equal(valJson.data.flowErrors.length, 0);
    assert.equal(valJson.data.flowWarnings.length, 0);

    const runRes = runCli(
      [
        "run",
        "--flow",
        "diff-review-gate",
        "--cwd",
        tmp,
        "--input-json",
        '{"task":"Verify read-only preset"}',
        "--quiet",
        "--json",
      ],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(runRes.status, 20, runRes.stderr || runRes.stdout);
    const started = JSON.parse(runRes.stdout) as { ok: boolean; runId: string; status: string };
    assert.equal(started.ok, true);
    assert.equal(started.status, "WAITING_HUMAN");

    const resumed = runCli(
      [
        "resume",
        started.runId,
        "--cwd",
        tmp,
        "--decision-json",
        '{"action":"approve","selectedItemIds":[]}',
        "--quiet",
        "--json",
      ],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(resumed.status, 0, resumed.stderr || resumed.stdout);
    const resEnv = JSON.parse(resumed.stdout) as { ok: boolean; status: string };
    assert.equal(resEnv.status, "COMPLETED");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("onboarding: scripts/install.sh handles marker-checked uninstall and pack-release.sh builds a relocatable bundle", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-install-pack-"));
  const binDir = join(tmp, "bin with space");
  const outDir = join(tmp, "release-out");
  const unpackDir = join(tmp, "unpacked");
  const fakeHome = join(tmp, "sf-home");
  mkdirSync(unpackDir, { recursive: true });
  const envWithNode = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}` };

  try {
    // 1. Foreign file guard on --uninstall
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, "simpleflow"), "#!/usr/bin/env sh\necho foreign\n", "utf8");
    const foreignUninstall = spawnSync("bash", [INSTALL_SCRIPT, "--uninstall", "--bin-dir", binDir], {
      encoding: "utf8",
      env: envWithNode,
    });
    assert.equal(foreignUninstall.status, 1, "uninstall must refuse to remove non-SimpleFlow binary");
    assert.equal(existsSync(join(binDir, "simpleflow")), true);

    // 2. Source install + shim execution + safe uninstall
    const installRes = spawnSync("bash", [INSTALL_SCRIPT, "--skip-build", "--bin-dir", binDir], {
      encoding: "utf8",
      env: envWithNode,
    });
    assert.equal(installRes.status, 0, installRes.stderr || installRes.stdout);
    const shimHelp = spawnSync(join(binDir, "simpleflow"), ["--help"], {
      encoding: "utf8",
      env: envWithNode,
    });
    assert.equal(shimHelp.status, 0, shimHelp.stderr || shimHelp.stdout);
    assert.match(shimHelp.stdout, /SimpleFlow CLI/);

    const cleanUninstall = spawnSync("bash", [INSTALL_SCRIPT, "--uninstall", "--bin-dir", binDir], {
      encoding: "utf8",
      env: envWithNode,
    });
    assert.equal(cleanUninstall.status, 0, cleanUninstall.stderr || cleanUninstall.stdout);
    assert.equal(existsSync(join(binDir, "simpleflow")), false);

    // 3. Relocatable release bundle packs, unpacks into isolated directory, and passes doctor + validate
    const packRes = spawnSync("bash", [PACK_SCRIPT, "--skip-build", "--out-dir", outDir], {
      encoding: "utf8",
      env: envWithNode,
    });
    assert.equal(packRes.status, 0, packRes.stderr || packRes.stdout);
    const pkgVersion = (JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { version: string }).version;
    const tarball = join(outDir, `simpleflow-v${pkgVersion}.tar.gz`);
    assert.equal(existsSync(tarball), true);
    assert.equal(existsSync(join(outDir, "SHA256SUMS.txt")), true);

    const untar = spawnSync("tar", ["-xzf", tarball, "-C", unpackDir], { encoding: "utf8" });
    assert.equal(untar.status, 0, untar.stderr || untar.stdout);

    const bundleRoot = join(unpackDir, `simpleflow-v${pkgVersion}`);
    const bundleDoctor = spawnSync(join(bundleRoot, "bin", "simpleflow"), ["doctor", "--cwd", unpackDir, "--json"], {
      encoding: "utf8",
      env: { ...envWithNode, SIMPLEFLOW_HOME: fakeHome, SIMPLEFLOW_ROOT: undefined },
    });
    assert.equal(bundleDoctor.status, 0, bundleDoctor.stderr || bundleDoctor.stdout);
    const docJson = JSON.parse(bundleDoctor.stdout) as {
      ok: boolean;
      data: { presetsDir: string; webDistAvailable: boolean; serverAvailable: boolean; skillAvailable: boolean };
    };
    assert.equal(docJson.ok, true);
    assert.ok(docJson.data.presetsDir.startsWith(bundleRoot), `expected relocatable presetsDir inside ${bundleRoot}, got ${docJson.data.presetsDir}`);
    assert.equal(docJson.data.webDistAvailable, true);
    assert.equal(docJson.data.serverAvailable, true);
    assert.equal(docJson.data.skillAvailable, true);

    const bundleValidate = spawnSync(join(bundleRoot, "bin", "simpleflow"), ["validate", "--cwd", unpackDir, "--json"], {
      encoding: "utf8",
      env: { ...envWithNode, SIMPLEFLOW_HOME: fakeHome, SIMPLEFLOW_ROOT: undefined },
    });
    assert.equal(bundleValidate.status, 0, bundleValidate.stderr || bundleValidate.stdout);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("onboarding: skill install copies references, supports on-demand/proactive modes & materializes examples; list/export lens & dry-run X-ray work", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-skill-examples-"));
  const fakeHome = join(tmp, "sf-home");
  const skillDestRoot = join(tmp, "custom-skills");
  try {
    const installRes = runCli(
      ["skill", "install", "--target", "custom", "--dir", skillDestRoot, "--json"],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(installRes.status, 0, installRes.stderr || installRes.stdout);
    const installJson = JSON.parse(installRes.stdout) as {
      ok: boolean;
      data: { mode: string; destDir: string; destPath: string; files: string[]; materializedExamples: string[] };
    };
    assert.equal(installJson.ok, true);
    assert.equal(installJson.data.mode, "on-demand");
    assert.ok(installJson.data.files.includes("SKILL.md"));
    assert.ok(installJson.data.files.some((f) => f.endsWith("workflow-design.md")));
    assert.equal(installJson.data.materializedExamples.length, 10);
    assert.equal(existsSync(join(installJson.data.destDir, "references", "workflow-design.md")), true);
    assert.equal(existsSync(join(installJson.data.destDir, "examples", "autonomous-deliver-converge.sf")), true);
    assert.equal(existsSync(join(installJson.data.destDir, "examples", "doc-design-review.sf")), true);
    assert.equal(existsSync(join(installJson.data.destDir, "examples", "investigate-decide-gate.sf")), true);
    assert.equal(existsSync(join(installJson.data.destDir, "examples", "pr-deep-review-with-elevation.sf")), true);
    assert.equal(existsSync(join(installJson.data.destDir, "examples", "implement-review-gate.sf")), false);
    assert.equal(existsSync(join(installJson.data.destDir, "examples", "issue-to-delivery.sf")), false);
    const onDemandText = readFileSync(installJson.data.destPath, "utf8");
    assert.doesNotMatch(onDemandText, /frontend agent/i);
    assert.match(onDemandText, /on demand/i);

    // Proactive mode install overwrites SKILL.md with proactive description + policy block
    const proactiveRes = runCli(
      ["skill", "install", "--target", "custom", "--dir", skillDestRoot, "--mode", "proactive", "--force", "--json"],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(proactiveRes.status, 0, proactiveRes.stderr || proactiveRes.stdout);
    const proactiveJson = JSON.parse(proactiveRes.stdout) as { ok: boolean; data: { mode: string; destPath: string } };
    assert.equal(proactiveJson.data.mode, "proactive");
    const proactiveText = readFileSync(proactiveJson.data.destPath, "utf8");
    assert.match(proactiveText, /Proactively orchestrate/);
    assert.match(proactiveText, /## Proactive Orchestration Policy/);

    const listFlowsRes = runCli(["list", "flows", "--cwd", tmp, "--json"], { SIMPLEFLOW_HOME: fakeHome });
    assert.equal(listFlowsRes.status, 0, listFlowsRes.stderr || listFlowsRes.stdout);
    const listFlowsJson = JSON.parse(listFlowsRes.stdout) as {
      ok: boolean;
      data: { flows: Array<{ id: string }> };
    };
    assert.equal(listFlowsJson.ok, true);
    assert.equal(listFlowsJson.data.flows.length, 10);

    const listRes = runCli(["list", "lenses", "--cwd", tmp, "--json"], { SIMPLEFLOW_HOME: fakeHome });
    assert.equal(listRes.status, 0, listRes.stderr || listRes.stdout);
    const listJson = JSON.parse(listRes.stdout) as {
      ok: boolean;
      data: { lenses: Array<{ id: string; description: string; i18n?: Record<string, { name?: string }> }> };
    };
    assert.equal(listJson.ok, true);
    assert.equal(listJson.data.lenses.length, 19);
    for (const newLensId of [
      "trust-boundary-and-restraint",
      "premise-and-overfitting-check",
      "evidence-and-provenance-honesty",
      "delta-closure-discipline",
      "observable-verification-and-negative-control",
      "rollout-cutover-and-reversibility",
      "reader-perspective-and-clean-room-docs",
      "runtime-perspective-and-wiring-audit",
      "architectural-elevation-and-anti-patch-stacking",
    ]) {
      const found = listJson.data.lenses.find((l) => l.id === newLensId);
      assert.ok(found && found.description.length > 0 && found.i18n?.["zh-CN"]?.name, `Missing or incomplete lens ${newLensId}`);
    }
    const absLens = listJson.data.lenses.find((l) => l.id === "abstraction-level-check");
    assert.ok(absLens && absLens.description.length > 0);
    assert.ok(absLens.i18n?.["zh-CN"]?.name);

    const exportLens = runCli(["export", "--lens", "abstraction-level-check", "--cwd", tmp, "--json"], {
      SIMPLEFLOW_HOME: fakeHome,
    });
    assert.equal(exportLens.status, 0, exportLens.stderr || exportLens.stdout);
    const exportJson = JSON.parse(exportLens.stdout) as {
      ok: boolean;
      data: { lensId: string; prompt: string; yaml: string };
    };
    assert.equal(exportJson.data.lensId, "abstraction-level-check");
    assert.match(exportJson.data.prompt, /no changes are needed/i);
    assert.doesNotMatch(exportJson.data.prompt, /\bNO_OP\b/);

    const exportDocsLens = runCli(
      ["export", "--lens", "reader-perspective-and-clean-room-docs", "--cwd", tmp, "--json"],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(exportDocsLens.status, 0, exportDocsLens.stderr || exportDocsLens.stdout);
    const exportDocsJson = JSON.parse(exportDocsLens.stdout) as {
      ok: boolean;
      data: { lensId: string; prompt: string; yaml: string };
    };
    assert.equal(exportDocsJson.data.lensId, "reader-perspective-and-clean-room-docs");
    assert.match(exportDocsJson.data.prompt, /zero-background external reader/i);
    assert.match(exportDocsJson.data.prompt, /clean-environment blind run/i);
    assert.match(exportDocsJson.data.prompt, /no changes are needed/i);

    const exportContractLens = runCli(
      ["export", "--lens", "contract-drift-and-boundary-check", "--cwd", tmp, "--json"],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(exportContractLens.status, 0, exportContractLens.stderr || exportContractLens.stdout);
    const exportContractJson = JSON.parse(exportContractLens.stdout) as {
      ok: boolean;
      data: { lensId: string; prompt: string };
    };
    assert.match(exportContractJson.data.prompt, /Outer-default shadowing/i);
    assert.match(exportContractJson.data.prompt, /Cross-flag \/ cross-mode feature conflicts/i);
    assert.match(exportContractJson.data.prompt, /effective_\*/i);

    const exportClosureLens = runCli(
      ["export", "--lens", "merge-closure-audit", "--cwd", tmp, "--json"],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(exportClosureLens.status, 0, exportClosureLens.stderr || exportClosureLens.stdout);
    const exportClosureJson = JSON.parse(exportClosureLens.stdout) as {
      ok: boolean;
      data: { lensId: string; prompt: string };
    };
    assert.match(exportClosureJson.data.prompt, /Orphan file\/symbol/i);
    assert.match(exportClosureJson.data.prompt, /internal leakage/i);

    const lintAllRes = runCli(["lint", "--all", "--cwd", tmp, "--json"], { SIMPLEFLOW_HOME: fakeHome });
    assert.equal(lintAllRes.status, 0, lintAllRes.stderr || lintAllRes.stdout);
    const lintAllJson = JSON.parse(lintAllRes.stdout) as {
      ok: boolean;
      data: { errorCount: number; warningCount: number };
    };
    assert.equal(lintAllJson.ok, true);
    assert.equal(lintAllJson.data.errorCount, 0);
    assert.equal(lintAllJson.data.warningCount, 0);

    const dryRes = runCli(
      ["run", "--flow", "investigate-decide-gate", "--cwd", tmp, "--dry-run", "--input-json", '{"task":"X","unused_flag":1}'],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(dryRes.status, 0, dryRes.stderr || dryRes.stdout);
    assert.match(dryRes.stdout, /Read,Glob,Grep,Bash \(strict MCP, best-effort readonly\)/);
    assert.match(dryRes.stdout, /\[WARN\]\[INPUT_KEY_UNUSED\]/);

    // Codex write node X-ray explicitly notes .git is read-only
    const codexDry = runCli(
      [
        "run",
        "--script",
        'flow codex-w\ncoding_provider codex\nnode impl agent access=write "Edit {{input.task}}"',
        "--cwd",
        tmp,
        "--dry-run",
      ],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(codexDry.status, 0, codexDry.stderr || codexDry.stdout);
    assert.match(codexDry.stdout, /\.git is read-only/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
