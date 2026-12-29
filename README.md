<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg">
    <img alt="Edinstvo Sense" src="docs/assets/logo-light.svg" width="320">
  </picture>
</p>

<h3 align="center">Open-Source Client-Side Parametric Audiovisual Engine</h3>

<p align="center">
  Real-time procedural graphics (WebGL2 / GLSL) + generative audio (Web Audio API / AudioWorklet), unified by a single semantic parameter model and a drift-free shared timeline.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@edinstvo/sense"><img src="https://img.shields.io/npm/v/@edinstvo/sense?color=ff5454&label=npm" alt="npm version"></a>
  <a href="https://sense.makark.ru"><img src="https://img.shields.io/badge/docs-sense.makark.ru-111111" alt="Documentation"></a>
  <a href="https://github.com/EdinstvoAI/sense/actions"><img src="https://img.shields.io/github/actions/workflow/status/EdinstvoAI/sense/architecture.yml?branch=dev&label=CI" alt="CI status"></a>
  <a href="https://github.com/EdinstvoAI/sense/issues"><img src="https://img.shields.io/github/issues/EdinstvoAI/sense" alt="Open Issues"></a>
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6" alt="TypeScript strict">
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="Zero Dependencies">
</p>

---

## Overview

**Edinstvo Sense** is an independent, client-side parametric audiovisual engine designed for building interactive immersive spaces directly in web browsers (including mobile browsers and iOS Safari). Its first priority consumer is **Istina** (Edinstvo ecosystem).

The monorepo contains two strictly separated systems:

- **Sense Engine** — the core runtime and execution engine written in `TypeScript strict`, with zero dependencies on UI frameworks (`Lit`, `React`, `Vue`) or product-specific logic.
- **Sense Studio** — a standalone web application (playground / editor built with `Lit` + `Vite`) for designing, testing, and profiling generative scenes, completely isolated from the engine's production bundle.

### Core Principles

- **100% client-side real-time generation:** both graphics and audio are synthesized procedurally on the user's device — no pre-recorded audio tracks and no heavy server compute required.
- **Unified semantic model:** 11 normalized parameters in `[0, 1]` (`energy`, `valence`, `tension`, `warmth`, `depth`, `density`, `organic`, `motion`, `complexity`, `rhythm`, `variation`) and 7 generative profiles (`fluid`, `geometric`, `organic`, `atmospheric`, `abstract`, `particle`, `resonance`) drive visual and acoustic outputs simultaneously.
- **Synchronized lock-free coordination:** single shared timeline anchored to the audio clock, portable 64-bit / 32-bit atomic `SessionGate` / `SyncCoordinator`, zero cumulative drift over 30-minute sessions.
- **Security by Design & session ephemerality:** strict runtime input validation (including cross-realm objects from `iframe`), no arbitrary code or untrusted shaders, static security caps + load-adaptive operational budgets (`500 ms + 500 ms` atomic grace extensions), and full temporary state release on session end with no automatic session history persistence.
- **Reproducibility via `seed`:** versioned `SceneV1` format with declarative `timeline` transitions, schema migrations (`v0 → v1`), and canonical export/import.

---

## Architecture & Packages

The dependency graph is strictly unidirectional and enforced via AST static analysis in CI (`docs/architecture/check.cjs`):

```text
core → parameters → scenes → profiles → runtime → graphics → audio → sdk → studio
```

| Package | Responsibility | Status | Docs |
|---|---|---|---|
| `packages/core` | 10-state finite state machine, unified timeline, base errors & contracts | Ready | [ARCHITECTURE.md](ARCHITECTURE.md), [docs/LIFECYCLE.md](docs/LIFECYCLE.md), [docs/TIME-SYNC.md](docs/TIME-SYNC.md) |
| `packages/parameters` | 11 semantic parameters, `variation` drift model, strict validator | Ready | [docs/SEMANTIC-CONTEXT.md](docs/SEMANTIC-CONTEXT.md), [docs/PARAMETER-MATRIX.md](docs/PARAMETER-MATRIX.md) |
| `packages/scenes` | `SceneV1` schema, declarative `timeline`, `v0 → v1` migrations, `exportScene`/`importScene`, reproducibility | Ready | [docs/SCENES.md](docs/SCENES.md) |
| `packages/profiles` | Registry of 7 generative profiles and parameter influence matrix (77 combinations) | Ready | [docs/PROFILES.md](docs/PROFILES.md), [docs/PARAMETER-MATRIX.md](docs/PARAMETER-MATRIX.md) |
| `packages/runtime` | Lifecycle orchestrator, 64/32-bit `SessionGate` / `SyncCoordinator`, FIFO event bus, `500 + 500 ms` grace budgets | Ready | [docs/LIFECYCLE.md](docs/LIFECYCLE.md), [docs/TIME-SYNC.md](docs/TIME-SYNC.md) |
| `packages/sdk` | Public SDK (`createPublicEngine`), cross-realm normalization, limits, coalescing, `LoadDiagnostics` | Ready | [docs/SDK.md](docs/SDK.md) |
| `packages/graphics` | WebGL2 / GLSL backend, 3-layer pastel visual constructor (`motifCount`, `setViewport`), adaptive quality, CSS fallback | Ready (`v0.3.0`) | [docs/GRAPHICS.md](docs/GRAPHICS.md) |
| `packages/audio` | Web Audio API / AudioWorklet DSP, 5 procedural instruments, slide-bass & modal progression, fail-safe safety limiter | Ready (`v0.3.0`) | [docs/AUDIO.md](docs/AUDIO.md) |
| `apps/studio` | Sense Studio — live interactive WebGL2 + AudioWorklet playground | Ready (`v0.3.0`) | [sense.makark.ru/docs/playground](https://sense.makark.ru/docs/playground/) |

All architectural decisions are recorded in [docs/DECISIONS.md](docs/DECISIONS.md) (ADR-0001 through ADR-0010). Full documentation: [sense.makark.ru](https://sense.makark.ru). Product vision: [PRODUCT.md](PRODUCT.md).

---

## Install from npm

Edinstvo Sense is published as a single zero-dependency ESM + TypeScript package on npm:

```bash
npm i @edinstvo/sense
```

```ts
import {
  createPublicEngine,
  createGraphicsBackend,
  createAudioBackend,
  FOUNDATION_SHADER_ID,
  FOUNDATION_AUDIO_PROGRAM_ID,
} from '@edinstvo/sense';
```

Subpath exports are also available (`@edinstvo/sense/sdk`, `@edinstvo/sense/graphics`, `@edinstvo/sense/audio`, `@edinstvo/sense/scenes`, `@edinstvo/sense/profiles`, `@edinstvo/sense/parameters`, `@edinstvo/sense/runtime`, `@edinstvo/sense/core`).

---

## Quick Start & Local Verification

Requires **Node.js 22+**.

```bash
# Clone the repository and switch to the active development branch
git clone https://github.com/EdinstvoAI/sense.git
cd sense
git checkout dev

# Install architecture verification dependencies and run the full test suite + build
npm --prefix docs/architecture ci
npm test
```

`npm test` runs:
1. AST import-graph and package boundary checks (`check.cjs`);
2. Strict TypeScript compilation for neutral ES2022 (`tsconfig.neutral.json`), browser (`tsconfig.browser.json`) and npm bundle (`tsconfig.build.json`);
3. Interactive profile prototype build (`examples/profile-prototype`);
4. Full automated test suite (**135/135**: architecture, semantic context, profiles, parameter matrix, lifecycle, time synchronization, public SDK, scene format & `SceneCompositionV1`, WebGL2 3-layer graphics, 5-instrument AudioWorklet DSP, performance benchmarks & comprehensive security audit).

---

## Status & Verification Reports

All initial milestones (Issues **#1–#13**) are complete and verified:
- Performance budgets, stress benchmarks and Release Quality Gates: [docs/PERFORMANCE.md](docs/PERFORMANCE.md)
- Comprehensive Security Audit, Threat Model and Residual Risk Report: [docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md)
- Live interactive constructor: [sense.makark.ru/docs/playground](https://sense.makark.ru/docs/playground/)

---

### [#9 — Graphics Subsystem Foundation](https://github.com/EdinstvoAI/sense/issues/9)
> `priority:p0` · `area:graphics` · `enhancement`

- **Goal:** high-performance real-time procedural graphics.
- **Stack & requirements:** WebGL2, GLSL, `TypeScript strict`, backend abstraction (`packages/graphics` implementing `GraphicsBackend` from `packages/runtime`).
  - GPU-driven generation, shader manager with pre-compilation, resource manager with pooling/reuse and complete disposal;
  - Adaptive resolution and shader complexity, smooth parameter transitions on the shared timeline, power efficiency, mobile browser support;
  - Reliable context loss and recovery handling (`webglcontextlost` / `webglcontextrestored`).
- **Fallback & security:**
  - Device capability detection and stepped degradation (shader complexity → resolution → frame rate) preserving the artistic language, semantics, and audio sync;
  - Evaluate a lightweight emergency fallback backend (including CSS) when WebGL2 is unavailable, with clean failure when no viable mode exists;
  - Reject untrusted shaders, enforce strict texture/buffer/complexity limits, and prevent GPU resource leaks.
- **Acceptance criteria:** base WebGL2 backend, shader & resource managers, test generator, live dynamic parameters, adaptive quality, fallback & context-recovery verification, preliminary performance/power measurements, automated tests, and a live browser run with recording.
- **Out of scope:** full implementation of all 7 profiles, shader editor, WebGPU backend, final artistic tuning.

---

### [#10 — Audio Subsystem Foundation](https://github.com/EdinstvoAI/sense/issues/10)
> `priority:p0` · `area:audio` · `security` · `enhancement`

- **Goal:** power-efficient real-time procedural audio synthesis synchronized with graphics.
- **Stack & requirements:** Web Audio API, `AudioWorklet`, `TypeScript strict`, DSP (`packages/audio` implementing `AudioBackend` from `packages/runtime`).
  - White, pink, and brown noise generators, oscillators, filters, modulation, envelopes, spatial effects, acoustic textures, and mixer;
  - Driven by the 11 semantic parameters and profiles, synchronized via the shared timeline and lock-free `SyncCoordinator` (zero allocations / GC on the audio thread);
  - Adaptive DSP complexity, smooth transitions, system interruption handling (calls, backgrounding, Bluetooth), and full resource release.
- **Security & Fail-Safe Audio:**
  - Safety limiter, amplitude/layer/DSP-complexity caps, protection against feedback loops, `NaN`/`Infinity`, and abrupt volume jumps;
  - On critical failure, prioritize **safe silence**: disconnect invalid signal with smooth fade-out where possible, avoiding sudden noise bursts, clicks, or abrupt recovery.
- **Acceptance criteria:** base backend, generators & DSP modules, test profile, glitch-free continuity and A/V sync, 30 minutes of continuous stability, physical mobile device validation, interruption/failure/disposal tests, and live recording with sound.
- **Out of scope:** voice guidance, pre-recorded audio files, full 7-profile library, audio graph editor.

---

### [#11 — Testing & Performance Infrastructure](https://github.com/EdinstvoAI/sense/issues/11)
> `priority:p0` · `area:performance` · `area:tests` · `enhancement`

- **Goal:** shared testing infrastructure, CI quality gates, reproducible benchmarks, and end-to-end verification (feature-level tests are still written alongside each issue and not deferred to #11).
- **Requirements:**
  - Unified suite covering unit, contract, integration, E2E, visual, and audio regression tests (scene reproducibility, interruptions, adaptive quality, fallback);
  - CI quality gates and extending import-graph checks across all workspace packages and manifests;
  - **Stress & soak testing on physical devices** (iOS Safari, Android Chrome, desktop browsers, Low Power Mode): 30+ minutes continuous generation, repeated start/stop cycles, maximum allowed complexity, concurrent commands;
  - Measure initialization, physical output latency, frame time (60 FPS target, 30 FPS adaptive fallback), A/V sync, CPU/GPU, memory, power, thermal stability, leaks, and audio artifacts.
- **Acceptance criteria:** scenario & device matrices, experimentally established budgets, reproducible benchmarks, automated CI regressions, documented results, and release blocking criteria.
- **Out of scope:** comprehensive security audit (#13), product-app tests, final certification of all 7 profiles.

---

### [#12 — Sense Studio — Initial Playground](https://github.com/EdinstvoAI/sense/issues/12)
> `priority:p1` · `area:studio` · `enhancement`

- **Goal:** independent experimental environment for authoring and tuning generative spaces.
- **Stack & requirements:** `Lit`, `TypeScript strict`, `Vite`, integrated **exclusively through the public SDK** (`packages/sdk`).
  - Standalone monorepo app (`apps/studio`);
  - Profile selector, live controls for all 11 parameters without restart, `seed` control, audiovisual preview, lifecycle controls (`prepare`/`start`/`pause`/`resume`/`stop`/`dispose`);
  - Explicit `SceneV1` import/export (no automatic session history saving), subsystem diagnostics panel, quality levels, error display, and safety limits visibility.
- **Build isolation:** Studio UI, `Lit`, and editor diagnostics must never leak into the engine or consumer production bundles — verified via dependency graph and build artifacts.
- **Acceptance criteria:** standalone startup, implemented profiles available, live updates, `seed` reproducibility, diagnostics, no bypassing of SDK protections, build isolation check, and automated tests.
- **Out of scope:** full shader/audio graph editors, meditation library, cloud storage, collaborative editing.

---

### [#13 — Comprehensive Security Audit](https://github.com/EdinstvoAI/sense/issues/13)
> `priority:p0` · `security`

- **Goal:** identify and remediate stability, privacy, integrity, and execution security vulnerabilities prior to release.
- **Audit areas:** public API & bindings, input validation, scene import/export, memory & resources, graphics, audio, time model, concurrency, lifecycle, component isolation, dependencies, build/distribution, and session ephemerality.
- **Attack scenarios:** resource exhaustion, excessive load, uncontrolled audio / sudden flashes or loud bursts, out-of-order commands, limit bypasses, malicious scene payloads, temporary state leaks, dependency compromise, component failures and safe recovery.
- **Methodology:** threat modeling, static & dynamic analysis, fuzzing, fault injection, dependency audit, manual code review, and regression tests (may be split into GitHub sub-issues per area).
- **Acceptance criteria:** documented threat model and attack/defense matrix, coverage of all public entry points, remediation of critical/high findings, re-audit, residual risk report, and automated CI checks.

---

## Completed Foundation (Stage 0)

All 8 foundational architecture and research issues are complete and merged:

| Issue | Scope | Outcome & Docs |
|---|---|---|
| [#1](https://github.com/EdinstvoAI/sense/issues/1) | Fundamental architecture | Package boundaries, CI AST import-graph enforcement ([ARCHITECTURE.md](ARCHITECTURE.md), [ADR-0001](docs/DECISIONS.md)) |
| [#2](https://github.com/EdinstvoAI/sense/issues/2) | Semantic input context | 11-parameter / 7-profile contract & strict validator ([docs/SEMANTIC-CONTEXT.md](docs/SEMANTIC-CONTEXT.md)) |
| [#3](https://github.com/EdinstvoAI/sense/issues/3) | Generative profiles architecture | Unified 7-profile registry, failure/ACK scenarios, interactive prototype ([docs/PROFILES.md](docs/PROFILES.md)) |
| [#4](https://github.com/EdinstvoAI/sense/issues/4) | Parameter influence matrix | 77-combination matrix (154 directions), `variation` model, PQC policy ([docs/PARAMETER-MATRIX.md](docs/PARAMETER-MATRIX.md), [ADR-0003](docs/DECISIONS.md)) |
| [#5](https://github.com/EdinstvoAI/sense/issues/5) | Engine lifecycle | 10-state FSM, Runtime orchestrator, 64/32-bit `SessionGate`, FIFO event bus ([docs/LIFECYCLE.md](docs/LIFECYCLE.md), [ADR-0004](docs/DECISIONS.md)) |
| [#6](https://github.com/EdinstvoAI/sense/issues/6) | Time model & synchronization | Audio-anchored timeline, portable `SyncCoordinator`, `TransitionHistory`, 30-min zero-drift test ([docs/TIME-SYNC.md](docs/TIME-SYNC.md), [ADR-0005](docs/DECISIONS.md)) |
| [#7](https://github.com/EdinstvoAI/sense/issues/7) | Public API & external bindings | `packages/sdk`, cross-realm normalization, static & load-adaptive limits, `500 + 500 ms` grace budgets, `LoadDiagnostics` ([docs/SDK.md](docs/SDK.md), [ADR-0006](docs/DECISIONS.md)) |
| [#8](https://github.com/EdinstvoAI/sense/issues/8) | Scene format & reproducibility | `SceneV1`, declarative `timeline`, `v0 → v1` migrations, canonical `exportScene`/`importScene`, PRNG & structural signature ([docs/SCENES.md](docs/SCENES.md), [ADR-0007](docs/DECISIONS.md)) |

---

## Contributing & Security

Contributions are welcome! Before starting, please read [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md) (Definition of Done), [SECURITY.md](SECURITY.md), and [docs/GIT.md](docs/GIT.md).

> **Third-Party AI Agent Policy:** autonomous / drive-by Pull Requests opened by external AI agents and unapproved edits to Markdown documentation or `.github/**` are strictly prohibited and automatically blocked by CI (`pr-guard.yml`). External AI agents may only participate in read-only code analysis and [Issue](https://github.com/EdinstvoAI/sense/issues) discussions.

1. **Branch & PR target:** branch off **`dev`** (`feature/<name>` or `fix/<name>`) and open your Pull Request into **`dev`** (external PRs targeting `prod` are automatically rejected).
2. **Discuss first:** comment on an open issue ([#9–#13](https://github.com/EdinstvoAI/sense/issues)) to align on your plan before writing code.
3. **Commit format:** imperative English header `<Feature|Fix> <Module> / <Title>` (no trailing period); detailed body and test descriptions follow [docs/GIT.md](docs/GIT.md) and [AGENTS.md](AGENTS.md).
4. **Tests required:** add independent unit/regression tests (including negative scenarios) and verify `npm --prefix docs/architecture test` passes.
5. **Graphics & audio changes:** require a live browser run and fresh recording with sound per [Definition of Done](AGENTS.md#definition-of-done).
6. **Cryptography policy:** any cryptographic primitive, scene signature, or protocol must use **Post-Quantum Cryptography** (NIST PQC standards: `ML-KEM`, `ML-DSA`, `SLH-DSA`, or hybrid PQC schemes — see [ADR-0003](docs/DECISIONS.md)).
