import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { summarizeDealingRules } from '../src/ig/dealing-rules.js';

describe('summarizeDealingRules', () => {
  it('extracts minimum stop distances and the snapshot', () => {
    const summary = summarizeDealingRules({
      instrument: {
        epic: 'IX.D.FTSE.DAILY.IP',
        name: 'FTSE 100',
        expiry: 'DFB',
        type: 'INDICES',
        currencies: [{ code: 'GBP', isDefault: true }]
      },
      dealingRules: {
        minDealSize: { unit: 'POINTS', value: 0.5 },
        minNormalStopOrLimitDistance: { unit: 'POINTS', value: 8 },
        minControlledRiskStopDistance: { unit: 'POINTS', value: 12 },
        minStepDistance: { unit: 'POINTS', value: 1 },
        trailingStopsPreference: 'AVAILABLE'
      },
      snapshot: { marketStatus: 'TRADEABLE', bid: 8000.2, offer: 8001.4, decimalPlacesFactor: 1 }
    });
    assert.equal(summary.epic, 'IX.D.FTSE.DAILY.IP');
    assert.equal(summary.minNormalStopOrLimitDistance?.value, 8);
    assert.equal(summary.minControlledRiskStopDistance?.value, 12);
    assert.equal(summary.minDealSize?.unit, 'POINTS');
    assert.equal(summary.bid, 8000.2);
    assert.equal(summary.offer, 8001.4);
    assert.equal(summary.marketStatus, 'TRADEABLE');
  });

  it('reads numeric strings on the v4 price ladder', () => {
    const summary = summarizeDealingRules({
      instrument: { epic: 'CS.D.EURUSD.CFD.IP' },
      dealingRules: { minNormalStopOrLimitDistance: { unit: 'POINTS', value: 2 } },
      snapshot: { marketStatus: 'TRADEABLE', priceLadder: [{ bid: '1.1000', ask: '1.1002' }] }
    });
    assert.equal(summary.bid, 1.1);
    assert.equal(summary.offer, 1.1002);
    assert.equal(summary.minNormalStopOrLimitDistance?.value, 2);
  });
});
