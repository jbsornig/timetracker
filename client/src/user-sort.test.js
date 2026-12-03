import { sortUsers, nextSort, USER_SORT_COLUMNS } from './user-sort';

const ann = { id: 1, name: 'Ann Zed', email: 'zed@x.com', engineer_id: 'ENG-010', has_banking: true, holiday_pay_eligible: 1, holiday_pay_rate: 20, last_login: '2026-11-01 10:00:00' };
const bob = { id: 2, name: 'bob Young', email: 'amy@x.com', engineer_id: 'ENG-002', has_banking: false, holiday_pay_eligible: 0, holiday_pay_rate: 0, last_login: null };
const cy = { id: 3, name: 'Cy Xu', email: 'mid@x.com', engineer_id: null, has_banking: true, holiday_pay_eligible: 1, holiday_pay_rate: 35, last_login: '2026-12-01 08:00:00' };
const users = [ann, bob, cy];
const names = (list) => list.map((u) => u.name);

describe('sortUsers', () => {
  it('sorts names A to Z ignoring case, and Z to A', () => {
    expect(names(sortUsers(users, { key: 'name', direction: 'asc' }))).toEqual(['Ann Zed', 'bob Young', 'Cy Xu']);
    expect(names(sortUsers(users, { key: 'name', direction: 'desc' }))).toEqual(['Cy Xu', 'bob Young', 'Ann Zed']);
  });

  it('sorts email', () => {
    expect(names(sortUsers(users, { key: 'email', direction: 'asc' }))).toEqual(['bob Young', 'Cy Xu', 'Ann Zed']);
  });

  it('sorts Engineer IDs by number and keeps blanks last either way', () => {
    const big = { ...cy, id: 4, name: 'Dee', engineer_id: 'ENG-1000' };
    const list = [ann, bob, cy, big];
    expect(names(sortUsers(list, { key: 'engineer_id', direction: 'asc' }))).toEqual(['bob Young', 'Ann Zed', 'Dee', 'Cy Xu']);
    expect(names(sortUsers(list, { key: 'engineer_id', direction: 'desc' }))).toEqual(['Dee', 'Ann Zed', 'bob Young', 'Cy Xu']);
  });

  it('puts people with banking set first, not-set last, then by name', () => {
    expect(names(sortUsers(users, { key: 'bank', direction: 'asc' }))).toEqual(['Ann Zed', 'Cy Xu', 'bob Young']);
  });

  it('sorts holiday pay by rate with non-eligible last', () => {
    expect(names(sortUsers(users, { key: 'holiday_pay', direction: 'asc' }))).toEqual(['Ann Zed', 'Cy Xu', 'bob Young']);
    expect(names(sortUsers(users, { key: 'holiday_pay', direction: 'desc' }))).toEqual(['Cy Xu', 'Ann Zed', 'bob Young']);
  });

  it('sorts last login with Never last', () => {
    expect(names(sortUsers(users, { key: 'last_login', direction: 'desc' }))).toEqual(['Cy Xu', 'Ann Zed', 'bob Young']);
    expect(names(sortUsers(users, { key: 'last_login', direction: 'asc' }))).toEqual(['Ann Zed', 'Cy Xu', 'bob Young']);
  });

  it('does not change the list it was given', () => {
    const original = [...users];
    sortUsers(users, { key: 'name', direction: 'desc' });
    expect(users).toEqual(original);
  });

  it('leaves the order alone for an unknown column', () => {
    expect(sortUsers(users, { key: 'nope', direction: 'asc' })).toEqual(users);
  });
});

describe('nextSort', () => {
  it('flips direction when the same column is clicked again', () => {
    expect(nextSort({ key: 'name', direction: 'asc' }, 'name')).toEqual({ key: 'name', direction: 'desc' });
    expect(nextSort({ key: 'name', direction: 'desc' }, 'name')).toEqual({ key: 'name', direction: 'asc' });
  });

  it("starts a new column in that column's natural direction", () => {
    expect(nextSort({ key: 'name', direction: 'asc' }, 'email')).toEqual({ key: 'email', direction: 'asc' });
    expect(nextSort({ key: 'name', direction: 'asc' }, 'last_login')).toEqual({ key: 'last_login', direction: 'desc' });
    expect(USER_SORT_COLUMNS.last_login.firstDirection).toBe('desc');
  });
});
