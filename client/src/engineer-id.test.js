import { getNextEngineerId, findEngineerIdOwner } from './engineer-id';

describe('getNextEngineerId', () => {
  it('returns ENG-001 when nobody has an ID yet', () => {
    expect(getNextEngineerId([])).toBe('ENG-001');
    expect(getNextEngineerId([{ engineer_id: null }, { engineer_id: '' }])).toBe('ENG-001');
  });

  it('adds one to the largest number, not the last in the list', () => {
    const users = [{ engineer_id: 'ENG-033' }, { engineer_id: 'ENG-007' }, { engineer_id: 'ENG-032' }];
    expect(getNextEngineerId(users)).toBe('ENG-034');
  });

  it('pads to three digits and grows past 999', () => {
    expect(getNextEngineerId([{ engineer_id: 'ENG-009' }])).toBe('ENG-010');
    expect(getNextEngineerId([{ engineer_id: 'ENG-999' }])).toBe('ENG-1000');
  });

  it('ignores IDs that do not follow the ENG-nnn pattern', () => {
    const users = [{ engineer_id: 'ENG-004' }, { engineer_id: 'CONTRACTOR-900' }, { engineer_id: '12345' }];
    expect(getNextEngineerId(users)).toBe('ENG-005');
  });

  it('accepts lower case and stray spaces', () => {
    expect(getNextEngineerId([{ engineer_id: ' eng-012 ' }])).toBe('ENG-013');
  });
});

describe('findEngineerIdOwner', () => {
  const users = [
    { id: 1, name: 'Ann', engineer_id: 'ENG-032' },
    { id: 2, name: 'Bob', engineer_id: 'ENG-033' },
    { id: 3, name: 'Cy', engineer_id: null },
  ];

  it('finds someone else already using the ID', () => {
    expect(findEngineerIdOwner(users, 'ENG-032', null)).toEqual(users[0]);
  });

  it('ignores case and stray spaces', () => {
    expect(findEngineerIdOwner(users, ' eng-033 ', null)).toEqual(users[1]);
  });

  it('does not count the person being edited', () => {
    expect(findEngineerIdOwner(users, 'ENG-032', 1)).toBeUndefined();
  });

  it('returns nothing for a blank or unused ID', () => {
    expect(findEngineerIdOwner(users, '', null)).toBeUndefined();
    expect(findEngineerIdOwner(users, null, null)).toBeUndefined();
    expect(findEngineerIdOwner(users, 'ENG-099', null)).toBeUndefined();
  });
});
