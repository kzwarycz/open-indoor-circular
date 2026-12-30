// SPDX-FileCopyrightText: 2026 LogicLoom Kamil Zwarycz
// SPDX-License-Identifier: Apache-2.0
/**
 * Reproducible synthetic benchmark for the M0 algorithms.
 *
 *   bun run scripts/benchmark.ts            # human-readable table
 *   bun run scripts/benchmark.ts --json     # machine-readable result on stdout
 *
 * All inputs come from a seeded PRNG (mulberry32, SEED below), so every run
 * builds byte-identical inputs. Timings depend on the host; output hashes do
 * not. The script exits 1 if any repeated run produces different output bytes.
 */
import { createHash } from "node:crypto";
import os from "node:os";

import {
  allocateInventoryFEFO,
  compute2DNestingPlan,
  optimizePackagingDP,
  type ContractorInventoryItem,
  type MaterialPackagingOption,
  type NestingSurfaceInput,
} from "../src/index";

const SEED = 0x0c1c_2027;
const WARMUP_RUNS = 1;
const MEASURED_RUNS = 7;
const DETERMINISM_REPEATS = 3;
const FIXED_NOW = new Date("2027-01-01T00:00:00.000Z");

// Inputs

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function intBetween(rand: () => number, min: number, max: number): number {
  return min + Math.floor(rand() * (max - min + 1));
}

/** Walls 600-6000 x 2400-3000 mm, ~30 % with one door or window, ~10 % shafts. */
function syntheticSurfaces(count: number): NestingSurfaceInput[] {
  const rand = mulberry32(SEED ^ count);
  const surfaces: NestingSurfaceInput[] = [];
  for (let i = 0; i < count; i++) {
    const kind = rand();
    if (kind < 0.1) {
      surfaces.push({
        surfaceId: `s${i}`,
        roomName: `shaft-${i}`,
        widthMm: intBetween(rand, 300, 900),
        lengthMm: intBetween(rand, 1000, 2000),
      });
      continue;
    }
    const widthMm = intBetween(rand, 600, 6000);
    const lengthMm = intBetween(rand, 2400, 3000);
    const surface: NestingSurfaceInput = { surfaceId: `s${i}`, roomName: `room-${i % 50}`, widthMm, lengthMm };
    if (kind < 0.4 && widthMm >= 1200) {
      const door = rand() < 0.5;
      surface.openings = [
        door
          ? { widthMm: intBetween(rand, 800, 1000), lengthMm: intBetween(rand, 2000, 2100), openingId: `o${i}` }
          : { widthMm: intBetween(rand, 600, 1500), lengthMm: intBetween(rand, 900, 1500), openingId: `o${i}` },
      ];
    }
    surfaces.push(surface);
  }
  return surfaces;
}

const PACKAGES: MaterialPackagingOption[] = [
  { size: 25, label: "25 kg", price: 100, tareKg: 0.2, packagingBdoCode: "15 01 01" },
  { size: 5, label: "5 kg", price: 30, tareKg: 0.08 },
  { size: 2, label: "2 kg", price: 15, tareKg: 0.05 },
];

/** 10 % undated lots, expiries from 30 days past to 365 days ahead of FIXED_NOW. */
function syntheticLots(count: number): ContractorInventoryItem[] {
  const rand = mulberry32(SEED ^ (count * 7));
  const lots: ContractorInventoryItem[] = [];
  for (let i = 0; i < count; i++) {
    const undated = rand() < 0.1;
    const offsetDays = intBetween(rand, -30, 365);
    lots.push({
      id: `lot-${String(i).padStart(5, "0")}`,
      materialId: "primer",
      quantity: intBetween(rand, 1, 50),
      unit: "l",
      batchNumber: `B${i}`,
      expirationDate: undated ? null : new Date(FIXED_NOW.getTime() + offsetDays * 86_400_000),
      densityKgPerUnit: 1.1,
    });
  }
  return lots;
}

// Harness

interface Workload {
  name: string;
  size: string;
  /** Builds the synthetic input; not timed. */
  build: () => unknown;
  /** Runs the algorithm on a built input; timed. */
  run: (input: unknown) => unknown;
}

const SHEET = { sheetWidthMm: 1200, sheetLengthMm: 2600, allowRotation: true };

const workloads: Workload[] = [
  ...[100, 1_000, 4_000].map((n) => ({
    name: "2D guillotine nesting",
    size: `${n.toLocaleString("en-US")} surfaces`,
    build: () => syntheticSurfaces(n),
    run: (surfaces: unknown) =>
      compute2DNestingPlan({ surfaces: surfaces as NestingSurfaceInput[], sheet: SHEET, knrWasteFactor: 0.1 }),
  })),
  ...[1_000, 100_000].map((kg) => ({
    name: "Unbounded-knapsack packaging DP",
    size: `${kg.toLocaleString("en-US")} kg, 3 sizes`,
    build: () => kg,
    run: (qty: unknown) => optimizePackagingDP(qty as number, PACKAGES),
  })),
  {
    name: "FEFO allocation",
    size: "10,000 lots",
    build: () => syntheticLots(10_000),
    run: (input: unknown) => {
      const lots = input as ContractorInventoryItem[];
      const total = lots.reduce((sum, lot) => sum + lot.quantity, 0);
      return allocateInventoryFEFO(
        { materialId: "primer", requiredQty: Math.floor(total / 2), now: FIXED_NOW, unitPricePerUnit: 12 },
        lots,
      );
    },
  },
];

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function summarise(result: unknown): string {
  const r = result as Record<string, unknown>;
  if ("optimizedRequiredNewSheets" in r) {
    return `${r.optimizedRequiredNewSheets} new sheets vs ${r.knrRequiredSheets} baseline, ${r.reusedOffCutsCount} offcuts reused`;
  }
  if ("purchasedQty" in r) {
    return `bought ${r.purchasedQty} kg, overage ${r.overageQty} kg, cost ${r.purchaseCost}`;
  }
  if ("allocations" in r) {
    const allocations = r.allocations as unknown[];
    return `${allocations.length} lots used, ${r.expiredSkippedCount} expired skipped`;
  }
  return "";
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const rows = workloads.map((workload) => {
  for (let i = 0; i < WARMUP_RUNS; i++) workload.run(workload.build());
  const timesMs: number[] = [];
  let last: unknown;
  for (let i = 0; i < MEASURED_RUNS; i++) {
    const input = workload.build();
    const start = performance.now();
    last = workload.run(input);
    timesMs.push(performance.now() - start);
  }
  // Fresh inputs each repeat: input generation is part of what must be stable.
  const hashes = Array.from({ length: DETERMINISM_REPEATS }, () =>
    sha256(workload.run(workload.build())),
  );
  return {
    workload: workload.name,
    size: workload.size,
    medianMs: Number(median(timesMs).toFixed(2)),
    minMs: Number(Math.min(...timesMs).toFixed(2)),
    maxMs: Number(Math.max(...timesMs).toFixed(2)),
    result: summarise(last),
    sha256: hashes[0],
    deterministic: hashes.every((h) => h === hashes[0]) && hashes[0] === sha256(last),
  };
});

const environment = {
  runtime: `bun ${Bun.version}`,
  platform: `${os.platform()} ${os.arch()}`,
  cpu: os.cpus()[0]?.model.trim() ?? "unknown",
  seed: `0x${SEED.toString(16)}`,
  measuredRuns: MEASURED_RUNS,
  determinismRepeats: DETERMINISM_REPEATS + 1,
};
const allDeterministic = rows.every((row) => row.deterministic);

if (process.argv.includes("--json")) {
  process.stdout.write(`${JSON.stringify({ environment, rows, allDeterministic }, null, 2)}\n`);
} else {
  process.stdout.write(
    `open-indoor-circular M0 benchmark\n` +
      `${environment.runtime} | ${environment.platform} | ${environment.cpu}\n` +
      `seed ${environment.seed}, ${WARMUP_RUNS} warm-up + ${MEASURED_RUNS} measured runs, ` +
      `${environment.determinismRepeats} hashed runs per workload\n\n`,
  );
  const header = ["Workload", "Size", "Median ms", "Min ms", "Max ms", "Deterministic", "SHA-256 (first 16)", "Result"];
  const table = rows.map((r) => [
    r.workload,
    r.size,
    r.medianMs.toFixed(2),
    r.minMs.toFixed(2),
    r.maxMs.toFixed(2),
    r.deterministic ? "yes" : "NO",
    r.sha256.slice(0, 16),
    r.result,
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...table.map((row) => row[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  process.stdout.write(`${line(header)}\n${widths.map((w) => "-".repeat(w)).join("  ")}\n`);
  for (const row of table) process.stdout.write(`${line(row)}\n`);
  process.stdout.write(`\nByte-identical across repeated runs: ${allDeterministic ? "yes" : "NO"}\n`);
}

if (!allDeterministic) process.exit(1);
