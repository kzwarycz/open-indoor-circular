# Milestones

**Status: M1-M5 are planned and unstarted. They are NOT delivered.** Only
M0 exists in this repository today. See `README.md` for the implemented M0
scope and `AI-ASSISTANCE.md` for the provenance disclosure.

All milestones use the same baseline acceptance commands:

```bash
bun test
bunx tsc --noEmit
bun run scripts/benchmark.ts   # must exit 0 with byte-identical SHA-256 output
```

## Planned milestones

| Milestone | Status | Deliverables | Acceptance commands | Known M1 refactors / notes |
|---|---|---|---|---|
| **M1** | Planned, unstarted | Metric-only API with explicit units and injected IDs; required caller-supplied clock; metric wall/opening geometry module. | Baseline commands plus new M1 tests under `bun test`. | Make `now` required in `allocateInventoryFEFO`; validate unique `surfaceId` values; model opening positions instead of reporting `(0,0)`; neutral names (`wasteCode`, `baselineWaste*`) with deprecated aliases and English labels; index the offcut pool if large inputs need it. |
| **M2** | Planned, unstarted | OGC IndoorGML 2.0 mapping: rooms as `CellSpace`, walls/openings as `CellBoundary`, plus the dual adjacency/connectivity graph using 2.0 Node/Edge names. | Baseline commands plus new M2 tests under `bun test`. | No IndoorGML output exists in M0. |
| **M3** | Planned, unstarted | GeoJSON (RFC 7946) export with an explicit CRS anchor and a documented transform from the local building frame to WGS 84 coordinates. | Baseline commands plus new M3 tests under `bun test`. | No GeoJSON export exists in M0. |
| **M4** | Planned, unstarted | Branch-and-bound reference solver for 2D guillotine cutting, plus evaluation on public 2D packing benchmark instances so the heuristic gap can be measured. | Baseline commands plus new M4 tests under `bun test`; benchmark output must remain byte-identical. | M0 nesting is a heuristic, not optimal; no public packing benchmark comparison has been made yet. |
| **M5** | Planned, unstarted | Digital Product Passport schema aligned with CPR (Regulation (EU) 2024/3110) and ESPR (Regulation (EU) 2024/1781) for reused and leftover material lots; CLI for running the algorithms on JSON/GeoJSON files. | Baseline commands plus new M5 tests under `bun test`. | No Digital Product Passport schema or CLI exists in M0. |

## Already implemented (M0)

M0 contains the deterministic calculation module (`src/circular-calculator.ts`),
its tests and the seeded benchmark. The M0 guard tests include SPDX and
import-boundary checks for `src/`, `test/` and `scripts/`.
