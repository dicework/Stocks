/**
 * Risk and position sizing.
 *
 * Everything here is deterministic arithmetic. No model output reaches this file:
 * how much to buy and where the stop sits must not depend on what an LLM thought
 * of the story. Scores decide *whether* a trade is a candidate; this decides the size.
 */

export type Side = "long" | "short";

export interface SizingInput {
  /** Account equity in account currency. */
  equity: number;
  /** Fraction of equity risked if the stop is hit, in percent (e.g. 1 for 1%). */
  riskPerTradePct: number;
  entry: number;
  stop: number;
  side: Side;
  /** Cap on a single position's notional, in percent of buying power (equity x leverage). */
  maxPositionPct: number;
  /**
   * Buying power per unit of equity: 1 for a cash account, 2 for a typical US margin
   * account. It scales the notional caps only. Per-trade and portfolio risk stay
   * fractions of equity, because they describe what is lost if the stops are hit.
   */
  leverage?: number;
  /** Buying power not already used by open positions, in account currency. */
  buyingPowerLeft?: number;
  /** Cap on total open risk across all positions, in percent of equity. */
  maxPortfolioHeatPct: number;
  /** Open risk already committed by existing positions, in percent of equity. */
  currentHeatPct: number;
  /** Average daily dollar volume of the symbol, used to cap market impact. */
  advDollar: number;
  /** Share of ADV we are willing to be, in percent. */
  maxAdvParticipationPct: number;
  /** Tradable lot size; 1 for US equities. */
  lotSize?: number;
}

/** Which cap determined the final size. Surfaced so the dashboard can explain it. */
export type SizingConstraint = "risk" | "position" | "liquidity" | "heat" | "buying-power";

export interface SizingResult {
  shares: number;
  notional: number;
  riskPerShare: number;
  /** Actual currency at risk: shares * riskPerShare. */
  riskAmount: number;
  /** Actual risk as a percent of equity, after rounding down to whole lots. */
  riskPct: number;
  /** The binding constraint. */
  constraint: SizingConstraint;
  /** Set when no tradable position survives the caps. */
  rejectedReason?: string;
}

function requirePositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number, got ${value}`);
  }
}

function requireNonNegative(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number, got ${value}`);
  }
}

/**
 * Risk per share: the loss taken on one share if the stop fills exactly.
 * Long stops sit below entry, short stops above; anything else is a malformed trade.
 */
export function riskPerShare(entry: number, stop: number, side: Side): number {
  requirePositive(entry, "entry");
  requirePositive(stop, "stop");
  const risk = side === "long" ? entry - stop : stop - entry;
  if (risk <= 0) {
    throw new Error(
      `${side} stop ${stop} is on the wrong side of entry ${entry}; risk per share would be ${risk}`,
    );
  }
  return risk;
}

/**
 * Position size, bound by whichever cap binds first:
 *   1. per-trade risk         -- riskPerTradePct of equity divided by risk per share
 *   2. position concentration -- maxPositionPct of buying power divided by entry price
 *   3. portfolio heat         -- remaining total open risk budget
 *   4. liquidity              -- maxAdvParticipationPct of average daily dollar volume
 *   5. buying power           -- what is left after open positions
 *
 * Leverage enters only through 2 and 5, so it can make a position larger in
 * dollars but never lets the loss at the stop exceed the risk budget.
 *
 * Share counts are floored to whole lots, so realised risk is always at or below
 * the requested budget, never above it.
 */
export function sizePosition(input: SizingInput): SizingResult {
  const {
    equity,
    riskPerTradePct,
    entry,
    stop,
    side,
    maxPositionPct,
    maxPortfolioHeatPct,
    currentHeatPct,
    advDollar,
    maxAdvParticipationPct,
  } = input;
  const lotSize = input.lotSize ?? 1;
  const leverage = input.leverage ?? 1;
  const buyingPowerLeft = input.buyingPowerLeft ?? Number.POSITIVE_INFINITY;

  requirePositive(equity, "equity");
  requirePositive(riskPerTradePct, "riskPerTradePct");
  requirePositive(maxPositionPct, "maxPositionPct");
  requirePositive(maxPortfolioHeatPct, "maxPortfolioHeatPct");
  requireNonNegative(currentHeatPct, "currentHeatPct");
  requireNonNegative(advDollar, "advDollar");
  requirePositive(maxAdvParticipationPct, "maxAdvParticipationPct");
  requirePositive(lotSize, "lotSize");
  if (!Number.isFinite(leverage) || leverage < 1) throw new Error(`leverage must be 1 or more, got ${leverage}`);
  if (Number.isNaN(buyingPowerLeft) || buyingPowerLeft < 0) {
    throw new Error(`buyingPowerLeft must not be negative, got ${buyingPowerLeft}`);
  }

  const perShare = riskPerShare(entry, stop, side);

  const byRisk = (equity * (riskPerTradePct / 100)) / perShare;
  const byPosition = (equity * leverage * (maxPositionPct / 100)) / entry;
  const heatLeftPct = Math.max(0, maxPortfolioHeatPct - currentHeatPct);
  const byHeat = (equity * (heatLeftPct / 100)) / perShare;
  const byLiquidity = (advDollar * (maxAdvParticipationPct / 100)) / entry;
  const byBuyingPower = buyingPowerLeft / entry;

  const caps: Array<[SizingConstraint, number]> = [
    ["risk", byRisk],
    ["position", byPosition],
    ["heat", byHeat],
    ["liquidity", byLiquidity],
    ["buying-power", byBuyingPower],
  ];

  let constraint: SizingConstraint = "risk";
  let rawShares = Number.POSITIVE_INFINITY;
  for (const [name, value] of caps) {
    if (value < rawShares) {
      rawShares = value;
      constraint = name;
    }
  }

  const shares = Math.floor(rawShares / lotSize) * lotSize;
  const riskAmount = shares * perShare;

  const result: SizingResult = {
    shares,
    notional: shares * entry,
    riskPerShare: perShare,
    riskAmount,
    riskPct: (riskAmount / equity) * 100,
    constraint,
  };

  if (shares < lotSize) {
    return {
      ...result,
      rejectedReason:
        heatLeftPct === 0
          ? "portfolio heat budget is fully used"
          : `${constraint} cap allows less than one lot at this stop distance`,
    };
  }
  return result;
}

/** Reward-to-risk ratio of a planned trade: how many R the target is worth. */
export function rewardToRisk(entry: number, stop: number, target: number, side: Side): number {
  const perShare = riskPerShare(entry, stop, side);
  const reward = side === "long" ? target - entry : entry - target;
  return reward / perShare;
}

/**
 * Realised R multiple of a closed trade: profit expressed in units of the risk
 * originally taken. -1 means the stop was hit exactly; +2 means twice the risk was made.
 */
export function rMultiple(entry: number, stop: number, exit: number, side: Side): number {
  const perShare = riskPerShare(entry, stop, side);
  const pnl = side === "long" ? exit - entry : entry - exit;
  return pnl / perShare;
}

export interface StopPlan {
  stop: number;
  /** Which rule produced the stop, for the "why" panel. */
  basis: "structure" | "atr" | "max-distance" | "min-distance";
  /** Stop distance as a percent of entry. */
  distancePct: number;
}

export interface StopInput {
  entry: number;
  atr: number;
  side: Side;
  /** Nearest confirmed swing level beyond the entry, if one exists. */
  structureLevel?: number | null;
  /** ATR multiple used when no usable structure level exists. Typical 1.5 - 3. */
  atrMultiple?: number;
  /** Extra room beyond the structure level, as a multiple of ATR. */
  structureBufferAtr?: number;
  /** Hard cap on stop distance as a percent of entry. */
  maxStopPct?: number;
  /**
   * Floor on stop distance as a percent of entry. A stop inside the spread and
   * normal intraday noise is not a stop, it is a guaranteed exit.
   */
  minStopPct?: number;
  /**
   * "tighter" (default): the structure level only when it is closer than the ATR stop.
   * "always": the structure level whenever it is usable, for trades whose idea is
   * that this very level holds, such as buying a correction above its low.
   */
  structurePreference?: "tighter" | "always";
}

/**
 * Places a protective stop.
 *
 * Preference order: just beyond the nearest confirmed swing level, else an ATR
 * multiple. The result is then clamped into [minStopPct, maxStopPct] of entry —
 * too wide converts a small loss into a large one, too tight gets taken out by
 * noise before the idea has a chance.
 */
export function planStop(input: StopInput): StopPlan {
  const { entry, atr, side } = input;
  const atrMultiple = input.atrMultiple ?? 2;
  const buffer = input.structureBufferAtr ?? 0.25;
  const maxStopPct = input.maxStopPct ?? 12;
  const minStopPct = input.minStopPct ?? 0.5;

  requirePositive(entry, "entry");
  requireNonNegative(atr, "atr");
  requirePositive(atrMultiple, "atrMultiple");
  requirePositive(maxStopPct, "maxStopPct");
  requirePositive(minStopPct, "minStopPct");
  if (minStopPct >= maxStopPct) {
    throw new Error(`planStop: minStopPct ${minStopPct} must be below maxStopPct ${maxStopPct}`);
  }

  const atrStop = side === "long" ? entry - atrMultiple * atr : entry + atrMultiple * atr;

  let stop = atrStop;
  let basis: StopPlan["basis"] = "atr";

  const level = input.structureLevel;
  if (level !== null && level !== undefined && Number.isFinite(level)) {
    const structureStop = side === "long" ? level - buffer * atr : level + buffer * atr;
    const valid = side === "long" ? structureStop < entry : structureStop > entry;
    // Use structure only when it is the tighter of the two: a swing level further
    // away than the ATR stop is not protection, it is a wider bet. The exception is
    // a trade built on that level holding, where a stop short of it is noise.
    const tighter = side === "long" ? structureStop > atrStop : structureStop < atrStop;
    if (valid && (tighter || input.structurePreference === "always")) {
      stop = structureStop;
      basis = "structure";
    }
  }

  const farStop = side === "long" ? entry * (1 - maxStopPct / 100) : entry * (1 + maxStopPct / 100);
  const nearStop = side === "long" ? entry * (1 - minStopPct / 100) : entry * (1 + minStopPct / 100);

  if (side === "long" ? stop < farStop : stop > farStop) {
    stop = farStop;
    basis = "max-distance";
  } else if (side === "long" ? stop > nearStop : stop < nearStop) {
    stop = nearStop;
    basis = "min-distance";
  }

  return {
    stop,
    basis,
    distancePct: (Math.abs(entry - stop) / entry) * 100,
  };
}

export interface TargetPlan {
  target: number;
  rr: number;
  /** True when a confirmed level ahead forced the target lower than the R multiple asked for. */
  cappedByStructure: boolean;
}

/**
 * Projects a target at `rrMultiple` times the risk, pulled back to just inside a
 * confirmed level in the way if one sits closer. A target on the far side of known
 * resistance is a target the trade rarely reaches.
 */
export function planTarget(
  entry: number,
  stop: number,
  side: Side,
  rrMultiple: number,
  levelAhead?: number | null,
  levelBufferPct = 0.5,
): TargetPlan {
  requirePositive(rrMultiple, "rrMultiple");
  const perShare = riskPerShare(entry, stop, side);
  const projected = side === "long" ? entry + rrMultiple * perShare : entry - rrMultiple * perShare;

  let target = projected;
  let cappedByStructure = false;
  if (levelAhead !== null && levelAhead !== undefined && Number.isFinite(levelAhead)) {
    const inside =
      side === "long"
        ? levelAhead * (1 - levelBufferPct / 100)
        : levelAhead * (1 + levelBufferPct / 100);
    const blocks = side === "long" ? inside < projected : inside > projected;
    const beyondEntry = side === "long" ? inside > entry : inside < entry;
    if (blocks && beyondEntry) {
      target = inside;
      cappedByStructure = true;
    }
  }

  // Uncapped, the target sits at exactly rrMultiple risks by construction. Recomputing
  // it as (target - entry) / risk can round to 1.9999999999999996 and fail a 2R rule.
  const rr = cappedByStructure ? rewardToRisk(entry, stop, target, side) : rrMultiple;
  return { target, rr, cappedByStructure };
}
