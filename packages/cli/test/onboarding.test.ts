import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const CLI_BIN = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const INSTALL_SCRIPT = join(REPO_ROOT, "scripts", "install.sh");
const PACK_SCRIPT = join(REPO_ROOT, "scripts", "pack-release.sh");

function runCli(args: string[], extraEnv?: Record<string, string | undefined>) {
  const env: NodeJS.ProcessEnv = { ...process.env };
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

test("onboarding: doctor detects binaries, non-executable files, pi/codex access=none warning, and hides secrets", () => {
  const tmp = mkdtempSync(join(tmpdir(), "sf-doctor-"));
  const fakeBinDir = join(tmp, "bin");
  const fakeHome = join(tmp, "sf-home");
  mkdirSync(fakeBinDir, { recursive: true });
  const fakeClaude = join(fakeBinDir, "claude");
  writeFileSync(fakeClaude, "#!/usr/bin/env sh\necho claude\n", "utf8");
  chmodSync(fakeClaude, 0o755);
  const nonExecCodex = join(fakeBinDir, "codex");
  writeFileSync(nonExecCodex, "#!/usr/bin/env sh\necho codex\n", "utf8");
  chmodSync(nonExecCodex, 0o644);

  const secret = "sk-super-secret-value-do-not-leak";
  try {
    const res = runCli(["doctor", "--cwd", tmp, "--json"], {
      SIMPLEFLOW_HOME: fakeHome,
      PATH: fakeBinDir,
      CLAUDE_BIN: undefined,
      CODEX_BIN: undefined,
      PI_BIN: undefined,
      ANTHROPIC_API_KEY: secret,
      OPENAI_API_KEY: undefined,
      GEMINI_API_KEY: undefined,
      DEEPSEEK_API_KEY: undefined,
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    assert.equal(res.stdout.includes(secret), false, "doctor must never echo secret values");
    const parsed = JSON.parse(res.stdout) as {
      ok: boolean;
      data: {
        presetsAvailable: boolean;
        cliProviders: Array<{ id: string; available: boolean; status: string; resolvedPath?: string }>;
        apiProviders: Array<{ id: string; configured: boolean }>;
        recommended: { codingProvider: string; decisionProvider: string };
      };
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.data.presetsAvailable, true);
    const claudeProbe = parsed.data.cliProviders.find((p) => p.id === "claude");
    assert.equal(claudeProbe?.available, true);
    assert.equal(claudeProbe?.status, "ok");
    assert.equal(claudeProbe?.resolvedPath, fakeClaude);
    const codexProbe = parsed.data.cliProviders.find((p) => p.id === "codex");
    assert.equal(codexProbe?.available, false);
    assert.equal(codexProbe?.status, "not_executable");
    assert.equal(codexProbe?.resolvedPath, nonExecCodex);
    const anthProbe = parsed.data.apiProviders.find((p) => p.id === "anthropic");
    assert.equal(anthProbe?.configured, true);
    assert.equal(parsed.data.recommended.codingProvider, "claude");
    assert.equal(parsed.data.recommended.decisionProvider, "anthropic");

    // pi-only without API key must NOT recommend pi as decisionProvider (pi rejects access=none)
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
      ANTHROPIC_API_KEY: undefined,
      OPENAI_API_KEY: undefined,
      GEMINI_API_KEY: undefined,
      DEEPSEEK_API_KEY: undefined,
    });
    assert.equal(piRes.status, 0);
    const piParsed = JSON.parse(piRes.stdout) as {
      data: { recommended: { codingProvider: string; decisionProvider: string; warnings: string[] } };
    };
    assert.equal(piParsed.data.recommended.codingProvider, "pi");
    assert.equal(piParsed.data.recommended.decisionProvider, "mock");
    assert.ok(piParsed.data.recommended.warnings.some((w) => w.includes("access=none")));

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
    // Seed a custom provider in global config
    writeFileSync(
      join(fakeHome, "config.yaml"),
      [
        "defaultCodingProvider: mock",
        "defaultDecisionProvider: mock",
        "providers:",
        "  my-custom-api:",
        "    tier: api",
        "    kind: openai",
        "    model: custom-model",
        "    apiKeyEnv: CUSTOM_API_KEY",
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
      ["init", "--global", "--provider", "codex", "--decision-provider", "my-custom-api", "--force", "--json"],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(forced.status, 0, forced.stderr || forced.stdout);
    const forcedEnv = JSON.parse(forced.stdout) as {
      ok: boolean;
      data: { preservedProviders: string[]; config: { defaultDecisionProvider: string } };
    };
    assert.equal(forcedEnv.ok, true);
    assert.deepEqual(forcedEnv.data.preservedProviders, ["my-custom-api"]);
    assert.equal(forcedEnv.data.config.defaultDecisionProvider, "my-custom-api");
    const yamlContent = readFileSync(join(fakeHome, "config.yaml"), "utf8");
    assert.match(yamlContent, /my-custom-api:/);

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
    assert.equal(installJson.data.materializedExamples.length, 5);
    assert.equal(existsSync(join(installJson.data.destDir, "references", "workflow-design.md")), true);
    assert.equal(existsSync(join(installJson.data.destDir, "examples", "issue-to-delivery.sf")), true);
    assert.equal(existsSync(join(installJson.data.destDir, "examples", "investigate-decide-gate.sf")), true);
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

    const listRes = runCli(["list", "lenses", "--cwd", tmp, "--json"], { SIMPLEFLOW_HOME: fakeHome });
    assert.equal(listRes.status, 0, listRes.stderr || listRes.stdout);
    const listJson = JSON.parse(listRes.stdout) as {
      ok: boolean;
      data: { lenses: Array<{ id: string; description: string; i18n?: Record<string, { name?: string }> }> };
    };
    assert.equal(listJson.ok, true);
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
    assert.match(exportJson.data.prompt, /NO_OP/);

    const dryRes = runCli(
      ["run", "--flow", "issue-to-delivery", "--cwd", tmp, "--dry-run", "--input-json", '{"task":"X","unused_flag":1}'],
      { SIMPLEFLOW_HOME: fakeHome }
    );
    assert.equal(dryRes.status, 0, dryRes.stderr || dryRes.stdout);
    assert.match(dryRes.stdout, /Read,Glob,Grep only \(no Bash\/MCP\)/);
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
