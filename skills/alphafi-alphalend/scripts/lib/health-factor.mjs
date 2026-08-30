// @ts-check
// Placeholder created with the guardrail model (T17a) so the `hf_after`
// evaluator's typedef resolves; the full helper lands in T20.

/**
 * @typedef {{ hf: string | null, hfDisplay: string, noDebt: boolean, utilisation: string | null, headroomUsd: string }} HealthFactorReport
 * @typedef {{ value: string, binding: "headroom" | "availableLiquidity" | "allowedBorrowAmount",
 *   components: { headroom: string, availableLiquidity: string, allowedBorrowAmount: string }, borrowFeePct: string }} MaxBorrow
 * @typedef {{ before: HealthFactorReport, after: HealthFactorReport, minHf: string, belowThreshold: boolean, availableLiquidity: string, maxBorrow?: MaxBorrow }} RiskProjection
 */
export {};
