import { getStartsLabel, isBeforeAvailable } from './project-availability';

describe('getStartsLabel', () => {
  it('labels a project that opens for time later', () => {
    expect(getStartsLabel({ available_from: '2027-01-01' }, '2026-12-11')).toBe('Starts Jan 1, 2027');
  });

  it('has no label once the day arrives, or with no date', () => {
    expect(getStartsLabel({ available_from: '2027-01-01' }, '2027-01-01')).toBeNull();
    expect(getStartsLabel({ available_from: null }, '2026-12-11')).toBeNull();
    expect(getStartsLabel({}, '2026-12-11')).toBeNull();
  });
});

describe('isBeforeAvailable', () => {
  it('is true only for dates before the start day', () => {
    const project = { available_from: '2027-01-01' };
    expect(isBeforeAvailable(project, '2026-12-31')).toBe(true);
    expect(isBeforeAvailable(project, '2027-01-01')).toBe(false);
    expect(isBeforeAvailable({}, '2026-12-31')).toBe(false);
  });
});
