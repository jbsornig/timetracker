const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { addColumn, normalizeEmailList, buildInvoiceRecipients, InvoiceRecipientsError } = require('./invoice-recipients');

const SETTINGS = { admin_notification_email: 'me@utech.com' };
const INVOICE = { ap_email: 'ap@acme.com', contact_email: 'pat@acme.com', invoice_cc_emails: '' };

describe('addColumn', () => {
  it('adds invoice_cc_emails once', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE projects (id INTEGER PRIMARY KEY)');
    addColumn(db);
    addColumn(db);
    assert.ok(db.prepare('PRAGMA table_info(projects)').all().some(c => c.name === 'invoice_cc_emails'));
  });
});

describe('normalizeEmailList', () => {
  it('tidies commas and semicolons', () => {
    assert.equal(normalizeEmailList(' a@x.com; b@y.com ,', 'Field'), 'a@x.com, b@y.com');
    assert.equal(normalizeEmailList('', 'Field'), '');
  });

  it('names the bad address', () => {
    assert.throws(() => normalizeEmailList('a@x.com, bob', 'Also send invoices to'), /Also send invoices to: not a valid email address: bob/);
  });
});

describe('buildInvoiceRecipients', () => {
  it('sends to AP and copies the contact and the admin, as before', () => {
    const r = buildInvoiceRecipients(INVOICE, SETTINGS);
    assert.equal(r.to, 'ap@acme.com');
    assert.deepEqual(r.cc, ['pat@acme.com', 'me@utech.com']);
    assert.equal(r.missingApEmail, false);
  });

  it('adds the PO\'s saved people and this send\'s extra people, without repeats', () => {
    const invoice = { ...INVOICE, invoice_cc_emails: 'lee@acme.com, PAT@acme.com' };
    const r = buildInvoiceRecipients(invoice, SETTINGS, 'kim@acme.com; lee@acme.com; ap@acme.com');
    assert.deepEqual(r.cc, ['pat@acme.com', 'lee@acme.com', 'kim@acme.com', 'me@utech.com']);
  });

  it('falls back to the contact when there is no AP email', () => {
    const r = buildInvoiceRecipients({ ...INVOICE, ap_email: '' }, SETTINGS);
    assert.equal(r.to, 'pat@acme.com');
    assert.deepEqual(r.cc, ['me@utech.com']);
    assert.equal(r.missingApEmail, true);
  });

  it('sends to the admin when the customer asks for that and has no email', () => {
    const r = buildInvoiceRecipients({ ap_email: '', contact_email: '', send_invoice_to_self: 1 }, SETTINGS);
    assert.equal(r.to, 'me@utech.com');
    assert.deepEqual(r.cc, []);
  });

  it('refuses when there is nobody to send to, or a bad extra address', () => {
    assert.throws(() => buildInvoiceRecipients({ ap_email: '', contact_email: '' }, SETTINGS), InvoiceRecipientsError);
    assert.throws(() => buildInvoiceRecipients(INVOICE, SETTINGS, 'not-an-email'), /not-an-email/);
  });
});
