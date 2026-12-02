import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assignmentProblems,
  canonicalImages,
  composeImageDefaults,
  dockerfileArgDefaults,
  envImageProblems,
  gatewayPortProblems,
  imageCopyProblems,
  overlayVersionProblems,
  parseImageRef,
  storagePathProblems,
  unparsedImageSources
} from "./drift-policy.mjs";

const compose = [
  "    image: ${CADDY_IMAGE:-caddy:2.11.4-alpine}",
  "    image: ${LOCALAI_IMAGE:-localai/localai:v4.8.0-gpu-nvidia-cuda-13}",
  "        OLLAMA_IMAGE: ${OLLAMA_IMAGE:-ollama/ollama:0.35.1}",
  "    image: gaic/ollama:local"
].join("\n");
const dockerfile = [
  "# syntax=docker/dockerfile:1.19",
  "ARG OLLAMA_IMAGE=ollama/ollama:0.35.1",
  "FROM ${OLLAMA_IMAGE}",
  "FROM nginx:1.29-alpine"
].join("\n");
const sources = [
  { file: "compose.yaml", text: compose },
  { file: "compose.cpu.yaml", text: "    image: ${LOCALAI_IMAGE:-localai/localai:v4.8.0}" },
  { file: "docker/ollama.Dockerfile", text: dockerfile }
];

describe("image refs", () => {
  it("splits repository, tag and version", () => {
    assert.deepEqual(parseImageRef("localai/localai:v4.8.0-gpu-nvidia-cuda-13"), {
      repo: "localai/localai",
      tag: "v4.8.0-gpu-nvidia-cuda-13",
      version: "v4.8.0"
    });
    assert.deepEqual(parseImageRef("caddy:2.11.4-alpine"), { repo: "caddy", tag: "2.11.4-alpine", version: "2.11.4" });
    assert.equal(parseImageRef("not an image"), null);
  });

  it("collects canonical versions per repository from Compose and Dockerfiles", () => {
    const canon = canonicalImages(sources);
    assert.deepEqual([...canon.get("caddy")], ["2.11.4"]);
    assert.deepEqual([...canon.get("localai/localai")], ["v4.8.0"]);
    assert.deepEqual([...canon.get("ollama/ollama")], ["0.35.1"]);
    assert.deepEqual([...canon.get("nginx")], ["1.29"]);
    assert.deepEqual([...canon.get("docker/dockerfile")], ["1.19"]);
  });

  it("reads Compose ${VAR:-image} defaults by variable", () => {
    const defaults = composeImageDefaults(compose);
    assert.equal(defaults.get("CADDY_IMAGE"), "caddy:2.11.4-alpine");
    assert.equal(defaults.get("OLLAMA_IMAGE"), "ollama/ollama:0.35.1");
  });
});

describe("imageCopyProblems", () => {
  const canon = canonicalImages(sources);

  it("accepts copies at a canonical version, any variant suffix", () => {
    const text = "Use localai/localai:v4.8.0-gpu-intel or caddy:2.11.4-alpine.";
    assert.deepEqual(imageCopyProblems("docs/x.md", text, canon), []);
  });

  it("flags a copy at a stale version with file and line", () => {
    const problems = imageCopyProblems("docs/x.md", "intro\nrun ollama/ollama:0.30.0 here", canon);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /docs\/x\.md:2/);
    assert.match(problems[0], /ollama\/ollama:0\.30\.0/);
    assert.match(problems[0], /0\.35\.1/);
  });

  it("ignores repositories the stack does not pin and non-version tags", () => {
    const text = 'nvidia/cuda:12.8.0-base and import x from "node:test" and gaic/ollama:local';
    assert.deepEqual(imageCopyProblems("scripts/x.mjs", text, canon), []);
  });

  it("does not match a repository name inside a longer one", () => {
    assert.deepEqual(imageCopyProblems("docs/x.md", "mycaddy:1.0.0", canon), []);
  });
});

describe("envImageProblems", () => {
  const defaults = composeImageDefaults(compose);

  it("requires active *_IMAGE values to equal the Compose default", () => {
    assert.deepEqual(envImageProblems("CADDY_IMAGE=caddy:2.11.4-alpine\n", defaults), []);
    const problems = envImageProblems("# x\nCADDY_IMAGE=caddy:2.10.0-alpine\n", defaults);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /\.env\.example:2 CADDY_IMAGE/);
  });

  it("skips commented lines and variables Compose does not default", () => {
    assert.deepEqual(envImageProblems("# CADDY_IMAGE=caddy:1.0.0\nOTHER_IMAGE=x:1.0\n", defaults), []);
  });
});

describe("review fixes", () => {
  it("I2: a tag at the end of a sentence keeps its version and is not flagged", () => {
    const canon = canonicalImages(sources);
    assert.deepEqual(imageCopyProblems("docs/x.md", "Pinned to ollama/ollama:0.35.1.", canon), []);
    assert.equal(parseImageRef("ollama/ollama:0.35.1.")?.tag, undefined);
  });

  it("I1: digests, quotes and trailing comments in sources still pin the repository", () => {
    assert.deepEqual(parseImageRef("ollama/ollama:0.35.1@sha256:aa"), { repo: "ollama/ollama", tag: "0.35.1", version: "0.35.1" });
    assert.deepEqual(parseImageRef('"caddy:2.11.4-alpine"')?.version, "2.11.4");
    const canon = canonicalImages([
      { file: "compose.yaml", text: "    image: \"caddy:2.11.4-alpine\"\n    image: nginx:1.29-alpine # pin\n" },
      { file: "docker/x.Dockerfile", text: "FROM pytorch/pytorch:2.8.0@sha256:bb AS x\nARG OLLAMA_IMAGE=\"ollama/ollama:0.35.1\"\n" }
    ]);
    assert.deepEqual([...canon.get("caddy")], ["2.11.4"]);
    assert.deepEqual([...canon.get("nginx")], ["1.29"]);
    assert.deepEqual([...canon.get("pytorch/pytorch")], ["2.8.0"]);
    assert.deepEqual([...canon.get("ollama/ollama")], ["0.35.1"]);
  });

  it("a templated FROM is not a pin and is not reported as unparsed", () => {
    const text = "ARG NODE_VERSION=25\nFROM node:${NODE_VERSION} AS build\nFROM ${OLLAMA_IMAGE}\n";
    assert.deepEqual(unparsedImageSources([{ file: "docker/x.Dockerfile", text }]), []);
    assert.equal(canonicalImages([{ file: "docker/x.Dockerfile", text }]).has("node"), false);
  });

  it("I1: a source image line that does not parse is reported, not dropped", () => {
    const problems = unparsedImageSources([{ file: "compose.yaml", text: "    image: caddy:2.11.4~bad\n    image: gaic/ollama:local\n" }]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /compose\.yaml:1 .*caddy:2\.11\.4~bad/);
  });

  it("C1: exact string literals in scripts must equal their source default", () => {
    const text = 'if (cpu) {\n  composeEnv.LOCALAI_IMAGE = "localai/localai:v4.8.0-gpu-nvidia-cuda-13";\n}';
    const problems = assignmentProblems("scripts/docker.mjs", text, "LOCALAI_IMAGE", "localai/localai:v4.8.0", "compose.cpu.yaml");
    assert.equal(problems.length, 1);
    assert.match(problems[0], /scripts\/docker\.mjs:2 LOCALAI_IMAGE=localai\/localai:v4\.8\.0-gpu-nvidia-cuda-13 — compose\.cpu\.yaml default is localai\/localai:v4\.8\.0/);
    assert.deepEqual(assignmentProblems("scripts/docker.mjs", 'x.LOCALAI_IMAGE = "localai/localai:v4.8.0";', "LOCALAI_IMAGE", "localai/localai:v4.8.0", "compose.cpu.yaml"), []);
  });

  it("C1: the commented CPU line in .env.example must equal the compose.cpu.yaml default", () => {
    const gpu = new Map([["LOCALAI_IMAGE", "localai/localai:v4.8.0-gpu-nvidia-cuda-13"]]);
    const cpu = new Map([["LOCALAI_IMAGE", "localai/localai:v4.8.0"]]);
    const env = "LOCALAI_IMAGE=localai/localai:v4.8.0-gpu-nvidia-cuda-13\n# LOCALAI_IMAGE=localai/localai:v4.7.0\n";
    const problems = envImageProblems(env, gpu, cpu);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /\.env\.example:2 # LOCALAI_IMAGE=localai\/localai:v4\.7\.0 — compose\.cpu\.yaml default/);
  });

  it("C1: GPU and CPU defaults of one variable must share a version", () => {
    const gpu = new Map([["LOCALAI_IMAGE", "localai/localai:v4.9.0-gpu-nvidia-cuda-13"]]);
    const cpu = new Map([["LOCALAI_IMAGE", "localai/localai:v4.8.0"]]);
    const problems = overlayVersionProblems(gpu, cpu);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /LOCALAI_IMAGE .*v4\.9\.0.*v4\.8\.0/);
    assert.deepEqual(overlayVersionProblems(gpu, new Map([["LOCALAI_IMAGE", "localai/localai:v4.9.0"]])), []);
  });

  it("M3: .env.example values with quotes or trailing comments compare by value", () => {
    const defaults = new Map([["CADDY_IMAGE", "caddy:2.11.4-alpine"]]);
    assert.deepEqual(envImageProblems('CADDY_IMAGE="caddy:2.11.4-alpine"\n', defaults), []);
    assert.equal(envImageProblems("CADDY_IMAGE=caddy:2.11.4-debian # x\n", defaults).length, 1);
  });

  it("M6: Dockerfile ARG defaults are read per file", () => {
    const args = dockerfileArgDefaults('ARG OLLAMA_IMAGE="ollama/ollama:0.35.1"\nARG OTHER=1\n');
    assert.equal(args.get("OLLAMA_IMAGE"), "ollama/ollama:0.35.1");
    assert.equal(args.has("OTHER"), false);
  });

  it("M4: registry-prefixed copies are checked", () => {
    const canon = canonicalImages(sources);
    assert.equal(imageCopyProblems("docs/x.md", "docker pull docker.io/ollama/ollama:0.30.0", canon).length, 1);
    assert.equal(imageCopyProblems("docs/x.md", "docker.io/library/caddy:2.10.0", canon).length, 1);
  });

  it("M2: gateway URLs match case-insensitively and on [::1]", () => {
    const ports = new Set([8443]);
    assert.equal(gatewayPortProblems("README.md", "https://LOCALHOST:8449 and https://[::1]:8449", ports).length, 2);
  });
});

describe("gatewayPortProblems", () => {
  const ports = new Set([8443, 8444, 8448]);

  it("accepts gateway URLs on configured ports", () => {
    assert.deepEqual(gatewayPortProblems("README.md", "open https://localhost:8443 and https://127.0.0.1:8448/v1", ports), []);
  });

  it("flags a gateway URL on an unknown port", () => {
    const problems = gatewayPortProblems("README.md", "a\nb https://localhost:8449/", ports);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /README\.md:2 .*8449/);
  });

  it("ignores plain-http internal service URLs", () => {
    assert.deepEqual(gatewayPortProblems("docs/x.md", "http://localhost:8080 and http://localai:8080", ports), []);
  });
});

describe("storagePathProblems", () => {
  const roots = [
    { pathWindows: "C:\\gaic\\models", pathWsl: "/mnt/c/gaic/models", pathPosix: "~/gaic/models" },
    { pathWindows: "E:\\data\\forkedAI\\runtime", pathWsl: "/mnt/e/data/forkedAI/runtime", pathPosix: "~/data/forkedAI/runtime" }
  ];

  it("accepts roots, paths under roots and bare parent folders", () => {
    const text = "C:\\gaic\\models\\checkpoints, /mnt/e/data/forkedAI/runtime/caddy, ~/gaic/models, C:/gaic/models/vae, E:\\data\\forkedAI.";
    assert.deepEqual(storagePathProblems("docs/x.md", text, roots), []);
  });

  it("flags a path in a storage family that no root covers", () => {
    const problems = storagePathProblems("docs/x.md", "x\nmodels live in C:\\gaic\\old-models\\", roots);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /docs\/x\.md:2 .*C:\\gaic\\old-models/);
  });

  it("ignores paths outside every storage family", () => {
    assert.deepEqual(storagePathProblems("docs/x.md", "E:\\git\\_lk\\likwid-gaic and /mnt/e/git/x", roots), []);
  });

  it("does not let a root right under a drive or ~ claim the whole drive", () => {
    const shallow = [...roots, { pathWindows: "E:\\VIMG", pathWsl: "/mnt/e/VIMG", pathPosix: "~/VIMG" }];
    assert.deepEqual(storagePathProblems("docs/x.md", "E:\\git\\x and ~/Library/x and E:\\VIMG\\2026", shallow), []);
    assert.equal(storagePathProblems("docs/x.md", "E:\\VIMGX", shallow).length, 0);
  });

  it("accepts an ancestor of a root such as ~/data", () => {
    assert.deepEqual(storagePathProblems("docs/x.md", "POSIX defaults use ~/gaic and ~/data/forkedAI", roots), []);
  });
});
