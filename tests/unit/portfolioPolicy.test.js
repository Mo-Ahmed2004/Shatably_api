import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ROLES } from '../../src/utils/constants.js';
import { isPortfolioOwner } from '../../src/policies/portfolio.js';

const item = {
  pid: 'item-1',
  contractPortfolio: { contract: { application: { provider_id: 'prov-1' } } },
};

describe('portfolioPolicy', () => {
  it('isPortfolioOwner is true only for the provider of the contract', () => {
    assert.equal(isPortfolioOwner({ u_id: 'prov-1', role: ROLES.PROVIDER }, item), true);
    assert.equal(isPortfolioOwner({ u_id: 'prov-2', role: ROLES.PROVIDER }, item), false);
    assert.equal(isPortfolioOwner({ u_id: 'prov-1', role: ROLES.CLIENT }, item), false);
    assert.equal(isPortfolioOwner({ u_id: 'admin-1', role: ROLES.ADMIN }, item), false);
  });

  it('fails closed on a missing viewer, item or contract link', () => {
    const provider = { u_id: 'prov-1', role: ROLES.PROVIDER };
    assert.equal(isPortfolioOwner(undefined, item), false);
    assert.equal(isPortfolioOwner(provider, null), false);
    assert.equal(isPortfolioOwner(provider, { pid: 'item-1', contractPortfolio: null }), false);
  });
});
