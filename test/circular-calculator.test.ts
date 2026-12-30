// SPDX-FileCopyrightText: 2026 LogicLoom Kamil Zwarycz
// SPDX-License-Identifier: Apache-2.0
/**
 * Acceptance tests for the four algorithms. A regression in any of them fails
 * CI instead of silently misreporting material, carbon or waste figures.
 */
import { describe, it, expect } from "bun:test";

import {
  allocateInventoryFEFO,
  calculateCircularProjectSummary,
  compute2DNestingPlan,
  BDO_WASTE_CATALOG,
  type ContractorInventoryItem,
  evaluateB2BExchangeViability,
  optimizePackagingDP,
  simulateCircularVariant,
} from "../src/index";

// ─────────────────────────────────────────────────────────────────────────────
// Test 1 — greedy trap vs dynamic programming
// ─────────────────────────────────────────────────────────────────────────────

describe("optimizePackagingDP — exact DP beats the greedy trap", () => {
  it("buys one 25 kg bag (100 PLN) for a 24 kg requirement, not five 5 kg bags (175 PLN)", () => {
    const result = optimizePackagingDP(24, [
      { size: 25, label: "Worek 25 kg", price: 100 },
      { size: 5, label: "Worek 5 kg", price: 35 },
    ]);

    expect(result.purchasedQty).toBe(25);
    expect(result.purchaseCost).toBe(100);
    expect(result.overageQty).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ size: 25, count: 1 });
    // Greedy "smallest packages only" would have cost 5 x 35 = 175 PLN.
    expect(result.purchaseCost).toBeLessThan(175);
  });

  it("reduces the 19 kg leftover of a naive 2x25 kg buy to at most 1 kg for 145 PLN", () => {
    const result = optimizePackagingDP(31, [
      { size: 25, label: "Worek 25 kg", price: 100 },
      { size: 5, label: "Worek 5 kg", price: 30 },
      { size: 2, label: "Opakowanie 2 kg", price: 15 },
    ]);

    // The exact optimum is 25 + 3 x 2 = 31 kg (145 PLN, zero overage), which is
    // strictly better than the same-price 25 + 5 + 2 = 32 kg plan. The DP must
    // never report 1 kg of surplus when 0 kg is reachable at equal cost.
    expect(result.purchaseCost).toBe(145);
    expect(result.purchasedQty).toBe(31);
    expect(result.overageQty).toBe(0);

    // Naive "2 x 25 kg" leaves 19 kg to expire; optimisation leaves nothing.
    expect(result.naive.purchasedQty).toBe(50);
    expect(result.naive.overageQty).toBe(19);
    expect(result.overageReductionKg).toBe(19);
  });

  it("handles fractional package sizes exactly (0.1 kg scaling)", () => {
    const result = optimizePackagingDP(2.5, [
      { size: 1, label: "1 l", price: 20 },
      { size: 0.75, label: "0.75 l", price: 18 },
    ]);

    // 1 + 0.75 + 0.75 = 2.5 l exactly for 56 PLN, beating 1 + 1 + 0.75 (58).
    expect(result.purchasedQty).toBeCloseTo(2.5, 5);
    expect(result.overageQty).toBeCloseTo(0, 5);
    expect(result.purchaseCost).toBe(56);
  });

  it("returns an empty plan for zero demand without throwing", () => {
    const result = optimizePackagingDP(0, [
      { size: 25, label: "Worek 25 kg", price: 100 },
    ]);
    expect(result.items).toHaveLength(0);
    expect(result.purchaseCost).toBe(0);
  });

  it("aggregates wrapper tare mass under packaging BDO codes", () => {
    const result = optimizePackagingDP(50, [
      {
        size: 25,
        label: "Worek 25 kg",
        price: 100,
        tareKg: 0.2,
        packagingBdoCode: "15 01 01",
      },
    ]);

    expect(result.packagingTareMassKg).toBeCloseTo(0.4, 5);
    expect(result.packagingBdoBreakdown["15 01 01"]).toBeCloseTo(0.4, 5);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 2 — 2D nesting recovers the door cut-out
// ─────────────────────────────────────────────────────────────────────────────

describe("compute2DNestingPlan — door opening becomes a reusable offcut", () => {
  it("clads the 850x1950 service shaft with the 900x2000 door cut-out instead of a new board", () => {
    const result = compute2DNestingPlan({
      surfaces: [
        {
          surfaceId: "wall-main",
          roomName: "Living room",
          widthMm: 3600,
          lengthMm: 2600,
          openings: [{ widthMm: 900, lengthMm: 2000, openingId: "door-1" }],
        },
        {
          surfaceId: "shaft",
          roomName: "Service shaft",
          widthMm: 850,
          lengthMm: 1950,
        },
      ],
      sheet: { sheetWidthMm: 1200, sheetLengthMm: 2600, allowRotation: true },
      knrWasteFactor: 0.1,
    });

    const shaftPlacements = result.placementGrid.filter(
      (p) => p.surfaceId === "shaft" && p.status !== "OPENING_VOID",
    );
    expect(shaftPlacements.length).toBeGreaterThan(0);
    // The shaft must be covered entirely from recovered stock, not a fresh sheet.
    expect(
      shaftPlacements.every((p) => p.status === "REUSED_OFFCUT"),
    ).toBe(true);

    expect(result.reusedOffCutsCount).toBeGreaterThanOrEqual(1);
    expect(result.reusedOffCutsAreaM2).toBeCloseTo((850 * 1950) / 1_000_000, 5);

    // The door cut-out itself is reported as a void in the wall.
    expect(
      result.placementGrid.some(
        (p) => p.surfaceId === "wall-main" && p.status === "OPENING_VOID",
      ),
    ).toBe(true);

    // Net area excludes the 1.8 m² door opening.
    const gross = (3600 * 2600 + 850 * 1950) / 1_000_000;
    const opening = (900 * 2000) / 1_000_000;
    expect(result.grossAreaM2).toBeCloseTo(gross, 5);
    expect(result.openingsAreaM2).toBeCloseTo(opening, 5);
    expect(result.netAreaM2).toBeCloseTo(gross - opening, 5);
  });

  it("buys fewer sheets than the KNR norm when offcuts are available", () => {
    const result = compute2DNestingPlan({
      surfaces: [
        { surfaceId: "w1", roomName: "A", widthMm: 2500, lengthMm: 2600 },
        { surfaceId: "w2", roomName: "B", widthMm: 600, lengthMm: 2000 },
      ],
      sheet: { sheetWidthMm: 1200, sheetLengthMm: 2600, allowRotation: true },
      knrWasteFactor: 0.15,
    });

    expect(result.knrRequiredSheets).toBeGreaterThanOrEqual(
      result.optimizedRequiredNewSheets,
    );
    expect(result.knrGrossAreaM2).toBeCloseTo(result.netAreaM2 * 1.15, 5);
    expect(result.actualWastePct).toBeLessThan(15);
  });

  it("reports sub-150 mm fragments as waste rather than reusable stock", () => {
    const result = compute2DNestingPlan({
      surfaces: [
        { surfaceId: "w1", roomName: "A", widthMm: 1200, lengthMm: 2600 },
        { surfaceId: "w2", roomName: "B", widthMm: 100, lengthMm: 100 },
      ],
      sheet: { sheetWidthMm: 1200, sheetLengthMm: 2600, allowRotation: false },
      knrWasteFactor: 0.1,
      minReusableMm: 150,
    });

    for (const offcut of result.reusableLeftoverOffCuts) {
      expect(offcut.widthMm).toBeGreaterThanOrEqual(150);
      expect(offcut.lengthMm).toBeGreaterThanOrEqual(150);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 3 — FEFO ordering and expiry rejection
// ─────────────────────────────────────────────────────────────────────────────

describe("allocateInventoryFEFO — First Expired, First Out", () => {
  const NOW = new Date("2026-11-08T12:00:00.000Z");
  const inDays = (days: number) =>
    new Date(NOW.getTime() + days * 86_400_000);

  const inventory: ContractorInventoryItem[] = [
    {
      id: "partia-a",
      materialId: "grunt-1",
      quantity: 10,
      unit: "l",
      batchNumber: "A",
      expirationDate: inDays(120),
    },
    {
      id: "partia-b",
      materialId: "grunt-1",
      quantity: 5,
      unit: "l",
      batchNumber: "B",
      expirationDate: inDays(14),
    },
    {
      id: "partia-c",
      materialId: "grunt-1",
      quantity: 20,
      unit: "l",
      batchNumber: "C",
      expirationDate: inDays(-5),
    },
  ];

  it("uses the soonest-expiring lot first and skips the expired one entirely", () => {
    const result = allocateInventoryFEFO(
      { materialId: "grunt-1", requiredQty: 12, now: NOW },
      inventory,
    );

    expect(result.allocatedFromInventoryQty).toBe(12);
    expect(result.netQuantityToPurchase).toBe(0);
    expect(result.expiredSkippedCount).toBe(1);

    expect(result.allocations).toHaveLength(2);
    expect(result.allocations[0].inventoryId).toBe("partia-b");
    expect(result.allocations[0].allocatedQty).toBe(5);
    expect(result.allocations[1].inventoryId).toBe("partia-a");
    expect(result.allocations[1].allocatedQty).toBe(7);

    // Never touches the expired batch.
    expect(
      result.allocations.some((allocation) => allocation.inventoryId === "partia-c"),
    ).toBe(false);
  });

  it("flags a near-expiry allocation as a rescue and leaves the long-dated lot last", () => {
    const result = allocateInventoryFEFO(
      { materialId: "grunt-1", requiredQty: 12, now: NOW },
      inventory,
    );

    expect(result.allocations[0].rescueAllocation).toBe(true);
    expect(result.allocations[0].daysUntilExpiry).toBe(14);
    expect(result.allocations[1].rescueAllocation).toBe(false);
  });

  it("falls back to purchasing when inventory cannot cover demand", () => {
    const result = allocateInventoryFEFO(
      { materialId: "grunt-1", requiredQty: 20, now: NOW },
      inventory,
    );

    expect(result.allocatedFromInventoryQty).toBe(15);
    expect(result.netQuantityToPurchase).toBe(5);
  });

  it("sorts undated lots after dated ones", () => {
    const mixed: ContractorInventoryItem[] = [
      { id: "undated", materialId: "m", quantity: 4, unit: "kg" },
      {
        id: "dated",
        materialId: "m",
        quantity: 4,
        unit: "kg",
        expirationDate: inDays(30),
      },
    ];

    const result = allocateInventoryFEFO(
      { materialId: "m", requiredQty: 4, now: NOW },
      mixed,
    );
    expect(result.allocations[0].inventoryId).toBe("dated");
  });

  it("values the avoided purchase and the diverted mass", () => {
    const result = allocateInventoryFEFO(
      {
        materialId: "grunt-1",
        requiredQty: 12,
        now: NOW,
        unitPricePerUnit: 40,
      },
      inventory.map((item) => ({ ...item, densityKgPerUnit: 1.2 })),
    );

    expect(result.savedPurchaseCost).toBe(480);
    expect(result.divertedWasteMassKg).toBeCloseTo(14.4, 5);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Test 4 — carbon balance, waste codes and Circular Reuse Index
// ─────────────────────────────────────────────────────────────────────────────

describe("calculateCircularProjectSummary — LCA, BDO ledger and CRI", () => {
  const materials = [
    {
      materialId: "gk",
      materialName: "Płyta G-K GKB 12.5",
      quantity: 50,
      unit: "m2",
      massKg: 425,
      gwpPerUnit: 2.1,
      recycledContentPct: 15,
      bdoWasteCode: "17 08 02",
      knrWasteQty: 7.5,
      optimizedWasteQty: 3.2,
      densityKgPerUnit: 8.5,
    },
    {
      materialId: "gres",
      materialName: "Gres 60x120",
      quantity: 20,
      unit: "m2",
      massKg: 440,
      gwpPerUnit: 11.4,
      recycledContentPct: 10,
      bdoWasteCode: "17 01 03",
      knrWasteQty: 3,
      optimizedWasteQty: 1.1,
      densityKgPerUnit: 22,
    },
    {
      materialId: "klej",
      materialName: "Klej C2TE",
      quantity: 30,
      unit: "kg",
      massKg: 30,
      gwpPerUnit: 0.42,
      recycledContentPct: 0,
      bdoWasteCode: "17 09 04",
      knrWasteQty: 4,
      optimizedWasteQty: 1,
      // wrapper waste booked under the packaging code
      packagingWasteKg: 0.6,
      packagingBdoCode: "15 01 02",
    },
  ];

  it("aggregates waste under the correct BDO codes, converting quantities to mass", () => {
    const result = calculateCircularProjectSummary({ materials });

    // Waste quantities are given in base units and reported by mass via density.
    expect(result.bdoBreakdown["17 08 02"].massKg).toBeCloseTo(3.2 * 8.5, 5);
    expect(result.bdoBreakdown["17 01 03"].massKg).toBeCloseTo(1.1 * 22, 5);
    expect(result.bdoBreakdown["17 09 04"].massKg).toBeCloseTo(1, 5);
    expect(result.bdoBreakdown["15 01 02"].massKg).toBeCloseTo(0.6, 5);

    // Catalogue names are resolved, not invented.
    expect(result.bdoBreakdown["17 08 02"].name).toBe(
      BDO_WASTE_CATALOG["17 08 02"].name,
    );
    expect(result.bdoBreakdown["15 01 02"].name).toBe(
      BDO_WASTE_CATALOG["15 01 02"].name,
    );
  });

  it("computes embodied carbon and the weighted recycled-content share", () => {
    const result = calculateCircularProjectSummary({ materials });

    expect(result.totalEmbodiedCarbonKg).toBeCloseTo(50 * 2.1 + 20 * 11.4 + 30 * 0.42, 2);

    const totalMass = 425 + 440 + 30;
    const recycledMass = 425 * 0.15 + 440 * 0.1 + 30 * 0;
    expect(result.totalMassKg).toBeCloseTo(totalMass, 2);
    expect(result.weightedRecycledPct).toBeCloseTo((recycledMass / totalMass) * 100, 2);
    expect(result.csrd.e5_4RecycledContentPct).toBeCloseTo(result.weightedRecycledPct, 2);
    expect(result.csrd.e5_4RecycledMassKg).toBeCloseTo(recycledMass, 2);
  });

  it("derives diverted waste from the KNR baseline", () => {
    const result = calculateCircularProjectSummary({ materials });

    const baseline = 7.5 * 8.5 + 3 * 22 + 4;
    const optimized = 3.2 * 8.5 + 1.1 * 22 + 1;
    expect(result.baselineKnrWasteKg).toBeCloseTo(baseline, 2);
    // Packaging wrapper waste (0.6 kg) is added on top of line waste.
    expect(result.optimizedWasteKg).toBeCloseTo(optimized + 0.6, 2);
    expect(result.divertedWasteKg).toBeCloseTo(baseline - optimized, 2);
    expect(result.wasteReductionPct).toBeGreaterThan(0);
  });

  it("computes the Circular Reuse Index from preserved fit-out elements", () => {
    const result = calculateCircularProjectSummary({
      materials: [
        ...materials,
        {
          materialId: "carpet",
          materialName: "Płytki dywanowe",
          quantity: 45,
          unit: "m2",
          massKg: 193.5,
          gwpPerUnit: 6.8,
          recycledContentPct: 35,
          bdoWasteCode: "17 02 03",
          knrWasteQty: 4.5,
          optimizedWasteQty: 0,
          conditionGrade: "REUSE_GRADE_A" as const,
          preserved: true,
        },
      ],
    });

    expect(result.circularReuseIndexPct).toBeGreaterThan(0);
    expect(result.circularReuseIndexPct).toBeLessThanOrEqual(100);

    // CRI = preserved mass / total project mass.
    const totalMass = 425 + 440 + 30 + 193.5;
    expect(result.circularReuseIndexPct).toBeCloseTo((193.5 / totalMass) * 100, 2);
  });

  it("honours an explicit project mass denominator for CRI", () => {
    const result = calculateCircularProjectSummary({
      materials: [],
      totalProjectMassKg: 1000,
      preservedMassKg: 400,
    });
    expect(result.circularReuseIndexPct).toBe(40);
  });

  it("maps the ReSOLVE buckets consistently with the top-level metrics", () => {
    const result = calculateCircularProjectSummary({ materials });

    expect(result.resolve.optimize.reducedMassKg).toBeCloseTo(
      result.divertedWasteKg,
      2,
    );
    expect(result.resolve.exchange.totalEmbodiedCarbonKg).toBe(
      result.totalEmbodiedCarbonKg,
    );
    expect(result.resolve.virtualize.breeamReady).toBe(
      result.csrd.e5_5DivertedPct >= 75,
    );
    expect(result.resolve.virtualize.csrdReady).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Circular variant simulation + B2B transport break-even
// ─────────────────────────────────────────────────────────────────────────────

describe("simulateCircularVariant", () => {
  const materials = [
    {
      materialId: "gk",
      materialName: "Płyta G-K GKB",
      quantity: 50,
      unit: "m2",
      massKg: 425,
      pricePerUnit: 18,
      gwpPerUnit: 2.1,
      recycledContentPct: 15,
    },
    {
      materialId: "gres",
      materialName: "Gres 60x120",
      quantity: 20,
      unit: "m2",
      massKg: 440,
      pricePerUnit: 95,
      gwpPerUnit: 11.4,
      recycledContentPct: 10,
    },
  ];

  it("reports ΔCO2e, Δprice and the improved recycled share", () => {
    const result = simulateCircularVariant(materials, [
      {
        materialId: "gk",
        substituteMaterialId: "gk-circular",
        substituteName: "Płyta G-K Cyrkularna",
        substitutePricePerUnit: 21,
        substituteGwpPerUnit: 0.95,
        substituteRecycledContentPct: 82,
      },
    ]);

    expect(result.lines).toHaveLength(1);
    expect(result.deltaCarbonKg).toBeCloseTo(50 * (0.95 - 2.1), 2);
    expect(result.deltaCost).toBeCloseTo(50 * (21 - 18), 2);
    expect(result.circularRecycledPct).toBeGreaterThan(result.baselineRecycledPct);
    expect(result.ecoEfficiency).toBeGreaterThan(0);
  });

  it("leaves materials without a substitute untouched", () => {
    const result = simulateCircularVariant(materials, [
      {
        materialId: "gk",
        substituteMaterialId: "gk-circular",
        substituteName: "Płyta G-K Cyrkularna",
        substitutePricePerUnit: 18,
        substituteGwpPerUnit: 2.1,
        substituteRecycledContentPct: 15,
      },
    ]);

    expect(result.deltaCost).toBe(0);
    expect(result.deltaCarbonKg).toBe(0);
  });
});

describe("evaluateB2BExchangeViability", () => {
  it("is viable when recovered carbon exceeds transport emissions", () => {
    const result = evaluateB2BExchangeViability({
      massKg: 193.5,
      distanceKm: 120,
      gwpPerKg: 6.8,
    });

    expect(result.recoveredCarbonKg).toBeCloseTo(1315.8, 2);
    expect(result.viable).toBe(true);
    expect(result.netSavingKg).toBeGreaterThan(0);
  });

  it("is not viable for a tiny lot hauled a long distance", () => {
    const result = evaluateB2BExchangeViability({
      massKg: 2,
      distanceKm: 5000,
      gwpPerKg: 0.5,
    });
    // 1 kg CO2e recovered vs 1.05 kg CO2e of transport.
    expect(result.recoveredCarbonKg).toBeCloseTo(1, 5);
    expect(result.transportCarbonKg).toBeCloseTo(1.05, 5);
    expect(result.viable).toBe(false);
  });
});

describe("compute2DNestingPlan — physical bounds", () => {
  const sheet = { sheetWidthMm: 1200, sheetLengthMm: 2600, allowRotation: true };
  const sheetAreaM2 = 1.2 * 2.6;
  const cases: Array<[number, number]> = [
    [5000, 2500],
    [12000, 2500],
    [5000, 3000],
    [5000, 4000],
    [6000, 5000],
    [10000, 10000],
    [700, 400],
  ];

  for (const [widthMm, lengthMm] of cases) {
    it(`never buys less board than the ${widthMm}x${lengthMm} surface needs`, () => {
      const plan = compute2DNestingPlan({
        surfaces: [{ surfaceId: "s", roomName: "r", widthMm, lengthMm }],
        sheet,
        knrWasteFactor: 0.1,
      });
      const lowerBound = Math.ceil(plan.netAreaM2 / sheetAreaM2 - 1e-9);
      expect(plan.optimizedRequiredNewSheets).toBeGreaterThanOrEqual(lowerBound);
      expect(plan.procuredAreaM2).toBeGreaterThanOrEqual(plan.netAreaM2 - 1e-9);
      const covered = plan.placementGrid
        .filter((p) => p.status !== "OPENING_VOID")
        .reduce((sum, p) => sum + (p.widthMm * p.lengthMm) / 1_000_000, 0);
      expect(covered).toBeCloseTo(plan.grossAreaM2, 6);
    });
  }

  it("lays the sheet in the cheaper orientation when rotation is allowed", () => {
    const plan = compute2DNestingPlan({
      surfaces: [{ surfaceId: "floor", roomName: "r", widthMm: 5000, lengthMm: 4000 }],
      sheet,
      knrWasteFactor: 0.1,
    });
    expect(plan.optimizedRequiredNewSheets).toBe(7);
  });

  it("does not reuse a door cut-out on the wall it was cut from", () => {
    const plan = compute2DNestingPlan({
      surfaces: [
        {
          surfaceId: "wall",
          roomName: "r",
          widthMm: 1200,
          lengthMm: 2600,
          openings: [{ widthMm: 900, lengthMm: 2000, openingId: "d" }],
        },
      ],
      sheet,
      knrWasteFactor: 0.1,
    });
    expect(plan.reusedOffCutsCount).toBe(0);
    expect(plan.optimizedRequiredNewSheets).toBe(1);
  });
});

describe("optimizePackagingDP — decimal package sizes", () => {
  const packages = [
    { size: 25, label: "25 kg", price: 100 },
    { size: 5, label: "5 kg", price: 35 },
    { size: 2.5, label: "2.5 kg", price: 20 },
  ];

  it("buys exactly 7.5 kg as 5 + 2.5", () => {
    const result = optimizePackagingDP(7.5, packages);
    expect(result.purchasedQty).toBeCloseTo(7.5, 9);
    expect(result.overageQty).toBeCloseTo(0, 9);
    expect(result.purchaseCost).toBe(55);
  });

  it("never returns a plan below the requirement", () => {
    for (const qty of [0.1, 2.4, 12.3, 31, 47.6, 99.9]) {
      const result = optimizePackagingDP(qty, packages);
      const bought = result.items.reduce((sum, item) => sum + item.size * item.count, 0);
      expect(bought).toBeGreaterThanOrEqual(qty - 1e-9);
      expect(result.purchasedQty).toBeCloseTo(bought, 9);
    }
  });
});
