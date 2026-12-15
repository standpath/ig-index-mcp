export interface DealingRuleValue {
  unit?: string;
  value?: number;
}

export interface DealingRulesSummary {
  epic?: string;
  name?: string;
  expiry?: string;
  instrumentType?: string;
  marketStatus?: string;
  bid?: number;
  offer?: number;
  high?: number;
  low?: number;
  decimalPlacesFactor?: number;
  scalingFactor?: number;
  currencies?: unknown;
  minDealSize?: DealingRuleValue;
  /** Minimum distance for a normal stop or limit. IG rejects tighter stops. */
  minNormalStopOrLimitDistance?: DealingRuleValue;
  /** Minimum distance when guaranteedStop is true. Wider than a normal stop. */
  minControlledRiskStopDistance?: DealingRuleValue;
  minStepDistance?: DealingRuleValue;
  maxStopOrLimitDistance?: DealingRuleValue;
  controlledRiskSpacing?: DealingRuleValue;
  trailingStopsPreference?: string;
  marketOrderPreference?: string;
  dealingRules?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function rule(value: unknown): DealingRuleValue | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const unit = text(record.unit);
  const valueNumber = num(record.value);
  if (!unit && valueNumber === undefined) return undefined;
  return { ...(unit ? { unit } : {}), ...(valueNumber !== undefined ? { value: valueNumber } : {}) };
}

/**
 * Pull the fields an order needs out of a GET /markets/{epic} payload (v3 or v4).
 * Distances are in the unit IG returns (POINTS or PERCENTAGE), not a guessed pip size.
 */
export function summarizeDealingRules(market: unknown): DealingRulesSummary {
  const root = asRecord(market) ?? {};
  const instrument = asRecord(root.instrument) ?? {};
  const rules = asRecord(root.dealingRules) ?? {};
  const snapshot = asRecord(root.snapshot) ?? {};
  const ladder = Array.isArray(snapshot.priceLadder) ? snapshot.priceLadder : [];
  const top = asRecord(ladder[0]);
  const bid = num(snapshot.bid) ?? num(top?.bid);
  const offer = num(snapshot.offer) ?? num(snapshot.ask) ?? num(top?.ask);
  return {
    epic: text(instrument.epic),
    name: text(instrument.name),
    expiry: text(instrument.expiry),
    instrumentType: text(instrument.type),
    marketStatus: text(snapshot.marketStatus),
    ...(bid !== undefined ? { bid } : {}),
    ...(offer !== undefined ? { offer } : {}),
    ...(num(snapshot.high) !== undefined ? { high: num(snapshot.high) } : {}),
    ...(num(snapshot.low) !== undefined ? { low: num(snapshot.low) } : {}),
    ...(num(snapshot.decimalPlacesFactor) !== undefined
      ? { decimalPlacesFactor: num(snapshot.decimalPlacesFactor) }
      : {}),
    ...(num(snapshot.scalingFactor) !== undefined ? { scalingFactor: num(snapshot.scalingFactor) } : {}),
    ...(instrument.currencies !== undefined ? { currencies: instrument.currencies } : {}),
    ...(rule(rules.minDealSize) ? { minDealSize: rule(rules.minDealSize) } : {}),
    ...(rule(rules.minNormalStopOrLimitDistance)
      ? { minNormalStopOrLimitDistance: rule(rules.minNormalStopOrLimitDistance) }
      : {}),
    ...(rule(rules.minControlledRiskStopDistance)
      ? { minControlledRiskStopDistance: rule(rules.minControlledRiskStopDistance) }
      : {}),
    ...(rule(rules.minStepDistance) ? { minStepDistance: rule(rules.minStepDistance) } : {}),
    ...(rule(rules.maxStopOrLimitDistance) ? { maxStopOrLimitDistance: rule(rules.maxStopOrLimitDistance) } : {}),
    ...(rule(rules.controlledRiskSpacing) ? { controlledRiskSpacing: rule(rules.controlledRiskSpacing) } : {}),
    ...(text(rules.trailingStopsPreference) ? { trailingStopsPreference: text(rules.trailingStopsPreference) } : {}),
    ...(text(rules.marketOrderPreference) ? { marketOrderPreference: text(rules.marketOrderPreference) } : {}),
    ...(Object.keys(rules).length > 0 ? { dealingRules: rules } : {})
  };
}
