import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  diffPharmsmartDetails,
  formatPharmsmartValue,
  pharmsmartAddress,
  samePharmsmartValue,
  trackedField,
  type PharmsmartDetails,
} from './pharmsmart-details.js';

const branch = {
  name: 'Combe Down Pharmacy',
  gphcNumber: '1028845',
  address: '1 High Street, Combe Down, Bath, BA2 5EP',
  addressLine1: '1 High Street',
  addressLine2: 'Combe Down',
  locality: 'Bath',
  postcode: 'BA2 5EP',
  odsCode: null,
};

function details(overrides: Partial<PharmsmartDetails> = {}): PharmsmartDetails {
  return {
    tradingName: 'Combe Down Pharmacy',
    address1: '1 High Street',
    address2: 'Combe Down',
    address3: null,
    town: 'Bath',
    postcode: 'BA2 5EP',
    odsCode: 'FA123',
    gphcNumber: '1028845',
    ...overrides,
  };
}

describe('PharmSmart detail changes', () => {
  it('fills a blank ODS code and calls everything else the same', () => {
    assert.deepEqual(diffPharmsmartDetails(branch, details()), [
      { action: 'same', field: 'pharmacyName' },
      { action: 'same', field: 'address' },
      { action: 'fill', field: 'odsCode', proposed: 'FA123' },
      { action: 'same', field: 'gphcNumber' },
    ]);
  });

  it('ignores case, spacing and full stops in the name, the address and the postcode', () => {
    const actions = diffPharmsmartDetails({ ...branch, odsCode: 'FA123' }, details({
      tradingName: 'combe  down pharmacy.',
      address1: '1, High   Street',
      address2: 'COMBE DOWN',
      postcode: 'ba25ep',
      odsCode: 'fa 123',
      gphcNumber: '102 8845',
    }));
    assert.deepEqual(actions.map(action => action.action), ['same', 'same', 'same', 'same']);
  });

  it('proposes a real difference with both values', () => {
    const actions = diffPharmsmartDetails(branch, details({ address1: '2 Church Road', address2: null, postcode: 'BA2 5EQ', odsCode: null }));
    assert.deepEqual(actions.find(action => action.field === 'address'), {
      action: 'propose',
      field: 'address',
      current: { addressLine1: '1 High Street', addressLine2: 'Combe Down', locality: 'Bath', postcode: 'BA2 5EP' },
      proposed: { addressLine1: '2 Church Road', addressLine2: null, locality: 'Bath', postcode: 'BA2 5EQ' },
    });
    assert.equal(actions.some(action => action.field === 'odsCode'), false, 'no ODS sent is not a change');
  });

  it('reads an older branch that has only the one-line address', () => {
    const legacy = { ...branch, addressLine1: null, addressLine2: null, locality: null, postcode: null };
    const actions = diffPharmsmartDetails(legacy, details());
    assert.deepEqual(actions.find(action => action.field === 'address'), { action: 'same', field: 'address' });
  });

  it('skips an address PharmSmart sends without a first line, town or valid postcode', () => {
    assert.equal(pharmsmartAddress({ address1: '1 High Street', address2: null, address3: null, town: 'Bath', postcode: 'not a postcode' }), null);
    assert.equal(pharmsmartAddress({ address1: ' ', address2: null, address3: null, town: 'Bath', postcode: 'BA2 5EP' }), null);
    assert.deepEqual(pharmsmartAddress({ address1: 'Unit 4', address2: 'The Parade', address3: 'Combe Down', town: 'Bath', postcode: 'ba2 5ep' }), {
      addressLine1: 'Unit 4', addressLine2: 'The Parade, Combe Down', locality: 'Bath', postcode: 'BA2 5EP',
    });
  });

  it('a different GPhC is proposed, and only HHH admin decides it', () => {
    const actions = diffPharmsmartDetails(branch, details({ gphcNumber: '1099999' }));
    assert.deepEqual(actions.find(action => action.field === 'gphcNumber'), {
      action: 'propose', field: 'gphcNumber', current: '1028845', proposed: '1099999',
    });
    assert.equal(trackedField('gphcNumber')?.pharmacyMayDecide, false);
    assert.equal(trackedField('address')?.pharmacyMayDecide, true);
  });

  it('compares stored values the same way, and formats an address on one line', () => {
    const address = { addressLine1: '2 Church Road', addressLine2: null, locality: 'Bath', postcode: 'BA2 5EQ' };
    assert.equal(samePharmsmartValue('address', address, { ...address, addressLine1: '2 church road.' }), true);
    assert.equal(samePharmsmartValue('address', address, null), false);
    assert.equal(samePharmsmartValue('odsCode', 'FA123', 'fa123'), true);
    assert.equal(formatPharmsmartValue(address), '2 Church Road, Bath, BA2 5EQ');
    assert.equal(formatPharmsmartValue(null), '');
  });
});
