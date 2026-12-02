import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { assertGatewayAuthForBind, effectiveBindAddress, isLoopbackBind, parseDotenv } from "./gateway-policy.mjs";
import { hostPath, isAutoComputeEnv, resolveComputeMode } from "./paths.mjs";
import {
  assertBackendAllowed,
  assertCpuAllowsProfile,
  assertCpuAllowsService,
  assertGpuPreflight,
  assertProfilesShareGpuSafely,
  assertSmokeRunAllowed,
  gatewayModelsUrl,
  gatewayProbeTargets,
  gpuSwitchPlan,
  inferActiveEngine,
  isBuildableService,
  modelsRefreshProfiles,
  parseGatewayModelIds,
  parseProfileCommand,
  readinessAction,
  smokeMatrix
} from "./stack-policy.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const modelsScript = fileURLToPath(new URL("./models.mjs", import.meta.url));
const readJson = (name) => JSON.parse(readFileSync(new URL(`../config/${name}`, import.meta.url), "utf8"));
const repos = readJson("repos.json");
const storage = readJson("storage.json");
const stack = readJson("stack.json");
const gpuExclusive = stack.gpuExclusive;
const windows = process.platform === "win32";
const computeAuto = isAutoComputeEnv();
const computeMode = resolveComputeMode();
const computeModeLabel = `${computeMode}${computeAuto ? " (auto)" : ""}`;
const repoPath = (name) => {
  const item = repos.repositories.find((repo) => repo.name === name);
  if (!item) throw new Error(`Unknown repository: ${name}`);
  return hostPath(item);
};
const composeEnv = {
  ...process.env,
  GAIC_COMPUTE: computeMode,
  HUB_CONTEXT: root,
  LOCALAI_CONTEXT: repoPath("LocalAI-Prt"),
  PRIVATE_GPT_CONTEXT: repoPath("private-gpt-tm"),
  STABLE_DIFFUSION_CONTEXT: repoPath("stable-diffusion-ui"),
  COMFY_CONTEXT: repoPath("ComfyUI"),
  COMFY_FRONTEND_CONTEXT: repoPath("ComfyUI_frontend"),
  MODEL_ROOT: hostPath(storage.roots.models),
  HF_CACHE_ROOT: hostPath(storage.roots.huggingFaceCache),
  TORCH_CACHE_ROOT: hostPath(storage.roots.torchCache),
  COMFY_TEMP_ROOT: hostPath(storage.roots.comfyTemp),
  MEDIA_ROOT: hostPath(storage.roots.media),
  DOCUMENT_ROOT: hostPath(storage.roots.documents),
  RUNTIME_ROOT: hostPath(storage.roots.runtime),
  SHARED_OBJECT_ROOT: hostPath(storage.roots.sharedObjects),
  TENSOR_ROOT: hostPath(storage.roots.tensors),
  PLUGIN_ROOT: hostPath(storage.roots.plugins),
  TOOL_ROOT: hostPath(storage.roots.tools)
};
if (computeMode === "cpu" && !process.env.LOCALAI_IMAGE) {
  composeEnv.LOCALAI_IMAGE = "localai/localai:v4.8.0";
}
function run(program, args, { capture = false, env = composeEnv, exitOnFailure = true } = {}) {
  const result = spawnSync(program, args, { cwd: root, env, encoding: "utf8", stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit" });
  if (capture) return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() || result.error?.message || "no output" };
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (!exitOnFailure) throw new Error(`${program} exited with ${result.status ?? 1}`);
    process.exit(result.status ?? 1);
  }
}
const base = ["compose", "--project-name", stack.projectName, "--file", "compose.yaml"];
if (computeMode === "cpu") base.push("--file", "compose.cpu.yaml");
const compose = (args, options) => run("docker", [...base, ...args], options);
const allProfiles = stack.profiles.flatMap((profile) => ["--profile", profile]);
const gpuServices = gpuExclusive.services;
const gpuExclusiveEnabled = () => process.env.GAIC_GPU_EXCLUSIVE !== "false";

function runningServices() {
  const result = run("docker", [...base, ...allProfiles, "ps", "--status", "running", "--format", "{{.Service}}"], { capture: true });
  if (!result.ok || !result.output) return [];
  return [...new Set(result.output.split("\n").map((line) => line.trim()).filter(Boolean))];
}

function runningGpuServices() {
  return runningServices().filter((service) => gpuServices.includes(service));
}

function checkProfileReady(profile) {
  const result = spawnSync(process.execPath, [modelsScript, "ready", profile], {
    cwd: root,
    env: process.env,
    encoding: "utf8"
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return { ok: result.status === 0, output };
}

function enforceProfileReady(profile, flags) {
  const report = checkProfileReady(profile);
  const action = readinessAction({
    missingRequired: !report.ok,
    requireReady: flags.has("require-ready"),
    skipReady: flags.has("skip-ready")
  });
  if (action === "continue") return;
  const missingLines = report.output
    .split("\n")
    .filter((line) => line.includes("[required/missing]"))
    .join("\n");
  const detail = missingLines || report.output || "required artifacts missing";
  if (action === "warn") {
    console.warn(`WARN  Profile "${profile}" is not ready:\n${detail}\n  Fix with downloads/sync/links, or pass --require-ready to fail, --skip-ready to silence.`);
    return;
  }
  throw new Error(
    `Profile "${profile}" is not ready (required artifacts missing). Run \`npm run models -- ready ${profile}\`, or pass --skip-ready to override.`
  );
}

function softDoctorReadyChecks() {
  console.log("\nProfile artifact readiness (soft):");
  for (const profile of stack.profiles) {
    if (computeMode === "cpu" && (profile === "media" || profile === "comfy")) {
      console.log(`SKIP  ${profile}: NVIDIA-only under GAIC_COMPUTE=cpu`);
      continue;
    }
    const report = checkProfileReady(profile);
    if (report.ok) {
      console.log(`OK    ${profile}: required artifacts present`);
      continue;
    }
    const missing = report.output
      .split("\n")
      .filter((line) => line.includes("[required/missing]"))
      .map((line) => line.trim())
      .join("; ");
    console.warn(`WARN  ${profile}: ${missing || "required artifacts missing"} (run npm run models -- ready ${profile})`);
  }
}
function physicalCoreCount() {
  if (windows) {
    const result = run("powershell.exe", ["-NoProfile", "-Command", "(Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfCores -Sum).Sum"], { capture: true, env: process.env });
    const cores = Number.parseInt(result.output, 10);
    if (Number.isFinite(cores) && cores > 0) return cores;
  } else {
    const result = run("bash", ["-lc", "lscpu -p=CORE,ONLINE 2>/dev/null | awk -F, '$2==\"yes\" {print $1}' | sort -u | wc -l"], { capture: true, env: process.env });
    const cores = Number.parseInt(result.output, 10);
    if (Number.isFinite(cores) && cores > 0) return cores;
  }
  const logical = os.cpus()?.length ?? 0;
  return logical > 0 ? logical : null;
}

function suggestedLocalAiThreads() {
  const cores = physicalCoreCount();
  if (!cores) return null;
  return Math.max(1, cores - 4);
}

function installLocalAiBackend(backend) {
  assertBackendAllowed(computeMode, backend);
  if (!/^[a-z0-9@._-]+$/i.test(backend)) throw new Error("Invalid backend identifier");
  const directory = backend.split("@").at(-1);
  const running = run("docker", [...base, "--profile", "inference", "ps", "--status", "running", "--quiet", "localai"], { capture: true });
  if (!running.ok || !running.output) throw new Error("LocalAI is not running. Run `npm run stack -- up inference` first.");
  const installed = run("docker", [...base, "--profile", "inference", "exec", "-T", "localai", "test", "-x", `/backends/${directory}/run.sh`], { capture: true });
  if (installed.ok) {
    console.log(`Already installed: ${backend}`);
    return;
  }
  compose(["--profile", "inference", "exec", "-T", "localai", "/local-ai", "backends", "install", backend]);
  compose(["--profile", "inference", "up", "--detach", "--force-recreate", "--wait", "--wait-timeout", "300", "localai"]);
}

function gatewayAuthPath() {
  return path.join(hostPath(storage.roots.runtime), "caddy", "gateway-auth.caddy");
}

// Compose also reads the project .env, so the guard must see the same value.
function bindAddressForCompose() {
  const dotenvPath = path.join(root, ".env");
  const dotenv = existsSync(dotenvPath) ? parseDotenv(readFileSync(dotenvPath, "utf8")) : {};
  return effectiveBindAddress(process.env, dotenv);
}

function enforceGatewayAuthPolicy() {
  const bindAddress = bindAddressForCompose();
  const authPath = gatewayAuthPath();
  const authSnippetText = existsSync(authPath) ? readFileSync(authPath, "utf8") : "";
  assertGatewayAuthForBind({ bindAddress, authSnippetText });
  if (!isLoopbackBind(bindAddress)) {
    console.log(`Gateway bind ${bindAddress}: basic_auth snippet OK at ${authPath}`);
  }
}

function printSmokeChecklist() {
  console.log(`Compute mode: ${computeModeLabel}`);
  console.log("Local smoke matrix (does not start or stop services):\n");
  for (const item of smokeMatrix(process.env)) {
    console.log(`${item.step}. npm run stack -- switch ${item.profile}`);
    console.log(`   expect GPU: ${item.expectGpu.join(", ")}`);
    console.log(`   probe: ${item.gateway} — ${item.note}`);
  }
  console.log("\nAfter each switch: npm run stack -- resources");
  console.log("Optional readiness: npm run models -- ready PROFILE");
  console.log("Optional live probes: npm run stack -- smoke --probe");
  console.log("Workstation run (NVIDIA only, not CI): npm run stack -- smoke --run");
}

function switchProfile(profile, { dryRun = false, allowShare = false, flags = new Set(), throwOnFailure = false } = {}) {
  const composeOptions = { exitOnFailure: !throwOnFailure };
  if (!stack.profiles.includes(profile)) throw new Error(`Unknown profile: ${profile}`);
  assertCpuAllowsProfile(computeMode, profile);
  const runningGpu = runningGpuServices();
  const { toStop, toKeep, warnStaleGpu } = gpuSwitchPlan(computeMode, gpuExclusive, profile, runningGpu);
  if (warnStaleGpu) {
    console.warn(
      `WARN  GPU-labeled services still running under CPU mode (${runningGpu.join(", ")}). ` +
        "They may retain VRAM from a prior nvidia session. Prefer `npm run stack -- down` or pin GAIC_COMPUTE=nvidia before switching."
    );
  }
  console.log(`Switch plan for profile "${profile}" (compute=${computeMode}):`);
  console.log(`  stop GPU services: ${toStop.length ? toStop.join(", ") : "none"}`);
  console.log(`  keep/start GPU services: ${toKeep.length ? toKeep.join(", ") : "none"}`);
  if (dryRun) return;
  enforceGatewayAuthPolicy();
  enforceProfileReady(profile, flags);
  if (toStop.length) compose(["stop", ...toStop], composeOptions);
  assertGpuPreflight(gpuExclusive, computeMode, profile, runningGpuServices(), {
    allowShare,
    gpuExclusiveEnabled: gpuExclusiveEnabled()
  });
  compose([...["--profile", profile], "up", "--detach", "--wait", "--wait-timeout", "300"], composeOptions);
  printModelsRefreshHint(profile);
}

function runSmokeMatrix() {
  assertSmokeRunAllowed(computeMode);
  const docker = run("docker", ["version"], { capture: true, env: process.env });
  if (!docker.ok) throw new Error(`Docker is required for smoke --run: ${docker.output}`);
  console.log("Running workstation smoke matrix (starts/stops profiles; not for CI).\n");
  let failures = 0;
  for (const item of smokeMatrix(process.env)) {
    console.log(`\n=== Smoke step ${item.step}: ${item.profile} ===`);
    try {
      switchProfile(item.profile, { throwOnFailure: true });
    } catch (error) {
      console.error(`FAIL  switch ${item.profile}: ${error.message}`);
      failures++;
      continue;
    }
    const activeGpu = runningGpuServices();
    const unexpected = activeGpu.filter((service) => !item.expectGpu.includes(service));
    const missing = item.expectGpu.filter((service) => !activeGpu.includes(service));
    if (unexpected.length || missing.length || activeGpu.length !== item.expectGpu.length) {
      console.error(`FAIL  GPU services: got [${activeGpu.join(", ") || "none"}], expected [${item.expectGpu.join(", ")}]`);
      failures++;
    } else {
      console.log(`OK    GPU services: ${activeGpu.join(", ")}`);
    }
    const probe = run(
      "curl",
      ["-kfsS", "-o", "/dev/null", "-w", "%{http_code}", "--connect-timeout", "3", "--max-time", "15", item.gateway],
      { capture: true, env: process.env }
    );
    const code = probe.output.trim();
    if (probe.ok && /^[23]\d\d$/.test(code)) console.log(`OK    ${item.gateway} -> ${code}`);
    else {
      console.error(`FAIL  ${item.gateway} -> ${code || probe.output}`);
      failures++;
    }
  }
  if (failures) {
    process.exitCode = 1;
    console.error(`\nSmoke matrix finished with ${failures} failure(s).`);
  } else {
    console.log("\nSmoke matrix passed.");
  }
}

const modelsRefreshHint =
  "Tip: run `npm run stack -- models-refresh` before pointing clients at /v1/models.";

function printModelsRefreshHint(profile) {
  if (modelsRefreshProfiles.has(profile)) console.log(`\n${modelsRefreshHint}`);
}

function refreshModelsCatalog() {
  const url = gatewayModelsUrl(process.env);
  const running = new Set(runningServices());
  const runningLocalai = running.has("localai");
  const runningOllama = running.has("ollama");
  const result = run(
    "curl",
    ["-kfsS", "-w", "\n__HTTP_STATUS__:%{http_code}", "--connect-timeout", "3", "--max-time", "15", url],
    { capture: true, env: process.env }
  );
  const marker = "\n__HTTP_STATUS__:";
  const markerIndex = result.output.lastIndexOf(marker);
  const body = markerIndex >= 0 ? result.output.slice(0, markerIndex) : result.output;
  const status = markerIndex >= 0 ? result.output.slice(markerIndex + marker.length).trim() : "";
  const httpOk = result.ok && /^200$/.test(status);
  const engine = inferActiveEngine({ runningLocalai, runningOllama, httpOk });
  console.log(`Gateway: ${url}`);
  console.log(`HTTP status: ${status || "unavailable"}`);
  console.log(`Active engine: ${engine}`);
  if (!httpOk) {
    if (!result.ok) console.error(result.output || "Gateway request failed");
    process.exitCode = 1;
    return;
  }
  if (engine === "none") {
    console.error("Gateway responded but no inference engine container is running.");
    process.exitCode = 1;
    return;
  }
  try {
    const modelIds = parseGatewayModelIds(body);
    if (modelIds.length) {
      console.log("Models:");
      for (const id of modelIds) console.log(`  ${id}`);
    } else {
      console.log("Models: (none listed)");
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

function probeGateways() {
  const running = new Set(runningServices());
  let failures = 0;
  console.log("\nGateway probes (already-running services only):\n");
  for (const target of gatewayProbeTargets(process.env)) {
    const active = running.has(target.service);
    if (!active) {
      console.log(`SKIP  ${target.url} (${target.service} not running)`);
      continue;
    }
    const result = run(
      "curl",
      ["-kfsS", "-o", "/dev/null", "-w", "%{http_code}", "--connect-timeout", "3", "--max-time", "10", target.url],
      { capture: true, env: process.env }
    );
    const code = result.output.trim();
    const ok = result.ok && /^[23]\d\d$/.test(code);
    console.log(`${ok ? "OK" : "FAIL"}  ${target.url} -> ${code || result.output}`);
    if (!ok) failures++;
  }
  if (failures) process.exitCode = 1;
}

const command = process.argv[2] ?? "status";

if (command === "doctor") {
  const hfCheck = windows ? ["wsl.exe", ["-e", "bash", "-lc", "hf version"]] : ["hf", ["version"]];
  const checks = [
    ["Node.js", process.execPath, ["--version"]],
    ["Docker client/server", "docker", ["version", "--format", "client={{.Client.Version}} server={{.Server.Version}}"]],
    ["Docker Compose", "docker", ["compose", "version"]],
    ["NVIDIA GPU", "nvidia-smi", ["--query-gpu=name,driver_version,memory.total,memory.free,compute_cap", "--format=csv,noheader"]],
    ["Hugging Face CLI", ...hfCheck]
  ];
  let failures = 0;
  console.log(`Compute mode: ${computeModeLabel}`);
  for (const [label, program, args] of checks) {
    const result = run(program, args, { capture: true, env: process.env });
    const softGpu = label === "NVIDIA GPU" && computeMode === "cpu";
    if (softGpu && !result.ok) {
      console.log(`WARN  ${label}: ${result.output} (optional in CPU mode)`);
      continue;
    }
    console.log(`${result.ok ? "OK" : "MISSING"}  ${label}: ${result.output}`);
    if (!result.ok) failures++;
  }
  const cores = physicalCoreCount();
  const threads = suggestedLocalAiThreads();
  if (cores) console.log(`\nHost CPU: ${cores} physical cores${threads ? `; suggested LOCALAI_THREADS=${threads}` : ""}`);
  const activeGpu = runningGpuServices();
  if (activeGpu.length > 1) {
    console.warn(
      `\nWARN  Multiple GPU-labeled services running (${activeGpu.join(", ")}).` +
        (computeMode === "cpu"
          ? " Under CPU mode they may still hold VRAM from a prior nvidia session."
          : " On a single GPU, run one profile at a time.")
    );
  } else if (activeGpu.length === 1) {
    console.log(`\nGPU workload: ${activeGpu[0]}${computeMode === "cpu" ? " (CPU mode; may retain prior nvidia VRAM)" : ""}`);
  }
  console.log("\nConfigured paths:");
  for (const [name, entry] of Object.entries(storage.roots)) {
    const value = hostPath(entry);
    console.log(`${existsSync(value) ? "OK" : "MISSING"}  ${name}: ${value}`);
  }
  console.log("\nFork contexts:");
  for (const item of repos.repositories) {
    const value = hostPath(item);
    console.log(`${existsSync(value) ? "OK" : "MISSING"}  ${item.name}: ${value}`);
  }
  const bindAddress = bindAddressForCompose();
  const authPath = gatewayAuthPath();
  console.log("\nGateway exposure:");
  console.log(`Bind: ${bindAddress}${isLoopbackBind(bindAddress) ? " (loopback)" : " (non-loopback)"}`);
  console.log(`${existsSync(authPath) ? "OK" : "MISSING"}  auth snippet: ${authPath}`);
  try {
    enforceGatewayAuthPolicy();
    if (isLoopbackBind(bindAddress)) console.log("Auth: not required on loopback (empty snippet OK)");
  } catch (error) {
    console.warn(`WARN  ${error.message}`);
    failures++;
  }
  softDoctorReadyChecks();
  if (failures) {
    console.error("\nInstall missing tools before using the affected features. Run `npm run media -- init` to create storage paths.");
    process.exitCode = 1;
  }
} else if (command === "resources") {
  console.log(`Compute mode: ${computeModeLabel}`);
  const gpu = run("nvidia-smi", ["--query-gpu=index,name,memory.total,memory.used,memory.free,utilization.gpu,temperature.gpu,power.draw,power.limit,power.max_limit", "--format=csv,noheader"], { capture: true, env: process.env });
  console.log(gpu.ok ? `GPU\n${gpu.output}` : `GPU\nunavailable: ${gpu.output}`);
  if (gpu.ok) {
    const fields = gpu.output.split(",").map((part) => part.trim());
    const powerLimit = Number.parseFloat(fields[8]);
    const powerMax = Number.parseFloat(fields[9]);
    if (Number.isFinite(powerLimit) && Number.isFinite(powerMax) && Math.round(powerLimit) >= Math.round(powerMax)) {
      console.warn(`WARN  GPU power limit is uncapped (${fields[8]} = max). Preview a cap with \`npm run gpu:cap-power\`, then apply with \`npm run gpu:cap-power -- --apply\`.`);
    }
  }
  const activeGpu = runningGpuServices();
  console.log(`\nRunning GPU-labeled services: ${activeGpu.length ? activeGpu.join(", ") : "none"}`);
  if (activeGpu.length > 1) {
    console.warn(
      computeMode === "cpu"
        ? "WARN  More than one GPU-labeled service is running under CPU mode; they may retain VRAM from a prior nvidia session."
        : "WARN  More than one GPU service is running; expect VRAM contention on a single GPU."
    );
  }
  const services = run("docker", [...base, ...allProfiles, "ps", "--format", "table {{.Service}}\t{{.Status}}\t{{.Image}}"], { capture: true });
  if (services.ok && services.output) console.log(`\nCompose services\n${services.output}`);
  if (runningServices().includes("localai")) {
    const models = run("docker", [...base, "--profile", "inference", "exec", "-T", "localai", "curl", "-fsS", "http://127.0.0.1:8080/v1/models"], { capture: true });
    if (models.ok) console.log(`\nLocalAI models\n${models.output}`);
  }
  if (runningServices().includes("comfy-backend")) {
    const stats = run("docker", [...base, "--profile", "comfy", "exec", "-T", "comfy-backend", "curl", "-fsS", "http://127.0.0.1:8188/system_stats"], { capture: true });
    if (stats.ok) console.log(`\nComfyUI system_stats\n${stats.output}`);
  }
} else if (command === "smoke") {
  const probe = process.argv.includes("--probe");
  const runMatrix = process.argv.includes("--run");
  if (runMatrix) runSmokeMatrix();
  else {
    printSmokeChecklist();
    if (probe) probeGateways();
  }
} else if (command === "models-refresh") {
  refreshModelsCatalog();
} else if (command === "switch") {
  const { profile, flags } = parseProfileCommand(process.argv);
  if (!profile) throw new Error(`Choose a profile: ${stack.profiles.join(", ")}`);
  switchProfile(profile, {
    dryRun: flags.has("dry-run"),
    allowShare: flags.has("allow-gpu-share"),
    flags
  });
} else if (command === "config") {
  enforceGatewayAuthPolicy();
  compose([...allProfiles, "config"]);
} else if (command === "status" || command === "ps") compose([...allProfiles, "ps", "--all"]);
else if (command === "profiles") console.log(stack.profiles.join("\n"));
else if (command === "up") {
  const { profile, flags } = parseProfileCommand(process.argv);
  if (!profile) throw new Error(`Choose a profile: ${stack.profiles.join(", ")}, or all`);
  const profiles = profile === "all" ? stack.profiles : [profile];
  for (const item of profiles) if (!stack.profiles.includes(item)) throw new Error(`Unknown profile: ${item}`);
  enforceGatewayAuthPolicy();
  assertProfilesShareGpuSafely(gpuExclusive, computeMode, profiles, {
    allowShare: flags.has("allow-gpu-share"),
    gpuExclusiveEnabled: gpuExclusiveEnabled()
  });
  const runningGpu = runningGpuServices();
  for (const item of profiles) {
    assertGpuPreflight(gpuExclusive, computeMode, item, runningGpu, {
      allowShare: flags.has("allow-gpu-share"),
      gpuExclusiveEnabled: gpuExclusiveEnabled()
    });
    enforceProfileReady(item, flags);
  }
  compose([...profiles.flatMap((item) => ["--profile", item]), "up", "--detach", "--wait", "--wait-timeout", "300"]);
} else if (command === "build") {
  const service = process.argv[3];
  if (service) {
    const metadata = stack.services.find((item) => item.name === service);
    if (!metadata) throw new Error(`Unknown service: ${service}`);
    if (!isBuildableService(metadata)) {
      throw new Error(`Service "${service}" uses a registry image; use \`npm run stack -- pull\` instead of build.`);
    }
    assertCpuAllowsService(computeMode, service);
    assertCpuAllowsProfile(computeMode, metadata.profile);
    compose(["--profile", metadata.profile, "build", service]);
  } else {
    if (computeMode === "cpu") {
      throw new Error("Building all services includes NVIDIA-only media/comfy images. Build a single service, or set GAIC_COMPUTE=nvidia on a CUDA host.");
    }
    compose([...allProfiles, "build"]);
  }
} else if (command === "backend") {
  const backends = process.argv.slice(3);
  if (!backends.length) {
    if (computeMode === "cpu") {
      throw new Error(
        "No backend id given. On CPU hosts install audio backends explicitly, for example: npm run stack -- backend whisper && npm run stack -- backend piper"
      );
    }
    installLocalAiBackend("localai@cuda13-llama-cpp");
  } else {
    for (const backend of backends) installLocalAiBackend(backend);
  }
} else if (command === "pull") compose([...allProfiles, "pull", "--ignore-buildable"]);
else if (command === "logs") compose([...allProfiles, "logs", "--follow", "--tail", "200", ...process.argv.slice(3)]);
else if (command === "stop") compose([...allProfiles, "stop", ...process.argv.slice(3)]);
else if (command === "down") compose([...allProfiles, "down", "--remove-orphans"]);
else {
  console.error(
    "Usage: npm run stack -- <doctor|config|profiles|status|resources|models-refresh|smoke [--probe|--run]|switch PROFILE [--dry-run|--require-ready|--skip-ready]|up PROFILE [--allow-gpu-share|--require-ready|--skip-ready]|build [SERVICE]|backend [ID...]|pull|logs [SERVICE]|stop [SERVICE]|down>"
  );
  process.exitCode = 2;
}
