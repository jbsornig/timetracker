// Some engineers work through a company. Their 1099 is filed under either their own name or the
// company's, depending on whose Tax ID is on their W-9. The other name is shown as a second line.
// Their legal name is kept apart from the everyday name the rest of the app shows.

const TAX_NAME_TYPES = ['person', 'company'];

class TaxNameError extends Error {}

function addColumns(db) {
  const columns = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  if (!columns.includes('company_name')) db.exec("ALTER TABLE users ADD COLUMN company_name TEXT DEFAULT ''");
  if (!columns.includes('legal_name')) db.exec("ALTER TABLE users ADD COLUMN legal_name TEXT DEFAULT ''");
  if (!columns.includes('tax_name_type')) db.exec("ALTER TABLE users ADD COLUMN tax_name_type TEXT DEFAULT 'person'");
}

// Validated names and 1099 choice from a user form. A page loaded before the legal name existed
// doesn't send one, so the saved name is kept.
function readTaxNameFields(body, current) {
  const companyName = String(body.company_name || '').trim();
  const legalName = String(body.legal_name ?? current?.legal_name ?? '').trim();
  const taxNameType = body.tax_name_type || 'person';
  if (!TAX_NAME_TYPES.includes(taxNameType)) throw new TaxNameError('1099 name must be Person or Company.');
  if (taxNameType === 'company' && !companyName) {
    throw new TaxNameError('Enter a company name to file the 1099 under the company.');
  }
  return { company_name: companyName, legal_name: legalName, tax_name_type: taxNameType };
}

function saveTaxNameFields(db, userId, fields) {
  db.prepare('UPDATE users SET company_name = ?, legal_name = ?, tax_name_type = ? WHERE id = ?')
    .run(fields.company_name, fields.legal_name, fields.tax_name_type, userId);
}

// The name the 1099 is filed under, and the other name for the second line
function getTaxNames(user) {
  const companyName = user.company_name || '';
  const personName = user.legal_name || user.name;
  if (user.tax_name_type === 'company' && companyName) {
    return { tax_name: companyName, tax_name_second_line: personName };
  }
  return { tax_name: personName, tax_name_second_line: companyName };
}

function logTaxNameChanges(db, userId, changedBy, before, after) {
  const logChange = db.prepare('INSERT INTO user_profile_history (user_id, changed_by, field_name, old_value, new_value) VALUES (?, ?, ?, ?, ?)');
  ['company_name', 'legal_name', 'tax_name_type'].forEach(field => {
    const oldValue = before?.[field] || (field === 'tax_name_type' ? 'person' : '');
    if (oldValue !== after[field]) logChange.run(userId, changedBy, field, oldValue, after[field]);
  });
}

module.exports = { addColumns, readTaxNameFields, saveTaxNameFields, TaxNameError, getTaxNames, logTaxNameChanges };
