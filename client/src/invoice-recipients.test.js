import { parseEmailList, getEmailListError, previewCcList } from './invoice-recipients';

describe('parseEmailList', () => {
  it('splits on commas and semicolons and drops blanks', () => {
    expect(parseEmailList(' a@x.com; b@y.com ,')).toEqual(['a@x.com', 'b@y.com']);
    expect(parseEmailList(null)).toEqual([]);
  });
});

describe('getEmailListError', () => {
  it('accepts blank and good lists', () => {
    expect(getEmailListError('')).toBe('');
    expect(getEmailListError('a@x.com, b@y.co.uk')).toBe('');
  });

  it('names bad addresses and caps the count', () => {
    expect(getEmailListError('a@x.com, bob, c@')).toBe('Not a valid email address: bob, c@');
    expect(getEmailListError(Array.from({ length: 11 }, (_, i) => `p${i}@x.com`).join(','))).toMatch(/At most 10/);
  });
});

describe('previewCcList', () => {
  const recipients = { to: 'ap@acme.com', cc: ['pat@acme.com', 'me@utech.com'] };

  it('adds the one-time people without repeats or the To address', () => {
    expect(previewCcList(recipients, 'kim@acme.com; PAT@acme.com, ap@acme.com'))
      .toEqual(['pat@acme.com', 'me@utech.com', 'kim@acme.com']);
  });
});
