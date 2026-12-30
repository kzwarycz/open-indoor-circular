// SPDX-FileCopyrightText: 2026 LogicLoom Kamil Zwarycz
// SPDX-License-Identifier: Apache-2.0
/**
 * M0 guards: no marketing proxies in the output, caller
 * overrides honoured, and locale-independent ordering.
 */
import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import * as lib from "../src/index";
import {
  allocateInventoryFEFO,
  calculateCircularProjectSummary,
  compute2DNestingPlan,
  optimizePackagingDP,
} from "../src/index";

const NOW = new Date("2026-11-08T12:00:00.000Z");
const inDays = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

describe("M0 hygiene", () => {
  it("exports no tree-equivalent constant and reports no tree-equivalent field", () => {
    expect("KG_CO2_PER_TREE_YEAR" in lib).toBe(false);
    const result = calculateCircularProjectSummary({
      materials: [
        {
          materialId: "m",
          materialName: "m",
          quantity: 10,
          unit: "m2",
          massKg: 10,
          gwpPerUnit: 2,
          recycledContentPct: 0,
          reusedQty: 5,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("trees");
  });

  it("honours a caller-supplied FEFO rescue horizon", () => {
    const inventory = [
      { id: "a", materialId: "m", quantity: 5, unit: "kg", expirationDate: inDays(90) },
    ];
    const defaultHorizon = allocateInventoryFEFO(
      { materialId: "m", requiredQty: 5, now: NOW },
      inventory,
    );
    const wideHorizon = allocateInventoryFEFO(
      { materialId: "m", requiredQty: 5, now: NOW, rescueHorizonDays: 120 },
      inventory,
    );
    expect(defaultHorizon.allocations[0].rescueAllocation).toBe(false);
    expect(wideHorizon.allocations[0].rescueAllocation).toBe(true);
  });

  it("orders undated lots by code-unit id order, independent of locale", () => {
    const inventory = ["b", "B", "a", "A"].map((id) => ({
      id,
      materialId: "m",
      quantity: 1,
      unit: "kg",
    }));
    const result = allocateInventoryFEFO(
      { materialId: "m", requiredQty: 4, now: NOW },
      inventory,
    );
    expect(result.allocations.map((a) => a.inventoryId)).toEqual(["A", "B", "a", "b"]);
  });

  it("returns byte-identical output for repeated calls on the same input", () => {
    const run = () =>
      JSON.stringify([
        compute2DNestingPlan({
          surfaces: [
            {
              surfaceId: "w",
              roomName: "r",
              widthMm: 3600,
              lengthMm: 2600,
              openings: [{ widthMm: 900, lengthMm: 2000, openingId: "d" }],
            },
            { surfaceId: "s", roomName: "r", widthMm: 850, lengthMm: 1950 },
          ],
          sheet: { sheetWidthMm: 1200, sheetLengthMm: 2600, allowRotation: true },
          knrWasteFactor: 0.1,
        }),
        optimizePackagingDP(31, [
          { size: 25, label: "25", price: 100 },
          { size: 5, label: "5", price: 30 },
          { size: 2, label: "2", price: 15 },
        ]),
      ]);
    expect(run()).toBe(run());
  });
});

const ROOT = resolve(import.meta.dir, "..");
const SPDX_HEADER =
  "// SPDX-FileCopyrightText: 2026 LogicLoom Kamil Zwarycz\n// SPDX-License-Identifier: Apache-2.0\n";

function walkTs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory()
      ? walkTs(path)
      : path.endsWith(".ts")
        ? [path]
        : [];
  });
}

describe("M0 compliance hygiene", () => {
  it("every TypeScript file carries the Apache-2.0 SPDX header", () => {
    const files = ["src", "test", "scripts"].flatMap((dir) => walkTs(join(ROOT, dir)));
    const offenders = files
      .filter((file) => !readFileSync(file, "utf8").startsWith(SPDX_HEADER))
      .map((file) => relative(ROOT, file));
    expect(offenders).toEqual([]);
  });

  it("src imports only its own relative files (no external modules or node:*)", () => {
    const specifier =
      /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    const offenders: string[] = [];
    for (const file of walkTs(join(ROOT, "src"))) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(specifier)) {
        const target = match[1] ?? match[2] ?? match[3] ?? "";
        if (!/^\.\/[a-z-]+$/.test(target)) {
          offenders.push(`${relative(ROOT, file)}: ${target}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
