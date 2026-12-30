// SPDX-FileCopyrightText: 2026 LogicLoom Kamil Zwarycz
// SPDX-License-Identifier: Apache-2.0
/**
 * open-indoor-circular — circular-economy calculations for interior fit-out.
 * Pure functions, zero runtime dependencies, deterministic for a given input
 * (pass `now` to `allocateInventoryFEFO`; see README "Known M1 refactors").
 *
 *   1. `compute2DNestingPlan` — guillotine grid nesting with a shared offcut pool
 *   2. `optimizePackagingDP` — exact unbounded-knapsack packaging choice
 *   3. `allocateInventoryFEFO` — first-expired-first-out leftover allocation
 *   4. `calculateCircularProjectSummary` — caller-supplied carbon factors,
 *      waste ledger by EU List of Waste code, Circular Reuse Index
 *
 * Every numeric coefficient below marked EXAMPLE is a convenience default for
 * demos and tests, not a built-in fact. Production callers must supply their
 * own values (from an EPD, a national norm, a supplier data sheet, ...).
 */

// Shared enums & constants

export type ConditionGrade =
  | "NEW"
  | "REUSE_GRADE_A"
  | "REFURBISH_GRADE_B"
  | "RECYCLE_GRADE_C";

/**
 * EXAMPLE default: below this edge length a fragment is treated as dust, not a
 * reusable offcut. Override per call with `NestingPlanInput.minReusableMm`.
 */
export const MIN_REUSABLE_OFFCUT_MM = 150;

/**
 * EXAMPLE default waste penalty (currency per unit of over-purchased material)
 * for the packaging DP. Override per call with `options.wastePenaltyPerUnit`.
 */
export const DEFAULT_WASTE_PENALTY_PER_UNIT = 2;

/**
 * EXAMPLE neutral fallback density (kg per base unit) used only when a
 * caller omits `densityKgPerUnit`. A value of 1 makes "mass" equal "quantity";
 * it is not a material property. Supply real densities for mass reporting.
 */
export const DEFAULT_DENSITY_KG_PER_UNIT = 1;

/**
 * EXAMPLE road-freight factor, kg CO2e per tonne-km (3.5-7.5 t lorry), used by
 * `evaluateB2BExchangeViability` when the caller omits
 * `transportFactorKgCo2PerTonneKm`. Supply a factor from your own dataset.
 */
export const EXAMPLE_TRANSPORT_FACTOR_KG_CO2E_PER_TONNE_KM = 0.105;

/**
 * EXAMPLE indicative thresholds behind the `*Ready` flags in
 * `calculateCircularProjectSummary`. They are screening heuristics, not
 * certification rules: BREEAM, LEED and CSRD compliance is assessed by
 * accredited assessors against the full scheme documents.
 */
export const EXAMPLE_READINESS_THRESHOLDS = {
  breeamMinDivertedPct: 75,
  leedMinDivertedPct: 50,
  leedMinRecycledPct: 20,
} as const;

/**
 * EXAMPLE subset of the EU List of Waste (Commission Decision 2000/532/EC)
 * relevant to fit-out work, with the official Polish names as used in the
 * Polish BDO register. `recoveryCode` is an indicative R-operation from
 * Directive 2008/98/EC Annex II; the actual operation depends on the receiving
 * facility. Callers may pass waste codes outside this table: unknown codes are
 * booked under `DEFAULT_BDO_CODE` (17 09 04, mixed construction waste).
 */
export const BDO_WASTE_CATALOG: Record<
  string,
  { name: string; disposal: string; recoveryCode: string }
> = {
  "17 01 01": { name: "Odpady z betonu oraz gruz gruzo-betonowy", disposal: "Recykling", recoveryCode: "R5" },
  "17 01 03": { name: "Odpady z ceramiki i materiałów ceramicznych", disposal: "Recykling", recoveryCode: "R5" },
  "17 02 01": { name: "Drewno", disposal: "Recykling", recoveryCode: "R3" },
  "17 02 03": { name: "Tworzywa sztuczne", disposal: "Recykling", recoveryCode: "R3" },
  "17 04 05": { name: "Żelazo i stal", disposal: "Recykling", recoveryCode: "R4" },
  "17 06 04": { name: "Materiały izolacyjne inne niż wymienione w 17 06 01 i 17 06 03", disposal: "Recykling", recoveryCode: "R5" },
  "17 08 02": { name: "Materiały budowlane zawierające gips", disposal: "Recykling", recoveryCode: "R5" },
  "17 09 04": { name: "Zmieszane odpady z budowy i remontów", disposal: "Przygotowanie do ponownego użycia", recoveryCode: "R5" },
  "15 01 01": { name: "Opakowania z papieru i tektury", disposal: "Recykling", recoveryCode: "R3" },
  "15 01 02": { name: "Opakowania z tworzyw sztucznych", disposal: "Recykling", recoveryCode: "R3" },
};

/** Fallback code for unknown or missing waste codes: mixed construction waste. */
export const DEFAULT_BDO_CODE = "17 09 04";

/** Fallback code for packaging tare when a package omits `packagingBdoCode`. */
export const DEFAULT_PACKAGING_BDO_CODE = "15 01 02";

// 1. 2D nesting with offcut reuse

export interface NestingSurfaceInput {
  surfaceId: string;
  roomName: string;
  /** Surface width in millimetres (horizontal extent). */
  widthMm: number;
  /** Surface length/height in millimetres (vertical extent). */
  lengthMm: number;
  /** Door/window openings cut out of this surface. */
  openings?: Array<{ widthMm: number; lengthMm: number; openingId?: string }>;
}

export interface NestingSheetSpec {
  sheetWidthMm: number;
  sheetLengthMm: number;
  /** Pattern allows a 90° rotation while cutting. */
  allowRotation: boolean;
}

export interface InventoryOffCutInput {
  inventoryId?: string;
  widthMm: number;
  lengthMm: number;
}

export interface NestingPlanInput {
  surfaces: NestingSurfaceInput[];
  sheet: NestingSheetSpec;
  /**
   * Caller-supplied baseline waste allowance used only for comparison
   * (0.10 = +10 %), e.g. a Polish KNR catalogue norm. Not a built-in value.
   */
  knrWasteFactor: number;
  /** Dimensioned offcuts already in the contractor's virtual warehouse. */
  existingOffCuts?: InventoryOffCutInput[];
  /** Reusable threshold; defaults to 150 mm. */
  minReusableMm?: number;
}

export type NestingPlacementStatus =
  | "FULL_SHEET"
  | "CUT_FROM_NEW"
  | "REUSED_OFFCUT"
  | "OPENING_VOID";

export interface NestingPlacement {
  surfaceId: string;
  surfaceWidthMm: number;
  surfaceLengthMm: number;
  /** Local coordinates within the surface, in millimetres. */
  xMm: number;
  yMm: number;
  widthMm: number;
  lengthMm: number;
  status: NestingPlacementStatus;
  /** 1-based index of the purchased sheet this placement came from. */
  sheetIndex?: number;
  /** True when the placement was rotated 90° relative to the sheet. */
  rotated?: boolean;
  /** Source inventory row when `status === "REUSED_OFFCUT"`. */
  inventoryId?: string;
}

export interface ReusableOffCut {
  widthMm: number;
  lengthMm: number;
  areaM2: number;
  origin: "OPENING" | "NEW_SHEET" | "INVENTORY";
  surfaceId?: string;
  inventoryId?: string;
}

export interface NestingPlanResult {
  netAreaM2: number;
  grossAreaM2: number;
  openingsAreaM2: number;
  knrGrossAreaM2: number;
  knrRequiredSheets: number;
  optimizedRequiredNewSheets: number;
  reusedOffCutsCount: number;
  reusedOffCutsAreaM2: number;
  actualWasteAreaM2: number;
  actualWastePct: number;
  knrWasteAreaM2: number;
  /** New sheets plus inventory offcuts consumed by this plan. */
  procuredAreaM2: number;
  savedAreaM2: number;
  savedSheetsCount: number;
  reusableLeftoverOffCuts: ReusableOffCut[];
  placementGrid: NestingPlacement[];
}

interface PoolOffCut {
  id: string;
  widthMm: number;
  lengthMm: number;
  origin: ReusableOffCut["origin"];
  surfaceId?: string;
  inventoryId?: string;
  areaM2: number;
  /** Inventory lot not yet cut in this plan. */
  untouchedInventory?: boolean;
}

function rectAreaM2(widthMm: number, lengthMm: number): number {
  return (widthMm * lengthMm) / 1_000_000;
}

/** Whether an offcut can satisfy a required strip, honouring optional rotation. */
function fitsOffCut(
  offcut: { widthMm: number; lengthMm: number },
  reqWidthMm: number,
  reqLengthMm: number,
  allowRotation: boolean,
): boolean {
  const direct = offcut.widthMm >= reqWidthMm && offcut.lengthMm >= reqLengthMm;
  if (direct) return true;
  return (
    allowRotation &&
    offcut.lengthMm >= reqWidthMm &&
    offcut.widthMm >= reqLengthMm
  );
}

interface TileSurfaceArgs {
  surfaceId: string;
  widthMm: number;
  lengthMm: number;
  /** Sheet footprint in the orientation laid on this surface. */
  sheetWidthMm: number;
  sheetLengthMm: number;
  minReusableMm: number;
  allowRotation: boolean;
  firstSheetIndex: number;
  pool: PoolOffCut[];
}

interface TileSurfaceResult {
  placements: NestingPlacement[];
  pool: PoolOffCut[];
  newSheets: number;
  reusedOffCutsCount: number;
  reusedOffCutsAreaM2: number;
  consumedInventoryAreaM2: number;
}

/**
 * Lay one surface with a sheet-sized grid. Whole cells take full sheets; every
 * partial cell is at most one sheet, so one offcut or one new sheet supplies
 * it. Does not mutate the incoming pool, so callers can compare orientations.
 */
function tileSurface(args: TileSurfaceArgs): TileSurfaceResult {
  const { surfaceId, widthMm, lengthMm, sheetWidthMm, sheetLengthMm, minReusableMm } = args;
  const rotatedSheet = args.sheetWidthMm > args.sheetLengthMm;
  const pool = [...args.pool];
  const placements: NestingPlacement[] = [];
  let newSheets = 0;
  let reusedOffCutsCount = 0;
  let reusedOffCutsAreaM2 = 0;
  let consumedInventoryAreaM2 = 0;
  const base = { surfaceId, surfaceWidthMm: widthMm, surfaceLengthMm: lengthMm };

  const strips: Array<[number, number, number, number]> = [];
  for (let xMm = 0; xMm < widthMm; xMm += sheetWidthMm) {
    const cellWidthMm = Math.min(sheetWidthMm, widthMm - xMm);
    for (let yMm = 0; yMm < lengthMm; yMm += sheetLengthMm) {
      const cellLengthMm = Math.min(sheetLengthMm, lengthMm - yMm);
      if (cellWidthMm === sheetWidthMm && cellLengthMm === sheetLengthMm) {
        newSheets += 1;
        placements.push({
          ...base,
          xMm,
          yMm,
          widthMm: sheetWidthMm,
          lengthMm: sheetLengthMm,
          status: "FULL_SHEET",
          sheetIndex: args.firstSheetIndex + newSheets - 1,
          ...(rotatedSheet ? { rotated: true } : {}),
        });
      } else {
        strips.push([xMm, yMm, cellWidthMm, cellLengthMm]);
      }
    }
  }

  // Largest pieces first, each from the best-fitting offcut.
  strips.sort((a, b) => b[2] * b[3] - a[2] * a[3]);

  for (const [xMm, yMm, reqWidthMm, reqLengthMm] of strips) {
    let bestIndex = -1;
    let bestSurplus = Number.POSITIVE_INFINITY;
    let bestRotated = false;

    for (let i = 0; i < pool.length; i++) {
      const candidate = pool[i];
      if (!fitsOffCut(candidate, reqWidthMm, reqLengthMm, args.allowRotation)) continue;
      const direct = candidate.widthMm >= reqWidthMm && candidate.lengthMm >= reqLengthMm;
      const surplus = candidate.widthMm * candidate.lengthMm - reqWidthMm * reqLengthMm;
      if (surplus < bestSurplus) {
        bestSurplus = surplus;
        bestIndex = i;
        bestRotated = !direct;
        if (surplus === 0) break;
      }
    }

    if (bestIndex >= 0) {
      const chosen = pool[bestIndex];
      pool.splice(bestIndex, 1);
      if (chosen.untouchedInventory) consumedInventoryAreaM2 += chosen.areaM2;

      reusedOffCutsCount += 1;
      reusedOffCutsAreaM2 += rectAreaM2(reqWidthMm, reqLengthMm);
      placements.push({
        ...base,
        xMm,
        yMm,
        widthMm: reqWidthMm,
        lengthMm: reqLengthMm,
        status: "REUSED_OFFCUT",
        rotated: bestRotated,
        inventoryId: chosen.inventoryId,
      });

      const usableWidthMm = bestRotated ? chosen.lengthMm : chosen.widthMm;
      const usableLengthMm = bestRotated ? chosen.widthMm : chosen.lengthMm;
      pool.push(
        ...guillotineRemainders(
          { id: chosen.id, origin: chosen.origin, inventoryId: chosen.inventoryId, surfaceId },
          usableWidthMm,
          usableLengthMm,
          reqWidthMm,
          reqLengthMm,
          minReusableMm,
        ),
      );
      continue;
    }

    newSheets += 1;
    const sheetIndex = args.firstSheetIndex + newSheets - 1;
    placements.push({
      ...base,
      xMm,
      yMm,
      widthMm: reqWidthMm,
      lengthMm: reqLengthMm,
      status: "CUT_FROM_NEW",
      sheetIndex,
      ...(rotatedSheet ? { rotated: true } : {}),
    });
    pool.push(
      ...guillotineRemainders(
        { id: `new-${surfaceId}-${sheetIndex}`, origin: "NEW_SHEET", surfaceId },
        sheetWidthMm,
        sheetLengthMm,
        reqWidthMm,
        reqLengthMm,
        minReusableMm,
      ),
    );
  }

  return {
    placements,
    pool,
    newSheets,
    reusedOffCutsCount,
    reusedOffCutsAreaM2,
    consumedInventoryAreaM2,
  };
}

/** Side and bottom pieces left after cutting a piece from a larger one. */
function guillotineRemainders(
  source: Pick<PoolOffCut, "id" | "origin" | "inventoryId" | "surfaceId">,
  fromWidthMm: number,
  fromLengthMm: number,
  cutWidthMm: number,
  cutLengthMm: number,
  minReusableMm: number,
): PoolOffCut[] {
  const pieces: PoolOffCut[] = [];
  const sideWidthMm = fromWidthMm - cutWidthMm;
  const bottomLengthMm = fromLengthMm - cutLengthMm;
  if (sideWidthMm >= minReusableMm && fromLengthMm >= minReusableMm) {
    pieces.push({
      ...source,
      id: `${source.id}-side`,
      widthMm: sideWidthMm,
      lengthMm: fromLengthMm,
      areaM2: rectAreaM2(sideWidthMm, fromLengthMm),
    });
  }
  if (bottomLengthMm >= minReusableMm && cutWidthMm >= minReusableMm) {
    pieces.push({
      ...source,
      id: `${source.id}-bottom`,
      widthMm: cutWidthMm,
      lengthMm: bottomLengthMm,
      areaM2: rectAreaM2(cutWidthMm, bottomLengthMm),
    });
  }
  return pieces;
}

/**
 * Algorithm 1 — guillotine 2D nesting with dimensioned offcut reuse.
 *
 * Each surface is tiled with a sheet-sized grid. Partial cells are supplied
 * first from the offcut pool (best fit, largest piece first), then from fresh
 * sheets whose remainder re-enters the pool. Door/window cut-outs larger than
 * the reuse threshold join the pool once their surface is clad, so an opening
 * in room A can clad a service shaft in room B without buying another board.
 * Opening positions are not modelled: a cut-out is treated as one piece.
 */
export function compute2DNestingPlan(input: NestingPlanInput): NestingPlanResult {
  const { surfaces, sheet, knrWasteFactor } = input;
  const minReusableMm = input.minReusableMm ?? MIN_REUSABLE_OFFCUT_MM;
  const sheetWidthMm = Math.max(1, Math.round(sheet.sheetWidthMm));
  const sheetLengthMm = Math.max(1, Math.round(sheet.sheetLengthMm));
  const sheetAreaM2 = rectAreaM2(sheetWidthMm, sheetLengthMm);

  let pool: PoolOffCut[] = (input.existingOffCuts ?? [])
    .filter((o) => o.widthMm >= minReusableMm && o.lengthMm >= minReusableMm)
    .map((o, index) => ({
      id: `inv-${o.inventoryId ?? index}`,
      widthMm: o.widthMm,
      lengthMm: o.lengthMm,
      origin: "INVENTORY" as const,
      inventoryId: o.inventoryId,
      areaM2: rectAreaM2(o.widthMm, o.lengthMm),
      untouchedInventory: true,
    }));

  let grossAreaM2 = 0;
  let openingsAreaM2 = 0;
  let newSheets = 0;
  let reusedOffCutsCount = 0;
  let reusedOffCutsAreaM2 = 0;
  let consumedInventoryAreaM2 = 0;
  const placementGrid: NestingPlacement[] = [];

  for (const surface of surfaces) {
    const widthMm = Math.max(0, Math.round(surface.widthMm));
    const lengthMm = Math.max(0, Math.round(surface.lengthMm));
    if (widthMm === 0 || lengthMm === 0) continue;

    grossAreaM2 += rectAreaM2(widthMm, lengthMm);

    // Openings subtract from the net area. Their cut-outs join the pool only
    // after this surface is clad, because they are cut from its own boards.
    const openingOffCuts: PoolOffCut[] = [];
    for (const opening of surface.openings ?? []) {
      const oWidth = Math.max(0, Math.round(opening.widthMm));
      const oLength = Math.max(0, Math.round(opening.lengthMm));
      if (oWidth === 0 || oLength === 0) continue;
      openingsAreaM2 += rectAreaM2(oWidth, oLength);
      placementGrid.push({
        surfaceId: surface.surfaceId,
        surfaceWidthMm: widthMm,
        surfaceLengthMm: lengthMm,
        xMm: 0,
        yMm: 0,
        widthMm: oWidth,
        lengthMm: oLength,
        status: "OPENING_VOID",
      });
      if (oWidth >= minReusableMm && oLength >= minReusableMm) {
        openingOffCuts.push({
          id: `opening-${opening.openingId ?? surface.surfaceId}-${openingOffCuts.length}`,
          widthMm: oWidth,
          lengthMm: oLength,
          origin: "OPENING",
          surfaceId: surface.surfaceId,
          areaM2: rectAreaM2(oWidth, oLength),
        });
      }
    }

    const tileArgs = {
      surfaceId: surface.surfaceId,
      widthMm,
      lengthMm,
      minReusableMm,
      allowRotation: sheet.allowRotation,
      firstSheetIndex: newSheets + 1,
    };
    let tiling = tileSurface({ ...tileArgs, sheetWidthMm, sheetLengthMm, pool });
    if (sheet.allowRotation && sheetWidthMm !== sheetLengthMm) {
      const turned = tileSurface({
        ...tileArgs,
        sheetWidthMm: sheetLengthMm,
        sheetLengthMm: sheetWidthMm,
        pool,
      });
      if (turned.newSheets < tiling.newSheets) tiling = turned;
    }

    pool = tiling.pool;
    newSheets += tiling.newSheets;
    reusedOffCutsCount += tiling.reusedOffCutsCount;
    reusedOffCutsAreaM2 += tiling.reusedOffCutsAreaM2;
    consumedInventoryAreaM2 += tiling.consumedInventoryAreaM2;
    placementGrid.push(...tiling.placements);

    pool.push(...openingOffCuts);
  }

  const netAreaM2 = Math.max(0, grossAreaM2 - openingsAreaM2);
  const knrGrossAreaM2 = netAreaM2 * (1 + knrWasteFactor);
  const knrRequiredSheets = sheetAreaM2 > 0 ? Math.ceil(knrGrossAreaM2 / sheetAreaM2) : 0;
  const optimizedRequiredNewSheets = newSheets;
  const savedSheetsCount = Math.max(0, knrRequiredSheets - optimizedRequiredNewSheets);
  const savedAreaM2 = Math.max(0, knrGrossAreaM2 - optimizedRequiredNewSheets * sheetAreaM2);

  // Leftovers still in the pool are dimensioned stock for future projects.
  const reusableLeftoverOffCuts: ReusableOffCut[] = pool
    .filter((o) => o.widthMm >= minReusableMm && o.lengthMm >= minReusableMm)
    .map((o) => ({
      widthMm: o.widthMm,
      lengthMm: o.lengthMm,
      areaM2: o.areaM2,
      origin: o.origin,
      surfaceId: o.surfaceId,
      inventoryId: o.inventoryId,
    }));

  // Material that entered the job: new sheets plus inventory lots that were
  // cut. Untouched inventory is neither procured nor left over by this plan.
  const leftoverAreaM2 = pool
    .filter(
      (o) =>
        !o.untouchedInventory &&
        o.widthMm >= minReusableMm &&
        o.lengthMm >= minReusableMm,
    )
    .reduce((sum, o) => sum + o.areaM2, 0);
  const procuredAreaM2 = optimizedRequiredNewSheets * sheetAreaM2 + consumedInventoryAreaM2;
  const actualWasteAreaM2 = Math.max(0, procuredAreaM2 - netAreaM2 - leftoverAreaM2);
  const actualWastePct = procuredAreaM2 > 0 ? (actualWasteAreaM2 / procuredAreaM2) * 100 : 0;
  const knrWasteAreaM2 = Math.max(0, knrGrossAreaM2 - netAreaM2);

  return {
    netAreaM2,
    grossAreaM2,
    openingsAreaM2,
    knrGrossAreaM2,
    knrRequiredSheets,
    optimizedRequiredNewSheets,
    reusedOffCutsCount,
    reusedOffCutsAreaM2,
    actualWasteAreaM2,
    actualWastePct,
    knrWasteAreaM2,
    procuredAreaM2,
    savedAreaM2,
    savedSheetsCount,
    reusableLeftoverOffCuts,
    placementGrid,
  };
}

// 2. Unbounded knapsack packaging optimizer (exact DP)

export interface MaterialPackagingOption {
  id?: string;
  size: number;
  label: string;
  price: number;
  tareKg?: number;
  packagingBdoCode?: string;
}

export interface PackagingPlanItem {
  packageId?: string;
  label: string;
  size: number;
  count: number;
  unitPrice: number;
  lineCost: number;
}

export interface PackagingPlanResult {
  requiredQty: number;
  purchasedQty: number;
  overageQty: number;
  /** Cost of the packages alone (excludes the waste penalty). */
  purchaseCost: number;
  wastePenaltyCost: number;
  /** purchaseCost + wastePenaltyCost — the minimised objective. */
  totalObjective: number;
  items: PackagingPlanItem[];
  overageMassKg: number;
  packagingTareMassKg: number;
  packagingBdoBreakdown: Record<string, number>;
  naive: {
    label: string;
    count: number;
    purchasedQty: number;
    overageQty: number;
    purchaseCost: number;
  };
  /** kg of over-purchased chemistry avoided versus the naive largest-bag buy. */
  overageReductionKg: number;
  costSavingsVsNaive: number;
}

/** Smallest power of ten that makes every package size an integer. */
function scaleFactorFor(sizes: number[]): number {
  for (const factor of [1, 10, 100, 1000]) {
    if (sizes.every((size) => Math.abs(size * factor - Math.round(size * factor)) < 1e-9)) {
      return factor;
    }
  }
  return 1000;
}

/**
 * Algorithm 2 — exact unbounded knapsack (dynamic programming).
 *
 * Minimises `Σ xᵢ·priceᵢ + λ·(Σ xᵢ·sizeᵢ − Q)` subject to `Σ xᵢ·sizeᵢ ≥ Q`.
 * A greedy "buy the biggest bag" answer over-purchases chemistry that later
 * expires into hazardous waste; a greedy "cheapest per unit" answer can overshoot
 * just as badly. DP searches the whole integer lattice instead.
 */
export function optimizePackagingDP(
  requiredQty: number,
  availablePackages: MaterialPackagingOption[],
  options: { wastePenaltyPerUnit?: number; minPositiveQty?: number } = {},
): PackagingPlanResult {
  const penalty = options.wastePenaltyPerUnit ?? DEFAULT_WASTE_PENALTY_PER_UNIT;
  const requested = Math.max(0, requiredQty);
  const usable = availablePackages.filter((p) => p.size > 0 && Number.isFinite(p.price));

  if (usable.length === 0 || requested === 0) {
    return {
      requiredQty: requested,
      purchasedQty: 0,
      overageQty: 0,
      purchaseCost: 0,
      wastePenaltyCost: 0,
      totalObjective: 0,
      items: [],
      overageMassKg: 0,
      packagingTareMassKg: 0,
      packagingBdoBreakdown: {},
      naive: { label: "", count: 0, purchasedQty: 0, overageQty: 0, purchaseCost: 0 },
      overageReductionKg: 0,
      costSavingsVsNaive: 0,
    };
  }

  const scale = scaleFactorFor(usable.map((p) => p.size));
  const scaledSizes = usable.map((p) => Math.round(p.size * scale));
  const maxScaledSize = Math.max(...scaledSizes);
  const targetScaled = Math.ceil(requested * scale - 1e-9);
  // One extra package beyond the target is the maximum useful overshoot.
  const cap = targetScaled + maxScaledSize;

  const INF = Number.POSITIVE_INFINITY;
  const cost = new Array<number>(cap + 1).fill(INF);
  const choice = new Array<number>(cap + 1).fill(-1);
  cost[0] = 0;

  for (let q = 1; q <= cap; q++) {
    for (let i = 0; i < usable.length; i++) {
      const size = scaledSizes[i];
      if (size > q) continue;
      const previous = cost[q - size];
      if (previous === INF) continue;
      const candidate = previous + usable[i].price;
      if (candidate < cost[q] - 1e-9) {
        cost[q] = candidate;
        choice[q] = i;
      }
    }
  }

  // Reconstruct the bag counts for an exact scaled quantity.
  const countsFor = (scaledQty: number): number[] | null => {
    const counts = new Array<number>(usable.length).fill(0);
    let cursor = scaledQty;
    let guard = 0;
    while (cursor > 0) {
      const index = choice[cursor];
      if (index < 0 || guard > cap) return null;
      counts[index] += 1;
      cursor -= scaledSizes[index];
      guard += 1;
    }
    return counts;
  };

  // Objective: purchase cost + waste penalty on the overage. Ties are broken by
  // fewer packages (less handling and fewer wrappers) and then lower cost, so
  // the plan is deterministic. Example: 31 kg from {25, 5, 2} ties at 145 PLN
  // between 25+2+2+2 (4 bags) and 25+5+2 (3 bags) — the 3-bag plan wins.
  let bestQty = -1;
  let bestObjective = INF;
  let bestPurchase = INF;
  let bestBagCount = INF;
  let bestCounts: number[] | null = null;

  for (let q = targetScaled; q <= cap; q++) {
    if (cost[q] === INF) continue;
    const counts = countsFor(q);
    if (!counts) continue;
    const bagCount = counts.reduce((sum, n) => sum + n, 0);
    const overage = (q - targetScaled) / scale;
    const objective = cost[q] + penalty * overage;

    const better =
      objective < bestObjective - 1e-9 ||
      (Math.abs(objective - bestObjective) <= 1e-9 &&
        (bagCount < bestBagCount ||
          (bagCount === bestBagCount && cost[q] < bestPurchase - 1e-9)));

    if (better) {
      bestObjective = objective;
      bestPurchase = cost[q];
      bestQty = q;
      bestBagCount = bagCount;
      bestCounts = counts;
    }
  }

  if (bestQty < 0 || !bestCounts) {
    // Unreachable in practice: the single largest package always overshoots.
    bestQty = maxScaledSize;
    bestPurchase = Math.min(...usable.map((p) => p.price));
    bestCounts = new Array<number>(usable.length).fill(0);
    bestCounts[scaledSizes.indexOf(maxScaledSize)] = 1;
  }

  const counts = bestCounts;

  const items: PackagingPlanItem[] = [];
  const packagingBdoBreakdown: Record<string, number> = {};
  let packagingTareMassKg = 0;
  for (let i = 0; i < usable.length; i++) {
    if (counts[i] === 0) continue;
    const pkg = usable[i];
    const tare = pkg.tareKg ?? 0;
    packagingTareMassKg += tare * counts[i];
    const bdoCode = pkg.packagingBdoCode ?? DEFAULT_PACKAGING_BDO_CODE;
    packagingBdoBreakdown[bdoCode] =
      (packagingBdoBreakdown[bdoCode] ?? 0) + tare * counts[i];
    items.push({
      packageId: pkg.id,
      label: pkg.label,
      size: pkg.size,
      count: counts[i],
      unitPrice: pkg.price,
      lineCost: pkg.price * counts[i],
    });
  }

  const purchasedQty = bestQty / scale;
  const overageQty = Math.max(0, purchasedQty - requested);

  // Naive baseline: buy only the largest bag, rounded up.
  const largest = usable.reduce((a, b) => (b.size > a.size ? b : a), usable[0]);
  const naiveCount = Math.ceil(requested / largest.size);
  const naiveQty = naiveCount * largest.size;

  return {
    requiredQty: requested,
    purchasedQty,
    overageQty,
    purchaseCost: bestPurchase,
    wastePenaltyCost: penalty * overageQty,
    totalObjective: bestObjective,
    items,
    overageMassKg: overageQty,
    packagingTareMassKg,
    packagingBdoBreakdown,
    naive: {
      label: largest.label,
      count: naiveCount,
      purchasedQty: naiveQty,
      overageQty: Math.max(0, naiveQty - requested),
      purchaseCost: naiveCount * largest.price,
    },
    overageReductionKg: Math.max(0, naiveQty - requested - overageQty),
    costSavingsVsNaive: Math.max(0, naiveCount * largest.price - bestPurchase),
  };
}

// 3. FEFO leftover allocation

export interface ContractorInventoryItem {
  id: string;
  materialId: string;
  quantity: number;
  unit: string;
  batchNumber?: string | null;
  expirationDate?: Date | string | null;
  conditionGrade?: ConditionGrade;
  isOffCut?: boolean;
  storageLocation?: string | null;
  /** Optional purchase price used to compute `savedPurchaseCost`. */
  unitPrice?: number | null;
  /** Caller-supplied kg per unit, so diverted waste can be reported by mass. */
  densityKgPerUnit?: number | null;
}

export interface FefoAllocation {
  inventoryId: string;
  batchNumber: string | null;
  allocatedQty: number;
  expirationDate: string | null;
  daysUntilExpiry: number | null;
  /** True when the allocation rescues stock expiring within the rescue horizon. */
  rescueAllocation: boolean;
  conditionGrade: ConditionGrade;
}

export interface FefoAllocationResult {
  materialId: string;
  requiredQty: number;
  allocatedFromInventoryQty: number;
  netQuantityToPurchase: number;
  savedPurchaseCost: number;
  divertedWasteMassKg: number;
  allocations: FefoAllocation[];
  expiredSkippedCount: number;
}

/**
 * EXAMPLE default: stock expiring inside this horizon counts as rescued from
 * disposal. Override per call with `rescueHorizonDays`.
 */
export const FEFO_RESCUE_HORIZON_DAYS = 60;

function toDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Algorithm 3 — First-Expired-First-Out allocation.
 *
 * Expired stock is rejected outright; remaining lots are consumed in ascending
 * expiry order (undated lots last) so short-dated chemistry is used before it
 * becomes hazardous waste. Allocation is cost-free (already owned) and reported
 * as diverted waste mass.
 *
 * Determinism: pass `now`. When omitted it falls back to the wall clock
 * (M1 refactor: make the clock a required, injected input).
 */
export function allocateInventoryFEFO(
  input: {
    materialId: string;
    requiredQty: number;
    now?: Date;
    unitPricePerUnit?: number;
    /** Defaults to the EXAMPLE `FEFO_RESCUE_HORIZON_DAYS`. */
    rescueHorizonDays?: number;
  },
  inventory: ContractorInventoryItem[],
): FefoAllocationResult {
  const now = input.now ?? new Date();
  const requested = Math.max(0, input.requiredQty);
  const unitPrice = input.unitPricePerUnit ?? 0;
  const rescueHorizonDays = input.rescueHorizonDays ?? FEFO_RESCUE_HORIZON_DAYS;

  const candidates = inventory.filter(
    (item) => item.materialId === input.materialId && item.quantity > 0,
  );

  let expiredSkippedCount = 0;
  const viable: Array<{ item: ContractorInventoryItem; expiry: Date | null }> = [];
  for (const item of candidates) {
    const expiry = toDate(item.expirationDate);
    if (expiry && expiry.getTime() <= now.getTime()) {
      expiredSkippedCount += 1;
      continue;
    }
    viable.push({ item, expiry });
  }

  viable.sort((a, b) => {
    if (a.expiry && b.expiry) return a.expiry.getTime() - b.expiry.getTime();
    if (a.expiry) return -1;
    if (b.expiry) return 1;
    // Code-unit order, not localeCompare: identical on every host locale.
    return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
  });

  let remaining = requested;
  let allocatedTotal = 0;
  let divertedMassKg = 0;
  const allocations: FefoAllocation[] = [];

  for (const { item, expiry } of viable) {
    if (remaining <= 0) break;
    const allocatedQty = Math.min(remaining, item.quantity);
    if (allocatedQty <= 0) continue;

    const daysUntilExpiry = expiry
      ? Math.ceil((expiry.getTime() - now.getTime()) / 86_400_000)
      : null;
    const density = item.densityKgPerUnit ?? DEFAULT_DENSITY_KG_PER_UNIT;

    allocations.push({
      inventoryId: item.id,
      batchNumber: item.batchNumber ?? null,
      allocatedQty,
      expirationDate: expiry ? expiry.toISOString() : null,
      daysUntilExpiry,
      rescueAllocation:
        daysUntilExpiry !== null && daysUntilExpiry <= rescueHorizonDays,
      conditionGrade: item.conditionGrade ?? "NEW",
    });

    allocatedTotal += allocatedQty;
    divertedMassKg += allocatedQty * density;
    remaining -= allocatedQty;
  }

  return {
    materialId: input.materialId,
    requiredQty: requested,
    allocatedFromInventoryQty: allocatedTotal,
    netQuantityToPurchase: Math.max(0, requested - allocatedTotal),
    savedPurchaseCost: allocatedTotal * unitPrice,
    divertedWasteMassKg: divertedMassKg,
    allocations,
    expiredSkippedCount,
  };
}

// 4. Project circular summary (carbon, waste ledger, CRI, circular variant)

export interface BdoEntry {
  code: string;
  name: string;
  massKg: number;
  /** Mass avoided versus the KNR baseline for this waste code. */
  reducedMassKg?: number;
  disposal: string;
  recoveryCode: string;
}

export interface CircularMaterialLine {
  materialId: string;
  materialName: string;
  /** Installed quantity in the material's base unit. */
  quantity: number;
  unit: string;
  /** Installed mass in kg. Defaults to quantity × density. */
  massKg: number;
  /** Purchase price per base unit, used by the circular-variant simulation. */
  pricePerUnit?: number;
  /** Caller-supplied GWP (kg CO2e per base unit), e.g. from an EPD. No default. */
  gwpPerUnit: number;
  recycledContentPct: number;
  /** EU List of Waste code, e.g. "17 08 02". */
  bdoWasteCode?: string;
  bdoCategoryName?: string;
  /** Baseline waste quantity under a caller-supplied norm (e.g. Polish KNR). */
  knrWasteQty?: number;
  /** Actual waste quantity after nesting/FEFO/DP optimisation. */
  optimizedWasteQty?: number;
  /** Quantity taken from leftover inventory or pre-demolition audit. */
  reusedQty?: number;
  reusedMassKg?: number;
  /** Wrapper/packaging waste mass, reported under its own BDO code. */
  packagingWasteKg?: number;
  packagingBdoCode?: string;
  conditionGrade?: ConditionGrade;
  /** True when the element is preserved/refurbished in place (CRI numerator). */
  preserved?: boolean;
  /** Embodied carbon avoided, when the line already knows its saving. */
  savedCarbonKg?: number;
  savedPurchaseCost?: number;
  /** Optional eco/legal metric: recyclability score 0-100. */
  recyclabilityScore?: number;
  /** Caller-supplied density to derive mass when `massKg` is zero. */
  densityKgPerUnit?: number;
}

export interface CircularProjectInput {
  materials: CircularMaterialLine[];
  /** Total project mass for the CRI denominator; defaults to sum of line masses. */
  totalProjectMassKg?: number;
  /** Mass of preserved/reused elements for CRI (defaults to preserved lines). */
  preservedMassKg?: number;
  /** Optional waste-penalty already applied downstream. */
  savedPurchaseCost?: number;
}

export interface ResolveBuckets {
  optimize: {
    knrWasteMassKg: number;
    optimizedWasteMassKg: number;
    reducedMassKg: number;
    reducedPct: number;
    reusedOffCutsCount: number;
  };
  loop: {
    reusedMassKg: number;
    financialSavings: number;
  };
  exchange: {
    totalEmbodiedCarbonKg: number;
    savedCarbonKg: number;
    weightedRecycledPct: number;
  };
  virtualize: {
    divertedWasteKg: number;
    divertedPct: number;
    breeamReady: boolean;
    leedReady: boolean;
    csrdReady: boolean;
  };
}

export interface CircularProjectMetrics {
  totalMassKg: number;
  totalEmbodiedCarbonKg: number;
  savedCarbonKg: number;
  weightedRecycledPct: number;
  circularReuseIndexPct: number;
  baselineKnrWasteKg: number;
  optimizedWasteKg: number;
  divertedWasteKg: number;
  financialSavingsAmount: number;
  bdoBreakdown: Record<string, BdoEntry>;
  resolve: ResolveBuckets;
  csrd: {
    e5_4RecycledContentPct: number;
    e5_4RecycledMassKg: number;
    e5_5WasteGeneratedKg: number;
    e5_5WasteDivertedKg: number;
    e5_5DivertedPct: number;
  };
  wasteReductionPct: number;
}

/**
 * Algorithm 4 — aggregate the whole project: embodied carbon from the
 * caller's GWP factors, avoided carbon, waste ledger by EU List of Waste code,
 * Circular Reuse Index, and indicative screening flags inspired by CSRD ESRS
 * E5 / BREEAM Wst 01 / LEED v4.1 MR (see `EXAMPLE_READINESS_THRESHOLDS`).
 */
export function calculateCircularProjectSummary(
  input: CircularProjectInput,
): CircularProjectMetrics {
  let totalMassKg = 0;
  let totalEmbodiedCarbonKg = 0;
  let savedCarbonKg = 0;
  let weightedRecycledMass = 0;
  let baselineKnrWasteKg = 0;
  let optimizedWasteKg = 0;
  let reusedMassKg = 0;
  let financialSavings = input.savedPurchaseCost ?? 0;
  let preservedMassKg = 0;
  const bdoBreakdown: Record<string, BdoEntry> = {};

  const addWaste = (
    code: string | undefined,
    massKg: number,
    reducedKg = 0,
  ) => {
    if (!Number.isFinite(massKg) || massKg <= 0) return;
    const resolvedCode = code && BDO_WASTE_CATALOG[code] ? code : DEFAULT_BDO_CODE;
    const catalog = BDO_WASTE_CATALOG[resolvedCode];
    const existing = bdoBreakdown[resolvedCode];
    if (existing) {
      existing.massKg += massKg;
      existing.reducedMassKg = (existing.reducedMassKg ?? 0) + reducedKg;
    } else {
      bdoBreakdown[resolvedCode] = {
        code: resolvedCode,
        name: catalog.name,
        massKg,
        reducedMassKg: reducedKg,
        disposal: catalog.disposal,
        recoveryCode: catalog.recoveryCode,
      };
    }
  };

  for (const line of input.materials) {
    const density = line.densityKgPerUnit ?? DEFAULT_DENSITY_KG_PER_UNIT;
    const lineMassKg =
      line.massKg > 0 ? line.massKg : Math.max(0, line.quantity) * density;

    totalMassKg += lineMassKg;
    totalEmbodiedCarbonKg += Math.max(0, line.quantity) * line.gwpPerUnit;
    weightedRecycledMass += lineMassKg * (clampPct(line.recycledContentPct) / 100);

    const knrWaste = Math.max(0, line.knrWasteQty ?? 0) * density;
    const optimizedWaste = Math.max(0, line.optimizedWasteQty ?? 0) * density;
    baselineKnrWasteKg += knrWaste;
    optimizedWasteKg += optimizedWaste;

    const reusedMass = Math.max(
      0,
      line.reusedMassKg ?? Math.max(0, line.reusedQty ?? 0) * density,
    );
    reusedMassKg += reusedMass;

    if (line.preserved) {
      preservedMassKg += Math.max(lineMassKg, reusedMass);
    }

    savedCarbonKg +=
      line.savedCarbonKg ??
      Math.max(0, line.reusedQty ?? 0) * line.gwpPerUnit;

    const lineSavings = line.savedPurchaseCost ?? 0;
    if (lineSavings > 0) financialSavings += lineSavings;

    addWaste(
      line.bdoWasteCode,
      optimizedWaste > 0 ? optimizedWaste : knrWaste,
      Math.max(0, knrWaste - optimizedWaste),
    );
    if (line.packagingWasteKg && line.packagingWasteKg > 0) {
      addWaste(line.packagingBdoCode, line.packagingWasteKg);
    }
  }

  const optimizedWasteFromLines = optimizedWasteKg;
  // Packaging never existed in the KNR baseline; add it to the optimised total.
  for (const entry of Object.values(bdoBreakdown)) {
    if (entry.code.startsWith("15 ")) {
      optimizedWasteKg += entry.massKg;
    }
  }

  const divisorMass = input.totalProjectMassKg ?? totalMassKg;
  const preservedDenominator = divisorMass > 0 ? divisorMass : totalMassKg;
  const preservedNumerator = input.preservedMassKg ?? preservedMassKg;
  const circularReuseIndexPct =
    preservedDenominator > 0
      ? clampPct((preservedNumerator / preservedDenominator) * 100)
      : 0;

  const weightedRecycledPct =
    totalMassKg > 0 ? clampPct((weightedRecycledMass / totalMassKg) * 100) : 0;

  const divertedWasteKg = Math.max(0, baselineKnrWasteKg - optimizedWasteFromLines);
  const totalWasteBaseline = baselineKnrWasteKg;
  const divertedPct =
    totalWasteBaseline > 0 ? clampPct((divertedWasteKg / totalWasteBaseline) * 100) : 0;
  const wasteReductionPct =
    baselineKnrWasteKg > 0
      ? clampPct(((baselineKnrWasteKg - optimizedWasteFromLines) / baselineKnrWasteKg) * 100)
      : 0;

  const resolve: ResolveBuckets = {
    optimize: {
      knrWasteMassKg: round2(baselineKnrWasteKg),
      optimizedWasteMassKg: round2(optimizedWasteFromLines),
      reducedMassKg: round2(divertedWasteKg),
      reducedPct: round2(wasteReductionPct),
      reusedOffCutsCount: 0,
    },
    loop: {
      reusedMassKg: round2(reusedMassKg),
      financialSavings: round2(financialSavings),
    },
    exchange: {
      totalEmbodiedCarbonKg: round2(totalEmbodiedCarbonKg),
      savedCarbonKg: round2(savedCarbonKg),
      weightedRecycledPct: round2(weightedRecycledPct),
    },
    virtualize: {
      divertedWasteKg: round2(divertedWasteKg),
      divertedPct: round2(divertedPct),
      // Indicative screening only; see EXAMPLE_READINESS_THRESHOLDS.
      breeamReady: divertedPct >= EXAMPLE_READINESS_THRESHOLDS.breeamMinDivertedPct,
      leedReady:
        divertedPct >= EXAMPLE_READINESS_THRESHOLDS.leedMinDivertedPct &&
        weightedRecycledPct >= EXAMPLE_READINESS_THRESHOLDS.leedMinRecycledPct,
      csrdReady: totalMassKg > 0 && Object.keys(bdoBreakdown).length > 0,
    },
  };

  return {
    totalMassKg: round2(totalMassKg),
    totalEmbodiedCarbonKg: round2(totalEmbodiedCarbonKg),
    savedCarbonKg: round2(savedCarbonKg),
    weightedRecycledPct: round2(weightedRecycledPct),
    circularReuseIndexPct: round2(circularReuseIndexPct),
    baselineKnrWasteKg: round2(baselineKnrWasteKg),
    optimizedWasteKg: round2(optimizedWasteKg),
    divertedWasteKg: round2(divertedWasteKg),
    financialSavingsAmount: round2(financialSavings),
    bdoBreakdown,
    resolve,
    csrd: {
      e5_4RecycledContentPct: round2(weightedRecycledPct),
      e5_4RecycledMassKg: round2(weightedRecycledMass),
      e5_5WasteGeneratedKg: round2(optimizedWasteKg),
      e5_5WasteDivertedKg: round2(divertedWasteKg),
      e5_5DivertedPct: round2(divertedPct),
    },
    wasteReductionPct: round2(wasteReductionPct),
  };
}

// Circular (low-carbon) proposal variant

export interface CircularSubstituteInput {
  materialId: string;
  substituteMaterialId: string;
  substituteName: string;
  /** Price per unit of the circular substitute (currency). */
  substitutePricePerUnit: number;
  substituteGwpPerUnit: number;
  substituteRecycledContentPct: number;
}

export interface CircularVariantLine {
  materialId: string;
  materialName: string;
  quantity: number;
  unit: string;
  baselinePricePerUnit: number;
  baselineGwpPerUnit: number;
  baselineRecycledContentPct: number;
  massKg: number;
  substituteName: string;
  substitutePricePerUnit: number;
  substituteGwpPerUnit: number;
  substituteRecycledContentPct: number;
  deltaCost: number;
  deltaCarbonKg: number;
}

export interface CircularVariantResult {
  lines: CircularVariantLine[];
  baselineCost: number;
  circularCost: number;
  deltaCost: number;
  baselineCarbonKg: number;
  circularCarbonKg: number;
  deltaCarbonKg: number;
  deltaCarbonPct: number;
  baselineRecycledPct: number;
  circularRecycledPct: number;
  /** Carbon saved per currency unit spent (higher is better). */
  ecoEfficiency: number;
}

/**
 * Simulate swapping base materials for caller-declared circular substitutes
 * and report ΔCO2e, Δcost and the new recycled-content share. All prices and
 * GWP factors are caller-supplied.
 */
export function simulateCircularVariant(
  materials: CircularMaterialLine[],
  substitutes: CircularSubstituteInput[],
): CircularVariantResult {
  const substituteById = new Map(substitutes.map((s) => [s.materialId, s]));

  let baselineCost = 0;
  let circularCost = 0;
  let baselineCarbonKg = 0;
  let circularCarbonKg = 0;
  let baselineRecycledMass = 0;
  let circularRecycledMass = 0;
  let totalMass = 0;
  const lines: CircularVariantLine[] = [];

  for (const material of materials) {
    const quantity = Math.max(0, material.quantity);
    const substitute = substituteById.get(material.materialId);
    const density = material.densityKgPerUnit ?? DEFAULT_DENSITY_KG_PER_UNIT;
    const massKg = material.massKg > 0 ? material.massKg : quantity * density;

    const basePrice = material.pricePerUnit ?? 0;
    const lineBaselineCost = quantity * basePrice;
    const lineBaselineCarbon = quantity * material.gwpPerUnit;

    baselineCost += lineBaselineCost;
    baselineCarbonKg += lineBaselineCarbon;
    baselineRecycledMass += (massKg * clampPct(material.recycledContentPct)) / 100;
    totalMass += massKg;

    if (!substitute) {
      circularCost += lineBaselineCost;
      circularCarbonKg += lineBaselineCarbon;
      circularRecycledMass += (massKg * clampPct(material.recycledContentPct)) / 100;
      continue;
    }

    const lineCircularCost = quantity * substitute.substitutePricePerUnit;
    const lineCircularCarbon = quantity * substitute.substituteGwpPerUnit;

    circularCost += lineCircularCost;
    circularCarbonKg += lineCircularCarbon;
    circularRecycledMass += (massKg * clampPct(substitute.substituteRecycledContentPct)) / 100;

    lines.push({
      materialId: material.materialId,
      materialName: material.materialName,
      quantity,
      unit: material.unit,
      baselinePricePerUnit: basePrice,
      baselineGwpPerUnit: material.gwpPerUnit,
      baselineRecycledContentPct: material.recycledContentPct,
      massKg,
      substituteName: substitute.substituteName,
      substitutePricePerUnit: substitute.substitutePricePerUnit,
      substituteGwpPerUnit: substitute.substituteGwpPerUnit,
      substituteRecycledContentPct: substitute.substituteRecycledContentPct,
      deltaCost: lineCircularCost - lineBaselineCost,
      deltaCarbonKg: lineCircularCarbon - lineBaselineCarbon,
    });
  }

  const deltaCarbonKg = circularCarbonKg - baselineCarbonKg;
  const deltaCost = circularCost - baselineCost;
  const deltaCarbonPct =
    baselineCarbonKg > 0 ? (deltaCarbonKg / baselineCarbonKg) * 100 : 0;

  return {
    lines,
    baselineCost: round2(baselineCost),
    circularCost: round2(circularCost),
    deltaCost: round2(deltaCost),
    baselineCarbonKg: round2(baselineCarbonKg),
    circularCarbonKg: round2(circularCarbonKg),
    deltaCarbonKg: round2(deltaCarbonKg),
    deltaCarbonPct: round2(deltaCarbonPct),
    baselineRecycledPct:
      totalMass > 0 ? round2((baselineRecycledMass / totalMass) * 100) : 0,
    circularRecycledPct:
      totalMass > 0 ? round2((circularRecycledMass / totalMass) * 100) : 0,
    // kg CO2e saved per currency unit of additional spend; 0 when spend is flat.
    ecoEfficiency:
      Math.abs(deltaCost) > 1e-9 ? round2(-deltaCarbonKg / deltaCost) : 0,
  };
}

/**
 * B2B exchange viability: only worth hauling a surplus lot when the carbon cost
 * of transport is below the embodied carbon recovered.
 */
export function evaluateB2BExchangeViability(input: {
  massKg: number;
  distanceKm: number;
  gwpPerKg: number;
  /** kg CO2e per tonne-km; defaults to EXAMPLE_TRANSPORT_FACTOR_KG_CO2E_PER_TONNE_KM. */
  transportFactorKgCo2PerTonneKm?: number;
}): {
  recoveredCarbonKg: number;
  transportCarbonKg: number;
  netSavingKg: number;
  viable: boolean;
} {
  const factor =
    input.transportFactorKgCo2PerTonneKm ?? EXAMPLE_TRANSPORT_FACTOR_KG_CO2E_PER_TONNE_KM;
  const recoveredCarbonKg = Math.max(0, input.massKg) * Math.max(0, input.gwpPerKg);
  const transportCarbonKg =
    (Math.max(0, input.massKg) / 1000) * Math.max(0, input.distanceKm) * factor;
  const netSavingKg = recoveredCarbonKg - transportCarbonKg;
  return {
    recoveredCarbonKg: round2(recoveredCarbonKg),
    transportCarbonKg: round2(transportCarbonKg),
    netSavingKg: round2(netSavingKg),
    viable: netSavingKg > 0,
  };
}

// Helpers

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}
