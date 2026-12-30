# open-indoor-circular

Deterministic circular-economy calculations for interior fit-out. Version `0.0.0-m0`.

- TypeScript, zero runtime dependencies, pure functions
- Runs on Bun; the source is plain TypeScript with no Bun-specific APIs, so other runtimes should work but are not tested in CI
- Licensed under Apache-2.0 (see `LICENSE` and `NOTICE`)

This is milestone **M0**: a single self-contained calculation module, its tests and a reproducible benchmark.

## Open Internet Stack

- **Open standards:** Apache-2.0 licensed; waste codes follow the EU List of Waste (Commission Decision 2000/532/EC); planned milestones cover OGC IndoorGML 2.0, GeoJSON (RFC 7946) and CPR/ESPR Digital Product Passport schemas.
- **Zero vendor lock-in:** pure TypeScript with zero runtime dependencies; no proprietary service, account, network or storage format is required.
- **Offline reproducibility:** deterministic pure functions with caller-supplied inputs, clock and coefficients; the seeded benchmark produces byte-identical JSON output and SHA-256 hashes across repeated runs.

## GenAI transparency

M0 extraction and hygiene commits, including the initial commit `8dd3b58` and this pre-grant M0 compliance pass, used AI coding assistants under Kamil Zwarycz's review and direction. The M0 code was extracted from proprietary LogicLoom background IP and relicensed under Apache-2.0 by the sole copyright holder; it is **not clean-room** code. All NLnet-funded M1-M5 work will be human-authored with zero GenAI code, test or documentation generation. See [`AI-ASSISTANCE.md`](./AI-ASSISTANCE.md) and [`MILESTONES.md`](./MILESTONES.md).

```bash
bun install
bun test                         # unit tests
bunx tsc --noEmit                # strict typecheck
bun run scripts/benchmark.ts     # synthetic benchmark + determinism check (--json for machine output)
```

## Implemented today (M0)

All of this is in `src/circular-calculator.ts` and exported from `src/index.ts`.

| Capability | Function | What it does | Limits |
|---|---|---|---|
| 2D guillotine nesting with a shared offcut pool | `compute2DNestingPlan` | Tiles each rectangular surface with a sheet-sized grid. Full cells take whole sheets. Partial cells are filled largest first from the best-fitting offcut in a pool shared across all surfaces, otherwise from a new sheet. Guillotine remainders (side and bottom) go back into the pool. Door and window cut-outs join the pool after their own surface is clad. Tries both sheet orientations per surface when rotation is allowed. Reports new sheets, reused offcuts, waste, leftover reusable stock and the placement of every piece. | Heuristic, not optimal. Surfaces and openings are axis-aligned rectangles in mm. Opening positions are not modelled (one cut-out = one piece at `(0,0)`). Pool lookup is a linear best-fit scan, so runtime grows roughly quadratically with surface count (see benchmark). |
| Exact unbounded-knapsack packaging DP | `optimizePackagingDP` | Minimises `Σ price + λ·overage` subject to `Σ size ≥ Q` over all integer package combinations. Ties go to fewer packages, then lower cost. Also reports the naive "largest package only" baseline, packaging tare mass and tare by waste code. | Package sizes with up to 3 decimals are scaled to integers. Memory and time are O(Q·scale·k) for k package sizes. `λ` defaults to an example value (`DEFAULT_WASTE_PENALTY_PER_UNIT = 2`). |
| FEFO leftover allocation | `allocateInventoryFEFO` | Skips expired lots, consumes the rest in ascending expiry order (undated lots last, ordered by id), flags allocations inside a rescue horizon, and reports quantity still to buy, avoided purchase cost and diverted mass. | Greedy by definition (FEFO is a policy, not an optimisation). One material per call. |
| EU/PL waste-code catalogue | `BDO_WASTE_CATALOG` | 10 codes from the EU List of Waste (Commission Decision 2000/532/EC) relevant to fit-out: 17 01 01, 17 01 03, 17 02 01, 17 02 03, 17 04 05, 17 06 04, 17 08 02, 17 09 04, 15 01 01, 15 01 02. Official Polish names, indicative R-operation (Directive 2008/98/EC Annex II). | Example subset. Polish names only. The actual recovery operation depends on the receiving facility. |
| Project aggregation | `calculateCircularProjectSummary`, `simulateCircularVariant`, `evaluateB2BExchangeViability` | Sums caller-supplied GWP factors into embodied and avoided carbon, books waste by code, computes a Circular Reuse Index (preserved mass / total mass), compares material substitutes, and checks whether transport emissions exceed recovered embodied carbon. | Arithmetic over caller data. The `breeamReady` / `leedReady` / `csrdReady` flags are screening heuristics with example thresholds, not certification results. |

### Tests

`bun test`: **40 tests in 2 files, 132 `expect()` calls, 0 failures** (Bun 1.3.13).

- `test/circular-calculator.test.ts`: 34 algorithm acceptance tests (28 `it(...)` call sites, one of which expands to 7 bound-check cases).
- `test/m0-hygiene.test.ts`: 6 guard tests: no tree-equivalent output, caller rescue horizon honoured, locale-independent ordering, byte-identical repeated output, SPDX headers on all `.ts` files, and relative-only imports in `src/`.

### Benchmark

`scripts/benchmark.ts` builds every input from a seeded PRNG (mulberry32, seed `0xc1c2027`), so all inputs and outputs are byte-identical across runs and machines. Each workload gets 1 warm-up run and 7 timed runs. Input generation is not timed. The SHA-256 of the JSON output is then compared across 4 runs, each with freshly generated input, and the script exits 1 on any mismatch.

| Workload | Synthetic input |
|---|---|
| 2D nesting | 100 / 1,000 / 4,000 surfaces: walls 600–6000 × 2400–3000 mm, ~30 % with one door or window, ~10 % small shafts; sheet 1200 × 2600 mm, rotation allowed, 10 % baseline allowance |
| Packaging DP | 1,000 kg and 100,000 kg; 3 package sizes (25 / 5 / 2 kg) |
| FEFO | 10,000 lots of one material; 10 % undated; expiry −30…+365 days around a fixed `now` |

Reference run on 2026-12-10, bun 1.3.13, linux x64 (WSL2), Intel Core i5-13600K:

| Workload | Size | Median ms | Min ms | Max ms | Output |
|---|---|---|---|---|---|
| 2D guillotine nesting | 100 surfaces | 0.83 | 0.74 | 1.16 | 246 new sheets vs 258 baseline, 266 offcuts reused |
| 2D guillotine nesting | 1,000 surfaces | 13.22 | 11.35 | 20.30 | 2,574 new sheets vs 2,722 baseline, 2,520 offcuts reused |
| 2D guillotine nesting | 4,000 surfaces | 152.88 | 143.03 | 162.83 | 10,425 new sheets vs 11,030 baseline, 10,219 offcuts reused |
| Packaging DP | 1,000 kg, 3 sizes | 0.07 | 0.06 | 0.30 | 1,000 kg bought, 0 kg overage |
| Packaging DP | 100,000 kg, 3 sizes | 2.19 | 1.47 | 3.90 | 100,000 kg bought, 0 kg overage |
| FEFO allocation | 10,000 lots | 2.85 | 2.61 | 3.20 | 4,957 lots used, 743 expired skipped |

Byte-identical across repeated runs: **yes** (all 6 workloads). Timings depend on the host; the output hashes do not. "Baseline" means `ceil(net area × 1.10 / sheet area)`, a flat-allowance estimate, and not an optimal packing. No comparison against published 2D packing benchmarks has been made yet.

### Coefficients are inputs, not facts

The library contains no authoritative environmental data. Each default below is exported, marked `EXAMPLE` in its doc comment, and can be overridden per call:

| Constant | Value | Override |
|---|---|---|
| `MIN_REUSABLE_OFFCUT_MM` | 150 | `minReusableMm` |
| `DEFAULT_WASTE_PENALTY_PER_UNIT` | 2 | `options.wastePenaltyPerUnit` |
| `DEFAULT_DENSITY_KG_PER_UNIT` | 1 (neutral fallback: mass = quantity) | `densityKgPerUnit` |
| `FEFO_RESCUE_HORIZON_DAYS` | 60 | `rescueHorizonDays` |
| `EXAMPLE_TRANSPORT_FACTOR_KG_CO2E_PER_TONNE_KM` | 0.105 | `transportFactorKgCo2PerTonneKm` |
| `EXAMPLE_READINESS_THRESHOLDS` | 75 / 50 / 20 % | none yet (screening only) |
| `DEFAULT_BDO_CODE`, `DEFAULT_PACKAGING_BDO_CODE` | 17 09 04, 15 01 02 | per-line `bdoWasteCode` / `packagingBdoCode` |

GWP (`gwpPerUnit`), recycled content, prices and the baseline waste allowance (`knrWasteFactor`, e.g. a Polish KNR norm) are required caller inputs with no built-in values. There is no "trees equivalent" or similar proxy output.

## Not yet implemented (planned milestones)

None of the following exists in this repository today.

1. **Metric-only API with injected IDs.** All public inputs in metres/millimetres with explicit units, caller-supplied (or content-derived) identifiers, and a required clock. Includes a metric wall/opening geometry module (see below).
2. **OGC IndoorGML 2.0 mapping.** Rooms as `CellSpace`, walls/openings as `CellBoundary`, plus the dual (adjacency/connectivity) graph (Node/Edge).
3. **GeoJSON (RFC 7946) export** with an explicit CRS anchor: a documented transform from the local building frame to WGS 84 coordinates.
4. **Branch-and-bound reference solver** for 2D guillotine cutting, plus evaluation on public 2D packing benchmark instances, so the heuristic's gap to optimal can be measured rather than asserted.
5. **Digital Product Passport schema** aligned with CPR (Regulation (EU) 2024/3110) and ESPR (Regulation (EU) 2024/1781) for reused and leftover material lots.
6. **CLI** for running the algorithms on JSON/GeoJSON files.

## Known M1 refactors (audit of the M0 code)

| Item | Where | Status in M0 | M1 task |
|---|---|---|---|
| Pixel units | Wall/opening geometry (not part of M0) | **Not present**: every M0 input is in mm, m², kg or caller units | Add wall/opening geometry as a metric-only module; any pixel conversion belongs in a UI adapter outside this library |
| Non-injected ID generators | Wall/opening geometry (not part of M0) | **Not present**: no random or time-based IDs anywhere in M0 | New geometry code must take caller-supplied or content-derived IDs |
| Implicit wall clock | `allocateInventoryFEFO`: `input.now ?? new Date()` | Present. Deterministic only when `now` is passed (tests and benchmark always pass it) | Make `now` a required input |
| Internal pool IDs | `compute2DNestingPlan` (`new-<surfaceId>-<n>`, `opening-<id>-<n>`, `inv-<id or index>`) | Content-derived and deterministic, but `surfaceId` uniqueness is assumed and not validated | Validate unique IDs, or reject duplicates |
| Opening placement | `compute2DNestingPlan` | Openings reported at `(0,0)` of their surface; position ignored | Model opening position once wall geometry exists |
| Polish-specific naming | `bdoWasteCode`, `knrWasteFactor`, `knr*` result fields, Polish-only catalogue labels | Present | Neutral names (`wasteCode`, `baselineWaste*`) with deprecated aliases; English labels |
| Quadratic offcut lookup | `tileSurface` best-fit scan | Present (≈150 ms at 4,000 surfaces) | Indexed pool (e.g. sorted by area) if large inputs need it |

## Layout

```
src/circular-calculator.ts   algorithms (no imports)
src/index.ts                 public entry point
test/                        bun:test suites
scripts/benchmark.ts         seeded benchmark + determinism gate
.github/workflows/ci.yml     bun test, tsc --noEmit, benchmark
AI-ASSISTANCE.md             GenAI disclosure and M1-M5 authorship commitment
MILESTONES.md                planned M1-M5 deliverables and acceptance commands
```

## License

Apache License 2.0. See `LICENSE` and `NOTICE`.
