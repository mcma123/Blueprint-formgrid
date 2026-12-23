# FORMGRID

> Working title. The product name is configurable (`PRODUCT_NAME`, see `packages/configuration`).

An agentic AI engineering and design platform: describe a part, machine or building in natural
language and get **editable, engine-built** CAD/BIM models, drawings and exports.

**Core principle:** the AI reasons about the design → a geometry engine constructs it → a
deterministic validator verifies it. No image generation stands in for geometry.

## Status

Phase 0 (discovery and foundations). Progress is tracked in [`phases checker.md`](phases%20checker.md).

## Repository layout

```
apps/        web · api · agent (Mastra) · cad-worker (SolidCraft) · bim-worker (IfcOpenShell, Python)
packages/    design-schema · configuration · cad-adapter · bim-adapter · geometry-validation ·
             file-export · component-library · agent-tools · shared · ui
convex/      application data model and functions (Phase 1)
infrastructure/  docker · compose · dokploy · scripts
docs/        architecture · API · deployment · engine-integration · design-decisions (ADRs)
```

## Prerequisites

- Node ≥ 22.13 (24 recommended, `.nvmrc`) and pnpm 10
- Python 3.12 and [uv](https://docs.astral.sh/uv/)
- SolidCraft engine, pinned: `uv tool run --from solidcraft==0.69.1 solidcraft --version` (downloads `solidcraft-cli`)

## Commands

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm test   # TypeScript packages
pnpm verify:bim                            # IfcOpenShell smoke tests (apps/bim-worker)
pnpm verify:solidcraft                     # real engine: build, measure, save, re-open, modify, export
```

Copy `.env.example` to `.env` for local values. Never commit real secrets.

## Key documents

- Engine verification: [SolidCraft](docs/engine-integration/solidcraft/README.md) · [IfcOpenShell](docs/engine-integration/ifcopenshell/README.md)
- [Architecture decisions](docs/design-decisions/README.md) · [Risks](docs/architecture/risks.md) · [Research notes](docs/architecture/research-notes.md) · [Licences](docs/design-decisions/licences.md)
