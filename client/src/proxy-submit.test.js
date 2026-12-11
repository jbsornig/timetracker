import { canSubmitAsOwner, getProxySubmittableDrafts, submitDrafts } from './proxy-submit';

const PIOTR = { id: 78, name: 'Piotr Gawron' };

const TIMESHEETS = [
  { id: 1, user_id: 78, status: 'draft', project_type: 'piece_rate' },
  { id: 2, user_id: 78, status: 'draft', project_type: 'fixed_price' },
  { id: 3, user_id: 78, status: 'draft', project_type: 'hourly' },
  { id: 4, user_id: 78, status: 'submitted', project_type: 'piece_rate' },
  { id: 5, user_id: 72, status: 'draft', project_type: 'piece_rate' },
];

describe('canSubmitAsOwner', () => {
  it('lets an engineer submit their own rows', () => {
    expect(canSubmitAsOwner(TIMESHEETS[0], { isAdmin: false, actingAs: null })).toBe(true);
  });

  it('lets an admin in proxy mode submit only that engineer\'s rows', () => {
    expect(canSubmitAsOwner(TIMESHEETS[0], { isAdmin: true, actingAs: PIOTR })).toBe(true);
    expect(canSubmitAsOwner(TIMESHEETS[4], { isAdmin: true, actingAs: PIOTR })).toBe(false);
  });

  it('does not offer it to an admin outside proxy mode', () => {
    expect(canSubmitAsOwner(TIMESHEETS[0], { isAdmin: true, actingAs: null })).toBe(false);
  });

  it('matches ids given as strings', () => {
    expect(canSubmitAsOwner({ user_id: '78' }, { isAdmin: true, actingAs: { id: 78 } })).toBe(true);
  });
});

describe('getProxySubmittableDrafts', () => {
  it('picks the engineer\'s piece-rate and fixed-price drafts only', () => {
    expect(getProxySubmittableDrafts(TIMESHEETS, PIOTR).map(ts => ts.id)).toEqual([1, 2]);
  });

  it('is empty outside proxy mode', () => {
    expect(getProxySubmittableDrafts(TIMESHEETS, null)).toEqual([]);
  });
});

describe('submitDrafts', () => {
  it('submits every draft and reports the ones that failed', async () => {
    const submitted = [];
    const submitOne = async (id) => {
      if (id === 2) throw new Error('This would exceed the PO budget');
      submitted.push(id);
    };
    const result = await submitDrafts([{ id: 1 }, { id: 2 }, { id: 7 }], submitOne);
    expect(submitted).toEqual([1, 7]);
    expect(result.submitted).toBe(2);
    expect(result.failures).toEqual([{ draft: { id: 2 }, message: 'This would exceed the PO budget' }]);
  });
});
