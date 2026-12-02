/** Pure stack/GPU policy helpers (no Docker side effects). */

export const nvidiaOnlyProfiles = new Set(["media", "comfy"]);
export const nvidiaOnlyServices = new Set(["stable-diffusion", "comfy-backend", "comfy-frontend"]);

export function isBuildableService(metadata) {
  return metadata?.buildable === true;
}

export function gpuServicesForProfile(gpuExclusive, profile) {
  const needed = new Set();
  for (const [service, profiles] of Object.entries(gpuExclusive.profilesByService ?? {})) {
    if (profiles.includes(profile)) needed.add(service);
  }
  return needed;
}

export function gpuConflictsForProfile(gpuExclusive, profile, runningGpuServices) {
  const needed = gpuServicesForProfile(gpuExclusive, profile);
  return runningGpuServices.filter((service) => !needed.has(service));
}

/**
 * Plan which GPU-labeled services to stop/keep for `stack -- switch`.
 * CPU mode preserves LocalAI+Ollama coexistence but still stops leftover
 * NVIDIA-only services that may hold VRAM from a prior nvidia session.
 * @returns {{ toStop: string[], toKeep: string[], warnStaleGpu: boolean }}
 */
export function gpuSwitchPlan(computeMode, gpuExclusive, profile, runningGpuServices) {
  if (computeMode === "cpu") {
    return {
      toStop: runningGpuServices.filter((service) => nvidiaOnlyServices.has(service)),
      toKeep: [],
      warnStaleGpu: runningGpuServices.length > 0
    };
  }
  return {
    toStop: gpuConflictsForProfile(gpuExclusive, profile, runningGpuServices),
    toKeep: [...gpuServicesForProfile(gpuExclusive, profile)],
    warnStaleGpu: false
  };
}

export function assertCpuAllowsProfile(computeMode, profile) {
  if (computeMode !== "cpu") return;
  if (nvidiaOnlyProfiles.has(profile)) {
    throw new Error(
      `Profile "${profile}" requires NVIDIA GPU images and is not supported when GAIC_COMPUTE=cpu. Use inference, rag, or ollama, or set GAIC_COMPUTE=nvidia on a CUDA host.`
    );
  }
}

export function assertCpuAllowsService(computeMode, service) {
  if (computeMode !== "cpu") return;
  if (nvidiaOnlyServices.has(service)) {
    throw new Error(
      `Service "${service}" requires NVIDIA GPU images and is not supported when GAIC_COMPUTE=cpu. Build/start it only with GAIC_COMPUTE=nvidia on a CUDA host.`
    );
  }
}

export function assertGpuPreflight(gpuExclusive, computeMode, profile, runningGpuServices, { allowShare = false, gpuExclusiveEnabled = true } = {}) {
  assertCpuAllowsProfile(computeMode, profile);
  if (computeMode === "cpu") return;
  if (!gpuExclusiveEnabled) return;
  const conflicts = gpuConflictsForProfile(gpuExclusive, profile, runningGpuServices);
  if (conflicts.length && !allowShare) {
    throw new Error(
      `GPU conflict for profile "${profile}": ${conflicts.join(", ")} already running. Stop them, run \`npm run stack -- switch ${profile}\`, or pass --allow-gpu-share.`
    );
  }
}

/**
 * One `up` request must not start more than one GPU-exclusive service itself
 * (for example `up all` on an idle host). Services that are already running
 * are checked separately by assertGpuPreflight.
 */
export function assertProfilesShareGpuSafely(gpuExclusive, computeMode, profiles, { allowShare = false, gpuExclusiveEnabled = true } = {}) {
  if (computeMode === "cpu" || !gpuExclusiveEnabled || allowShare) return;
  const needed = new Set();
  for (const profile of profiles) for (const service of gpuServicesForProfile(gpuExclusive, profile)) needed.add(service);
  if (needed.size > 1) {
    throw new Error(
      `GPU conflict: profiles ${profiles.join(", ")} would start ${[...needed].join(", ")} together on one GPU. Start one GPU profile at a time, or pass --allow-gpu-share.`
    );
  }
}

/**
 * Host-native Ollama competes with every Compose GPU-exclusive service.
 * Refuse when any are running unless share is explicitly allowed.
 */
export function assertHostOllamaGpuPreflight(runningGpuServices, { allowShare = false, gpuExclusiveEnabled = true } = {}) {
  if (!gpuExclusiveEnabled || allowShare) return;
  const running = [...new Set((runningGpuServices ?? []).filter(Boolean))];
  if (running.length === 0) return;
  throw new Error(
    `Host Ollama refused: Compose GPU service(s) already running (${running.join(", ")}). ` +
      `Stop them (\`npm run stack -- down\` or \`npm run stack -- switch ollama\` then stop ollama), or pass --allow-gpu-share.`
  );
}

export function parseProfileCommand(argv, startIndex = 3) {
  const flags = new Set();
  const positional = [];
  for (let index = startIndex; index < argv.length; index++) {
    const token = argv[index];
    if (
      token === "--dry-run" ||
      token === "--force" ||
      token === "--allow-gpu-share" ||
      token === "--require-ready" ||
      token === "--skip-ready"
    ) {
      flags.add(token.slice(2));
    } else positional.push(token);
  }
  return { profile: positional[0], flags };
}

/** Soft readiness: warn by default; hard-fail only when requireReady is set. */
export function readinessAction({ missingRequired, requireReady = false, skipReady = false }) {
  if (skipReady || !missingRequired) return "continue";
  if (requireReady) return "fail";
  return "warn";
}

/** CUDA backends require nvidia compute; whisper/piper may install on cpu. */
export function assertBackendAllowed(computeMode, backend) {
  const needsCuda = /cuda/i.test(backend);
  if (needsCuda && computeMode === "cpu") {
    throw new Error(
      "CUDA backend install is NVIDIA-only. With GAIC_COMPUTE=cpu, LocalAI uses the CPU image backends; set GAIC_COMPUTE=nvidia to install CUDA backends, or install whisper/piper without a cuda id."
    );
  }
}

export function assertSmokeRunAllowed(computeMode) {
  if (computeMode === "cpu") {
    throw new Error(
      "smoke --run requires GAIC_COMPUTE=nvidia on a GPU workstation. Use `npm run stack -- smoke` for the checklist only."
    );
  }
}

/** Build a gateway URL honoring GATEWAY_HOSTNAME and a per-port env override. */
export function gatewayBaseUrl(env, portVar, defaultPort) {
  const hostname = (env.GATEWAY_HOSTNAME ?? "localhost").trim() || "localhost";
  const port = (env[portVar] ?? String(defaultPort)).trim() || String(defaultPort);
  return `https://${hostname}:${port}`;
}

export function smokeMatrix(env = {}) {
  return [
    {
      step: 1,
      profile: "inference",
      expectGpu: ["localai"],
      gateway: gatewayBaseUrl(env, "LOCALAI_HTTPS_PORT", 8443),
      note: "only localai holds the GPU; chat API responds"
    },
    {
      step: 2,
      profile: "media",
      expectGpu: ["stable-diffusion"],
      gateway: gatewayBaseUrl(env, "STABLE_DIFFUSION_HTTPS_PORT", 8445),
      note: "LocalAI stops; Stable Diffusion loads"
    },
    {
      step: 3,
      profile: "rag",
      expectGpu: ["localai"],
      gateway: gatewayBaseUrl(env, "PRIVATE_GPT_HTTPS_PORT", 8444),
      note: "LocalAI and PrivateGPT run; ingestion uses CPU while chat/embed hit GPU via LocalAI"
    }
  ];
}

export function gatewayProbeTargets(env = {}) {
  return [
    { service: "localai", url: `${gatewayBaseUrl(env, "LOCALAI_HTTPS_PORT", 8443)}/`, profiles: ["inference", "rag"] },
    { service: "ollama", url: `${gatewayBaseUrl(env, "LOCALAI_HTTPS_PORT", 8443)}/v1/models`, profiles: ["ollama"] },
    { service: "private-gpt", url: `${gatewayBaseUrl(env, "PRIVATE_GPT_HTTPS_PORT", 8444)}/`, profiles: ["rag"] },
    { service: "stable-diffusion", url: `${gatewayBaseUrl(env, "STABLE_DIFFUSION_HTTPS_PORT", 8445)}/`, profiles: ["media"] },
    { service: "comfy-frontend", url: `${gatewayBaseUrl(env, "COMFY_HTTPS_PORT", 8446)}/`, profiles: ["comfy"] },
    { service: "comfy-backend", url: `${gatewayBaseUrl(env, "COMFY_API_HTTPS_PORT", 8447)}/`, profiles: ["comfy"] },
    { service: "ollama", url: `${gatewayBaseUrl(env, "OLLAMA_HTTPS_PORT", 8448)}/api/tags`, profiles: ["ollama"] }
  ];
}

export const modelsRefreshProfiles = new Set(["inference", "rag", "ollama"]);

export function gatewayModelsUrl(env = {}) {
  return `${gatewayBaseUrl(env, "LOCALAI_HTTPS_PORT", 8443)}/v1/models`;
}

/** @param {string} body */
export function parseGatewayModelIds(body) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error("Gateway /v1/models response is not valid JSON");
  }
  if (!Array.isArray(payload?.data)) {
    throw new Error("Gateway /v1/models response is missing a data array");
  }
  const ids = payload.data.map((entry) => entry?.id).filter((id) => typeof id === "string" && id.length);
  return ids;
}

/**
 * @param {{ runningLocalai: boolean, runningOllama: boolean, httpOk: boolean }} input
 * @returns {"localai" | "ollama" | "none"}
 */
export function inferActiveEngine({ runningLocalai, runningOllama, httpOk }) {
  if (!httpOk) return "none";
  if (runningLocalai && !runningOllama) return "localai";
  if (runningOllama && !runningLocalai) return "ollama";
  if (runningLocalai && runningOllama) return "localai";
  return "none";
}

export function computePowerLimitWatts(maxWatts, percent) {
  if (!Number.isFinite(percent) || percent < 1 || percent > 100) {
    throw new Error(`Invalid power limit percent: ${percent} (must be 1-100)`);
  }
  return Math.floor(maxWatts * percent / 100);
}

/**
 * Parses GAIC_GPU_POWER_LIMIT_PERCENT from the environment, defaulting to 85
 * when unset OR when set to an empty/whitespace-only string (Compose and
 * shells can both produce "").
 */
export function parsePercent(raw) {
  const value = Number.parseInt(((raw && raw.trim()) || "85"), 10);
  if (!Number.isFinite(value)) throw new Error(`Invalid GAIC_GPU_POWER_LIMIT_PERCENT: ${raw}`);
  return value;
}

/**
 * Parses a wattage value out of raw nvidia-smi CSV output and validates it.
 * nvidia-smi can emit "[N/A]" or an empty field for power.max_limit / power.limit
 * on some GPUs/driver states; Number.parseFloat would silently turn that into NaN,
 * so we fail loudly here instead of letting NaN flow into computePowerLimitWatts
 * or an `nvidia-smi -pl NaN` apply call.
 */
export function parsePowerWatts(raw, label) {
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`nvidia-smi returned an unusable ${label} value: ${raw && raw.length ? raw : "(empty)"}`);
  }
  return value;
}

/**
 * `gpu:cap-power` previews by default and changes host GPU state only with an
 * explicit `--apply`. `--dry-run` always wins, so a mixed command stays safe.
 * @param {string[]} args CLI arguments after the script path
 */
export function powerCapIsDryRun(args) {
  return args.includes("--dry-run") || !args.includes("--apply");
}

/**
 * Pure decision logic for `gpu:cap-power`, given already-parsed nvidia-smi
 * readings. Never calls nvidia-smi itself, so it is fully unit-testable
 * without touching real GPU hardware.
 * @param {{ maxWatts: number, currentWatts: number, minWatts: number, percent: number, dryRun: boolean }} input
 * @returns {{ kind: "below-min" | "already-capped" | "dry-run-preview" | "apply", targetWatts: number, messages: string[], exitCode: number }}
 */
export function planPowerCapAction({ maxWatts, currentWatts, minWatts, percent, dryRun }) {
  const targetWatts = computePowerLimitWatts(maxWatts, percent);

  if (targetWatts < minWatts) {
    const minPercent = Math.ceil((minWatts / maxWatts) * 100);
    return {
      kind: "below-min",
      targetWatts,
      exitCode: 1,
      messages: [
        `Target ${targetWatts}W is below this GPU's minimum power limit (${minWatts}W); ` +
          `raise GAIC_GPU_POWER_LIMIT_PERCENT to at least ${minPercent}.`
      ]
    };
  }

  const alreadyCapped = Math.round(currentWatts) === targetWatts;

  if (dryRun) {
    return {
      kind: "dry-run-preview",
      targetWatts,
      exitCode: 0,
      messages: [
        `[dry-run] Current: ${currentWatts}W  Target: ${targetWatts}W (${percent}% of ${maxWatts}W max)  Min: ${minWatts}W`,
        alreadyCapped
          ? "[dry-run] Already at target; would make no change."
          : `[dry-run] Would apply: nvidia-smi -pl ${targetWatts}`
      ]
    };
  }

  if (alreadyCapped) {
    return {
      kind: "already-capped",
      targetWatts,
      exitCode: 0,
      messages: [`Already capped at ${targetWatts}W (${percent}% of ${maxWatts}W max).`]
    };
  }

  return {
    kind: "apply",
    targetWatts,
    exitCode: 0,
    messages: [`Applying power limit: ${currentWatts}W -> ${targetWatts}W (${percent}% of ${maxWatts}W max)`]
  };
}
