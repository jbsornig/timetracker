const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const { migratePoLineBilling } = require('./po-line-billing');
const { migratePasswordSetup } = require('./password-setup');
const vendorBillPayments = require('./vendor-bill-payments');
const invoiceCopyEmail = require('./invoice-copy-email');
const projectAvailability = require('./project-availability');

// Use persistent disk in production if available
let DATA_DIR = __dirname;

// Check for Render persistent disk
if (fs.existsSync('/data')) {
  DATA_DIR = '/data';
  console.log('✅ Persistent disk found at /data');
} else {
  console.log('⚠️ No persistent disk at /data, using local directory');
  console.log(`   NODE_ENV: ${process.env.NODE_ENV}`);
}

const DB_NAME = process.env.DB_NAME || 'timetracker.db';
const DB_PATH = path.join(DATA_DIR, DB_NAME);
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
console.log(`📁 Database location: ${DB_PATH}`);

let db;

function backupDatabase() {
  try {
    if (!fs.existsSync(DB_PATH)) {
      console.log('No database to backup yet');
      return;
    }
    if (!fs.existsSync(BACKUP_DIR)) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(BACKUP_DIR, `timetracker-${timestamp}.db`);

    // Use VACUUM INTO to create a complete standalone backup (includes all WAL data)
    if (db) {
      db.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
    } else {
      // Fallback: if no active connection, just copy the file
      fs.copyFileSync(DB_PATH, backupPath);
    }
    console.log(`✅ Database backup created: ${backupPath}`);

    // Keep only the 10 most recent backups
    const backups = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.startsWith('timetracker-') && f.endsWith('.db') && !f.endsWith('-wal') && !f.endsWith('-shm'))
      .sort()
      .reverse();
    for (const old of backups.slice(10)) {
      fs.unlinkSync(path.join(BACKUP_DIR, old));
      // Clean up associated WAL/SHM files if any
      const walPath = path.join(BACKUP_DIR, old + '-wal');
      const shmPath = path.join(BACKUP_DIR, old + '-shm');
      if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
      if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
    }
  } catch (err) {
    console.error('⚠️ Database backup failed:', err.message);
  }
}

function getDb() {
  if (!db) {
    // ALWAYS backup before any schema initialization/migration
    backupDatabase();
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initSchema();
  }
  return db;
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'engineer',
      engineer_id TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT UNIQUE NOT NULL,
      value TEXT
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact TEXT,
      email TEXT,
      phone TEXT,
      address TEXT,
      supplier_number TEXT,
      payment_terms TEXT DEFAULT 'Net 30',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS customer_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      title TEXT,
      email TEXT,
      phone TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      contact_id INTEGER,
      name TEXT NOT NULL,
      description TEXT,
      po_number TEXT,
      po_amount REAL DEFAULT 0,
      location TEXT,
      status TEXT DEFAULT 'active',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(id),
      FOREIGN KEY (contact_id) REFERENCES customer_contacts(id)
    );

    CREATE TABLE IF NOT EXISTS engineer_projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      project_id INTEGER NOT NULL,
      pay_rate REAL DEFAULT 0,
      bill_rate REAL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, project_id),
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );

    CREATE TABLE IF NOT EXISTS timesheets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      project_id INTEGER NOT NULL,
      week_ending DATE NOT NULL,
      status TEXT DEFAULT 'draft',
      submitted_at DATETIME,
      approved_at DATETIME,
      approved_by INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );

    CREATE TABLE IF NOT EXISTS timesheet_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timesheet_id INTEGER NOT NULL,
      entry_date DATE NOT NULL,
      start_time TEXT,
      end_time TEXT,
      hours REAL DEFAULT 0,
      description TEXT,
      shift INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (timesheet_id) REFERENCES timesheets(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      invoice_number TEXT UNIQUE NOT NULL,
      period_start DATE NOT NULL,
      period_end DATE NOT NULL,
      total_hours REAL DEFAULT 0,
      total_amount REAL DEFAULT 0,
      amount_paid REAL DEFAULT 0,
      status TEXT DEFAULT 'unpaid',
      paid_date DATE,
      voided_date DATE,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (project_id) REFERENCES projects(id)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      payment_date DATE NOT NULL,
      payment_method TEXT,
      reference_number TEXT,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
    );
  `);

  // Run migrations for existing databases
  // Add description column to projects if missing
  const projectCols = db.prepare("PRAGMA table_info(projects)").all();
  if (!projectCols.find(c => c.name === 'description')) {
    db.exec('ALTER TABLE projects ADD COLUMN description TEXT');
    console.log('✅ Migration: Added description column to projects');
  }
  // Add contact_id column to projects if missing
  if (!projectCols.find(c => c.name === 'contact_id')) {
    db.exec('ALTER TABLE projects ADD COLUMN contact_id INTEGER');
    console.log('✅ Migration: Added contact_id column to projects');
  }
  // Add payment_terms column to customers if missing
  const customerCols = db.prepare("PRAGMA table_info(customers)").all();
  if (!customerCols.find(c => c.name === 'payment_terms')) {
    db.exec("ALTER TABLE customers ADD COLUMN payment_terms TEXT DEFAULT 'Net 30'");
    console.log('✅ Migration: Added payment_terms column to customers');
  }
  // Add ap_email column to customers if missing
  if (!customerCols.find(c => c.name === 'ap_email')) {
    db.exec('ALTER TABLE customers ADD COLUMN ap_email TEXT');
    console.log('✅ Migration: Added ap_email column to customers');
  }
  // Add currency_symbol column to customers
  if (!customerCols.find(c => c.name === 'currency_symbol')) {
    db.exec("ALTER TABLE customers ADD COLUMN currency_symbol TEXT DEFAULT '$'");
    console.log('✅ Migration: Added currency_symbol column to customers');
  }
  // Add send_invoice_to_self column to customers
  if (!customerCols.find(c => c.name === 'send_invoice_to_self')) {
    db.exec('ALTER TABLE customers ADD COLUMN send_invoice_to_self INTEGER DEFAULT 0');
    console.log('✅ Migration: Added send_invoice_to_self column to customers');
  }
  // Invoice page layout per customer: 'standard' or 'classic' (the pre-TimeTracker 2024 layout)
  if (!customerCols.find(c => c.name === 'invoice_layout')) {
    db.exec("ALTER TABLE customers ADD COLUMN invoice_layout TEXT DEFAULT 'standard'");
    console.log('✅ Migration: Added invoice_layout column to customers');
  }
  // Add edi_invoicing column to customers
  if (!customerCols.find(c => c.name === 'edi_invoicing')) {
    db.exec('ALTER TABLE customers ADD COLUMN edi_invoicing INTEGER DEFAULT 0');
    console.log('✅ Migration: Added edi_invoicing column to customers');
  }

  // Add Outlook folder columns to customers
  if (!customerCols.find(c => c.name === 'outlook_invoice_sent_folder')) {
    db.exec("ALTER TABLE customers ADD COLUMN outlook_invoice_sent_folder TEXT DEFAULT ''");
    console.log('✅ Migration: Added outlook_invoice_sent_folder column to customers');
  }
  if (!customerCols.find(c => c.name === 'outlook_invoice_received_folder')) {
    db.exec("ALTER TABLE customers ADD COLUMN outlook_invoice_received_folder TEXT DEFAULT ''");
    console.log('✅ Migration: Added outlook_invoice_received_folder column to customers');
  }

  // Add include_timesheets column to projects if missing
  const projectCols2 = db.prepare("PRAGMA table_info(projects)").all();
  if (!projectCols2.find(c => c.name === 'include_timesheets')) {
    db.exec('ALTER TABLE projects ADD COLUMN include_timesheets INTEGER DEFAULT 1');
    console.log('✅ Migration: Added include_timesheets column to projects');
  }
  // Whether invoice line descriptions and the PDF filename include the billing period dates
  if (!projectCols2.find(c => c.name === 'show_invoice_period')) {
    db.exec('ALTER TABLE projects ADD COLUMN show_invoice_period INTEGER DEFAULT 1');
    console.log('✅ Migration: Added show_invoice_period column to projects');
  }

  // Add emailed_at column to invoices if missing
  const invoiceCols2 = db.prepare("PRAGMA table_info(invoices)").all();
  if (!invoiceCols2.find(c => c.name === 'emailed_at')) {
    db.exec('ALTER TABLE invoices ADD COLUMN emailed_at DATETIME');
    console.log('✅ Migration: Added emailed_at column to invoices');
  }

  // Add received_at column to invoices if missing (customer acknowledged receipt)
  const invoiceCols3 = db.prepare("PRAGMA table_info(invoices)").all();
  if (!invoiceCols3.find(c => c.name === 'received_at')) {
    db.exec('ALTER TABLE invoices ADD COLUMN received_at DATETIME');
    console.log('✅ Migration: Added received_at column to invoices');
  }

  // Add payment tracking columns to invoices if missing
  const invoiceCols = db.prepare("PRAGMA table_info(invoices)").all();
  if (!invoiceCols.find(c => c.name === 'amount_paid')) {
    db.exec('ALTER TABLE invoices ADD COLUMN amount_paid REAL DEFAULT 0');
    console.log('✅ Migration: Added amount_paid column to invoices');
  }
  if (!invoiceCols.find(c => c.name === 'paid_date')) {
    db.exec('ALTER TABLE invoices ADD COLUMN paid_date DATE');
    console.log('✅ Migration: Added paid_date column to invoices');
  }
  if (!invoiceCols.find(c => c.name === 'voided_date')) {
    db.exec('ALTER TABLE invoices ADD COLUMN voided_date DATE');
    console.log('✅ Migration: Added voided_date column to invoices');
  }
  // Update existing invoices with 'draft' status to 'unpaid'
  db.exec("UPDATE invoices SET status = 'unpaid' WHERE status = 'draft'");

  // Fix historical invoices: set amount_paid = total_amount for paid invoices with amount_paid = 0
  const fixedPaid = db.prepare(`
    UPDATE invoices
    SET amount_paid = total_amount
    WHERE status = 'paid' AND (amount_paid IS NULL OR amount_paid = 0) AND total_amount > 0
  `).run();
  if (fixedPaid.changes > 0) {
    console.log(`✅ Migration: Fixed amount_paid for ${fixedPaid.changes} paid invoices`);
  }

  // Create payments table if not exists (for existing databases)
  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      payment_date DATE NOT NULL,
      payment_method TEXT,
      reference_number TEXT,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
    )
  `);

  // Create holidays table for holiday pay tracking
  db.exec(`
    CREATE TABLE IF NOT EXISTS holidays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      date DATE NOT NULL,
      hours REAL DEFAULT 8,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Add holiday pay columns to users if missing
  const userCols = db.prepare("PRAGMA table_info(users)").all();
  if (!userCols.find(c => c.name === 'holiday_pay_eligible')) {
    db.exec('ALTER TABLE users ADD COLUMN holiday_pay_eligible INTEGER DEFAULT 0');
    console.log('✅ Migration: Added holiday_pay_eligible column to users');
  }
  if (!userCols.find(c => c.name === 'holiday_pay_rate')) {
    db.exec('ALTER TABLE users ADD COLUMN holiday_pay_rate REAL DEFAULT 0');
    console.log('✅ Migration: Added holiday_pay_rate column to users');
  }
  // Owner pay is excluded from business engineer costs in revenue reports
  if (!userCols.find(c => c.name === 'exclude_from_costs')) {
    db.exec('ALTER TABLE users ADD COLUMN exclude_from_costs INTEGER DEFAULT 0');
    console.log('✅ Migration: Added exclude_from_costs column to users');
  }
  if (!userCols.find(c => c.name === 'last_login')) {
    db.exec('ALTER TABLE users ADD COLUMN last_login DATETIME');
    console.log('✅ Migration: Added last_login column to users');
  }
  // Add banking fields for ACH payments (primary account)
  if (!userCols.find(c => c.name === 'bank_routing')) {
    db.exec('ALTER TABLE users ADD COLUMN bank_routing TEXT');
    console.log('✅ Migration: Added bank_routing column to users');
  }
  if (!userCols.find(c => c.name === 'bank_account')) {
    db.exec('ALTER TABLE users ADD COLUMN bank_account TEXT');
    console.log('✅ Migration: Added bank_account column to users');
  }
  if (!userCols.find(c => c.name === 'bank_account_type')) {
    db.exec("ALTER TABLE users ADD COLUMN bank_account_type TEXT DEFAULT 'checking'");
    console.log('✅ Migration: Added bank_account_type column to users');
  }
  // Add split deposit fields (secondary account)
  if (!userCols.find(c => c.name === 'bank_routing_2')) {
    db.exec('ALTER TABLE users ADD COLUMN bank_routing_2 TEXT');
    console.log('✅ Migration: Added bank_routing_2 column to users');
  }
  if (!userCols.find(c => c.name === 'bank_account_2')) {
    db.exec('ALTER TABLE users ADD COLUMN bank_account_2 TEXT');
    console.log('✅ Migration: Added bank_account_2 column to users');
  }
  if (!userCols.find(c => c.name === 'bank_account_type_2')) {
    db.exec("ALTER TABLE users ADD COLUMN bank_account_type_2 TEXT DEFAULT 'checking'");
    console.log('✅ Migration: Added bank_account_type_2 column to users');
  }
  if (!userCols.find(c => c.name === 'bank_pct_1')) {
    db.exec('ALTER TABLE users ADD COLUMN bank_pct_1 INTEGER DEFAULT 100');
    console.log('✅ Migration: Added bank_pct_1 column to users');
  }
  if (!userCols.find(c => c.name === 'bank_pct_2')) {
    db.exec('ALTER TABLE users ADD COLUMN bank_pct_2 INTEGER DEFAULT 0');
    console.log('✅ Migration: Added bank_pct_2 column to users');
  }

  // Add pay delay column for engineers paid one month behind
  if (!userCols.find(c => c.name === 'pay_delay_months')) {
    db.exec('ALTER TABLE users ADD COLUMN pay_delay_months INTEGER DEFAULT 0');
    console.log('✅ Migration: Added pay_delay_months column to users');
  }

  // Add address and start date columns for users
  if (!userCols.find(c => c.name === 'address')) {
    db.exec("ALTER TABLE users ADD COLUMN address TEXT DEFAULT ''");
    console.log('✅ Migration: Added address column to users');
  }
  if (!userCols.find(c => c.name === 'city')) {
    db.exec("ALTER TABLE users ADD COLUMN city TEXT DEFAULT ''");
    console.log('✅ Migration: Added city column to users');
  }
  if (!userCols.find(c => c.name === 'state')) {
    db.exec("ALTER TABLE users ADD COLUMN state TEXT DEFAULT ''");
    console.log('✅ Migration: Added state column to users');
  }
  if (!userCols.find(c => c.name === 'zip')) {
    db.exec("ALTER TABLE users ADD COLUMN zip TEXT DEFAULT ''");
    console.log('✅ Migration: Added zip column to users');
  }
  if (!userCols.find(c => c.name === 'start_date')) {
    db.exec("ALTER TABLE users ADD COLUMN start_date TEXT DEFAULT ''");
    console.log('✅ Migration: Added start_date column to users');
  }
  if (!userCols.find(c => c.name === 'phone')) {
    db.exec("ALTER TABLE users ADD COLUMN phone TEXT DEFAULT ''");
    console.log('✅ Migration: Added phone column to users');
  }
  if (!userCols.find(c => c.name === 'tax_id')) {
    db.exec("ALTER TABLE users ADD COLUMN tax_id TEXT DEFAULT ''");
    console.log('✅ Migration: Added tax_id column to users');
  }

  // Add fixed price project columns
  const projectCols3 = db.prepare("PRAGMA table_info(projects)").all();
  if (!projectCols3.find(c => c.name === 'project_type')) {
    db.exec("ALTER TABLE projects ADD COLUMN project_type TEXT DEFAULT 'hourly'");
    console.log('✅ Migration: Added project_type column to projects');
  }
  if (!projectCols3.find(c => c.name === 'total_cost')) {
    db.exec('ALTER TABLE projects ADD COLUMN total_cost REAL DEFAULT 0');
    console.log('✅ Migration: Added total_cost column to projects');
  }
  if (!projectCols3.find(c => c.name === 'requires_daily_logs')) {
    db.exec('ALTER TABLE projects ADD COLUMN requires_daily_logs INTEGER DEFAULT 1');
    console.log('✅ Migration: Added requires_daily_logs column to projects');
  }

  // Add fixed price billing method columns
  if (!projectCols3.find(c => c.name === 'billing_method')) {
    db.exec("ALTER TABLE projects ADD COLUMN billing_method TEXT DEFAULT 'percentage'");
    console.log('✅ Migration: Added billing_method column to projects');
  }
  if (!projectCols3.find(c => c.name === 'monthly_engineer_pay')) {
    db.exec('ALTER TABLE projects ADD COLUMN monthly_engineer_pay REAL DEFAULT 0');
    console.log('✅ Migration: Added monthly_engineer_pay column to projects');
  }
  if (!projectCols3.find(c => c.name === 'monthly_invoice_amount')) {
    db.exec('ALTER TABLE projects ADD COLUMN monthly_invoice_amount REAL DEFAULT 0');
    console.log('✅ Migration: Added monthly_invoice_amount column to projects');
  }

  // Add total_payment column to engineer_projects for fixed price projects
  const epCols = db.prepare("PRAGMA table_info(engineer_projects)").all();
  if (!epCols.find(c => c.name === 'total_payment')) {
    db.exec('ALTER TABLE engineer_projects ADD COLUMN total_payment REAL DEFAULT 0');
    console.log('✅ Migration: Added total_payment column to engineer_projects');
  }

  if (!epCols.find(c => c.name === 'max_hours')) {
    db.exec('ALTER TABLE engineer_projects ADD COLUMN max_hours REAL DEFAULT 0');
    console.log('✅ Migration: Added max_hours column to engineer_projects');
  }

  // Add monthly_pay and monthly_bill columns for fixed_monthly projects
  if (!epCols.find(c => c.name === 'monthly_pay')) {
    db.exec('ALTER TABLE engineer_projects ADD COLUMN monthly_pay REAL DEFAULT 0');
    console.log('✅ Migration: Added monthly_pay column to engineer_projects');
  }
  if (!epCols.find(c => c.name === 'monthly_bill')) {
    db.exec('ALTER TABLE engineer_projects ADD COLUMN monthly_bill REAL DEFAULT 0');
    console.log('✅ Migration: Added monthly_bill column to engineer_projects');
  }

  // Add fixed price timesheet columns
  const tsCols = db.prepare("PRAGMA table_info(timesheets)").all();
  if (!tsCols.find(c => c.name === 'period_start')) {
    db.exec('ALTER TABLE timesheets ADD COLUMN period_start DATE');
    console.log('✅ Migration: Added period_start column to timesheets');
  }
  if (!tsCols.find(c => c.name === 'period_end')) {
    db.exec('ALTER TABLE timesheets ADD COLUMN period_end DATE');
    console.log('✅ Migration: Added period_end column to timesheets');
  }
  if (!tsCols.find(c => c.name === 'percentage')) {
    db.exec('ALTER TABLE timesheets ADD COLUMN percentage INTEGER DEFAULT 0');
    console.log('✅ Migration: Added percentage column to timesheets');
  }
  if (!tsCols.find(c => c.name === 'amount')) {
    db.exec('ALTER TABLE timesheets ADD COLUMN amount REAL DEFAULT 0');
    console.log('✅ Migration: Added amount column to timesheets');
  }

  // Add lunch_break column to timesheet_entries if missing
  const teCols = db.prepare("PRAGMA table_info(timesheet_entries)").all();
  if (!teCols.find(c => c.name === 'lunch_break')) {
    db.exec('ALTER TABLE timesheet_entries ADD COLUMN lunch_break REAL DEFAULT 0');
    console.log('✅ Migration: Added lunch_break column to timesheet_entries');
  }

  // Remove UNIQUE constraint on timesheets (user_id, project_id, week_ending)
  // to allow multiple timesheets for the same week when it spans two months.
  // SQLite autoindexes from inline UNIQUE can't be dropped, so recreate the table.
  try {
    const hasUniqueConstraint = db.prepare("PRAGMA index_list('timesheets')").all()
      .some(idx => {
        if (!idx.unique) return false;
        const cols = db.prepare(`PRAGMA index_info("${idx.name}")`).all();
        const colNames = cols.map(c => c.name).sort().join(',');
        return colNames === 'project_id,user_id,week_ending';
      });
    if (hasUniqueConstraint) {
      // Disable foreign keys to prevent CASCADE deleting timesheet_entries
      db.pragma('foreign_keys = OFF');
      db.exec(`
        CREATE TABLE timesheets_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          project_id INTEGER NOT NULL,
          week_ending DATE NOT NULL,
          status TEXT DEFAULT 'draft',
          submitted_at DATETIME,
          approved_at DATETIME,
          approved_by INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          period_start DATE,
          period_end DATE,
          percentage INTEGER DEFAULT 0,
          amount REAL DEFAULT 0,
          FOREIGN KEY (user_id) REFERENCES users(id),
          FOREIGN KEY (project_id) REFERENCES projects(id)
        );
        INSERT INTO timesheets_new SELECT id, user_id, project_id, week_ending, status, submitted_at, approved_at, approved_by, created_at, period_start, period_end, percentage, amount FROM timesheets;
        DROP TABLE timesheets;
        ALTER TABLE timesheets_new RENAME TO timesheets;
      `);
      db.pragma('foreign_keys = ON');
      console.log('✅ Migration: Recreated timesheets table without UNIQUE constraint');
    }
  } catch (e) {
    console.log('Note: timesheets UNIQUE migration error:', e.message);
  }

  // Re-check timesheet columns after table recreation (safety net)
  const tsColsAfter = db.prepare("PRAGMA table_info(timesheets)").all();
  if (!tsColsAfter.find(c => c.name === 'period_start')) {
    db.exec('ALTER TABLE timesheets ADD COLUMN period_start DATE');
    console.log('✅ Migration: Added period_start column to timesheets (post-recreation)');
  }
  if (!tsColsAfter.find(c => c.name === 'period_end')) {
    db.exec('ALTER TABLE timesheets ADD COLUMN period_end DATE');
    console.log('✅ Migration: Added period_end column to timesheets (post-recreation)');
  }
  if (!tsColsAfter.find(c => c.name === 'percentage')) {
    db.exec('ALTER TABLE timesheets ADD COLUMN percentage INTEGER DEFAULT 0');
    console.log('✅ Migration: Added percentage column to timesheets (post-recreation)');
  }
  if (!tsColsAfter.find(c => c.name === 'amount')) {
    db.exec('ALTER TABLE timesheets ADD COLUMN amount REAL DEFAULT 0');
    console.log('✅ Migration: Added amount column to timesheets (post-recreation)');
  }

  // Add edi_uom and edi_plant_code columns to projects for EDI 810
  if (!projectCols3.find(c => c.name === 'edi_uom')) {
    db.exec("ALTER TABLE projects ADD COLUMN edi_uom TEXT DEFAULT ''");
    console.log('✅ Migration: Added edi_uom column to projects');
  }
  if (!projectCols3.find(c => c.name === 'edi_plant_code')) {
    db.exec("ALTER TABLE projects ADD COLUMN edi_plant_code TEXT DEFAULT ''");
    console.log('✅ Migration: Added edi_plant_code column to projects');
  }

  // Boxes/systems covered by the PO; NULL = not recorded (used for per-plant totals)
  if (!projectCols3.find(c => c.name === 'box_count')) {
    db.exec('ALTER TABLE projects ADD COLUMN box_count INTEGER');
    console.log('✅ Migration: Added box_count column to projects');
  }

  // Optional saved "what if" hours plan (JSON) for the project's hours budget
  if (!projectCols3.find(c => c.name === 'hours_plan')) {
    db.exec('ALTER TABLE projects ADD COLUMN hours_plan TEXT');
    console.log('✅ Migration: Added hours_plan column to projects');
  }

  // Add edi_po_quantity and edi_unit_price columns to projects for EA/MON EDI line items
  if (!projectCols3.find(c => c.name === 'edi_po_quantity')) {
    db.exec("ALTER TABLE projects ADD COLUMN edi_po_quantity REAL DEFAULT 0");
    console.log('✅ Migration: Added edi_po_quantity column to projects');
  }
  if (!projectCols3.find(c => c.name === 'edi_unit_price')) {
    db.exec("ALTER TABLE projects ADD COLUMN edi_unit_price REAL DEFAULT 0");
    console.log('✅ Migration: Added edi_unit_price column to projects');
  }

  // Add internal flag to projects
  const projectCols4 = db.prepare("PRAGMA table_info(projects)").all();
  if (!projectCols4.find(c => c.name === 'internal')) {
    db.exec('ALTER TABLE projects ADD COLUMN internal INTEGER DEFAULT 0');
    console.log('✅ Migration: Added internal column to projects');
  }

  // Add invoice_consolidate to projects
  const projectCols5a = db.prepare("PRAGMA table_info(projects)").all();
  if (!projectCols5a.find(c => c.name === 'invoice_consolidate')) {
    db.exec("ALTER TABLE projects ADD COLUMN invoice_consolidate INTEGER DEFAULT 0");
    console.log('✅ Migration: Added invoice_consolidate column to projects');
  }

  // Add overtime_type to projects
  const projectCols5 = db.prepare("PRAGMA table_info(projects)").all();
  if (!projectCols5.find(c => c.name === 'overtime_type')) {
    db.exec("ALTER TABLE projects ADD COLUMN overtime_type TEXT DEFAULT 'none'");
    console.log('✅ Migration: Added overtime_type column to projects');
  }

  // Add overtime rates to engineer_projects
  const epCols2 = db.prepare("PRAGMA table_info(engineer_projects)").all();
  if (!epCols2.find(c => c.name === 'ot_pay_rate')) {
    db.exec("ALTER TABLE engineer_projects ADD COLUMN ot_pay_rate REAL DEFAULT 0");
    console.log('✅ Migration: Added ot_pay_rate column to engineer_projects');
  }
  if (!epCols2.find(c => c.name === 'ot_bill_rate')) {
    db.exec("ALTER TABLE engineer_projects ADD COLUMN ot_bill_rate REAL DEFAULT 0");
    console.log('✅ Migration: Added ot_bill_rate column to engineer_projects');
  }

  // Seed admin user if none exists
  const adminExists = db.prepare('SELECT id FROM users WHERE role = ?').get('admin');
  if (!adminExists) {
    const hash = bcrypt.hashSync('admin123', 10);
    db.prepare(`INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)`)
      .run('Admin', 'admin@company.com', hash, 'admin');
    console.log('✅ Default admin created: admin@company.com / admin123');
  }

  // Seed default settings if none exist
  const settingsExist = db.prepare('SELECT id FROM settings LIMIT 1').get();
  if (!settingsExist) {
    const defaultSettings = [
      ['company_name', ''],
      ['company_address', ''],
      ['company_city_state_zip', ''],
      ['company_phone', ''],
      ['company_fax', ''],
      ['company_email', ''],
      ['company_logo', ''],
      ['next_invoice_number', '1000'],
      ['chase_ach_account', ''],
    ];
    const insert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
    for (const [key, value] of defaultSettings) {
      insert.run(key, value);
    }
    console.log('✅ Default settings created');
  }

  // Add chase_ach_account setting if missing (for existing databases)
  const chaseAchExists = db.prepare("SELECT id FROM settings WHERE key = 'chase_ach_account'").get();
  if (!chaseAchExists) {
    db.prepare("INSERT INTO settings (key, value) VALUES ('chase_ach_account', '')").run();
    console.log('✅ Migration: Added chase_ach_account setting');
  }

  // Create engineer_payments table if not exists
  db.exec(`
    CREATE TABLE IF NOT EXISTS engineer_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      payment_date DATE NOT NULL,
      payment_type TEXT NOT NULL DEFAULT 'payroll',
      period_start DATE,
      period_end DATE,
      reference_number TEXT,
      payment_method TEXT DEFAULT 'ACH',
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  // Add cleared columns to engineer_payments for advance tracking
  try {
    db.exec("ALTER TABLE engineer_payments ADD COLUMN cleared INTEGER DEFAULT 0");
    console.log('✅ Migration: Added cleared column to engineer_payments');
  } catch (e) { /* column already exists */ }
  try {
    db.exec("ALTER TABLE engineer_payments ADD COLUMN cleared_payroll_period TEXT");
    console.log('✅ Migration: Added cleared_payroll_period column to engineer_payments');
  } catch (e) { /* column already exists */ }

  // Add invoice_id to timesheet_entries for tracking which entries have been invoiced
  try {
    db.exec("ALTER TABLE timesheet_entries ADD COLUMN invoice_id INTEGER REFERENCES invoices(id)");
    console.log('✅ Migration: Added invoice_id column to timesheet_entries');
  } catch (e) { /* column already exists */ }

  // Add invoice_id to timesheets for fixed-price project invoice tracking
  try {
    db.exec("ALTER TABLE timesheets ADD COLUMN invoice_id INTEGER REFERENCES invoices(id)");
    console.log('✅ Migration: Added invoice_id column to timesheets');
  } catch (e) { /* column already exists */ }

  // One-time backfill: stamp existing timesheet entries/timesheets with their invoice_id
  const hasAnyStamps = db.prepare('SELECT COUNT(*) as cnt FROM timesheet_entries WHERE invoice_id IS NOT NULL').get();
  if (hasAnyStamps.cnt === 0) {
    console.log('🔄 Running one-time invoice backfill...');
    const invoices = db.prepare(`
      SELECT i.id, i.project_id, i.period_start, i.period_end, p.project_type
      FROM invoices i
      JOIN projects p ON p.id = i.project_id
      WHERE i.voided_date IS NULL
      ORDER BY i.period_start
    `).all();

    let entryCount = 0;
    let tsCount = 0;

    const backfillTxn = db.transaction(() => {
      for (const inv of invoices) {
        if (inv.project_type === 'fixed_price') {
          const result = db.prepare(`
            UPDATE timesheets SET invoice_id = ?
            WHERE project_id = ? AND status = 'approved' AND invoice_id IS NULL
            AND (week_ending BETWEEN ? AND ? OR (period_end IS NOT NULL AND period_end BETWEEN ? AND ?))
          `).run(inv.id, inv.project_id, inv.period_start, inv.period_end, inv.period_start, inv.period_end);
          tsCount += result.changes;
        } else {
          const result = db.prepare(`
            UPDATE timesheet_entries SET invoice_id = ?
            WHERE timesheet_id IN (
              SELECT ts.id FROM timesheets ts
              WHERE ts.project_id = ? AND ts.status = 'approved'
            )
            AND entry_date BETWEEN ? AND ? AND invoice_id IS NULL
          `).run(inv.id, inv.project_id, inv.period_start, inv.period_end);
          entryCount += result.changes;
        }
      }
    });

    backfillTxn();
    console.log(`✅ Backfill complete: ${entryCount} entries stamped, ${tsCount} timesheets stamped`);
  }

  // Add paid_date to timesheets for payroll tracking
  const tsCols3 = db.prepare("PRAGMA table_info(timesheets)").all();
  if (!tsCols3.find(c => c.name === 'paid_date')) {
    db.exec("ALTER TABLE timesheets ADD COLUMN paid_date DATE");
    console.log('✅ Migration: Added paid_date column to timesheets');
  }

  // One-time repair: clear incorrectly backfilled paid_date values
  // The original backfill didn't account for delayed engineers and over-stamped timesheets
  const needsRepair = db.prepare("SELECT value FROM settings WHERE key = 'paid_date_repair_v1'").get();
  if (!needsRepair) {
    const cleared = db.prepare("UPDATE timesheets SET paid_date = NULL WHERE paid_date IS NOT NULL").run();
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('paid_date_repair_v1', ?)").run(new Date().toISOString());
    console.log(`✅ Repair: Cleared ${cleared.changes} incorrectly backfilled paid_date values. Use "Mark as Paid" going forward.`);
  }

  // Repair v2: clear paid_date on timesheets that were stamped due to 0-hour placeholder entries
  // These are timesheets where the only entries in the stamped period have 0 hours
  const needsRepairV2 = db.prepare("SELECT value FROM settings WHERE key = 'paid_date_repair_v2'").get();
  if (!needsRepairV2) {
    // Find timesheets marked paid that have NO entries with hours > 0 before their paid_date's month
    // Simpler approach: clear all paid_date values and let users re-mark via "Mark as Paid"
    const cleared2 = db.prepare("UPDATE timesheets SET paid_date = NULL WHERE paid_date IS NOT NULL").run();
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('paid_date_repair_v2', ?)").run(new Date().toISOString());
    console.log(`✅ Repair v2: Cleared ${cleared2.changes} paid_date values (zero-hour entry fix). Re-mark via "Mark as Paid".`);
  }

  // Dashboard messages table
  // Add ot_hours to timesheets for monthly overtime entry
  const tsCols4 = db.prepare("PRAGMA table_info(timesheets)").all();
  if (!tsCols4.find(c => c.name === 'ot_hours')) {
    db.exec("ALTER TABLE timesheets ADD COLUMN ot_hours REAL DEFAULT 0");
    console.log('✅ Migration: Added ot_hours column to timesheets');
  }

  // Add unit_price to projects for piece_rate project type
  const projectCols6 = db.prepare("PRAGMA table_info(projects)").all();
  if (!projectCols6.find(c => c.name === 'unit_price')) {
    db.exec("ALTER TABLE projects ADD COLUMN unit_price REAL DEFAULT 0");
    console.log('✅ Migration: Added unit_price column to projects');
  }

  // Add units to timesheets for piece_rate submissions
  const tsCols5 = db.prepare("PRAGMA table_info(timesheets)").all();
  if (!tsCols5.find(c => c.name === 'units')) {
    db.exec("ALTER TABLE timesheets ADD COLUMN units REAL DEFAULT 0");
    console.log('✅ Migration: Added units column to timesheets');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS dashboard_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_type TEXT NOT NULL DEFAULT 'all',
      target_user_id INTEGER,
      message TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'info',
      expires_at DATE,
      created_by INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (target_user_id) REFERENCES users(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    )
  `);

  // Track dismissed messages per user
  db.exec(`
    CREATE TABLE IF NOT EXISTS dashboard_message_dismissals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      dismissed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (message_id) REFERENCES dashboard_messages(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id),
      UNIQUE(message_id, user_id)
    )
  `);

  // Profile change history table
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_profile_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      changed_by TEXT NOT NULL,
      field_name TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      changed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS month_confirmations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      month TEXT NOT NULL,
      confirmed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, month),
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS overpayment_writeoffs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      reason TEXT NOT NULL,
      year INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS vendors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact_name TEXT,
      email TEXT,
      phone TEXT,
      address TEXT,
      city_state_zip TEXT,
      payment_terms TEXT DEFAULT 'Net 30',
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS purchase_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_number TEXT UNIQUE NOT NULL,
      vendor_id INTEGER NOT NULL,
      project_id INTEGER,
      status TEXT DEFAULT 'draft',
      issue_date DATE,
      due_date DATE,
      subtotal REAL DEFAULT 0,
      tax_rate REAL DEFAULT 0,
      tax_amount REAL DEFAULT 0,
      total_amount REAL DEFAULT 0,
      amount_paid REAL DEFAULT 0,
      vendor_quote_number TEXT,
      ship_to TEXT,
      notes TEXT,
      terms TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (vendor_id) REFERENCES vendors(id),
      FOREIGN KEY (project_id) REFERENCES projects(id)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS po_line_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_order_id INTEGER NOT NULL,
      description TEXT NOT NULL,
      quantity REAL DEFAULT 1,
      unit_price REAL DEFAULT 0,
      amount REAL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS po_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_order_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      payment_date DATE NOT NULL,
      payment_method TEXT,
      reference_number TEXT,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders(id) ON DELETE CASCADE
    )
  `);

  vendorBillPayments.createTables(db);
  invoiceCopyEmail.addColumns(db);
  projectAvailability.addColumn(db);
  require('./invoice-recipients').addColumn(db);
  require('./tax-name').addColumns(db);
  require('./timesheet-return').addColumns(db);
  require('./december-hold').addColumn(db);
  require('./holiday-pay').addColumns(db);
  require('./payroll-additional-pay').addColumn(db);

  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_po_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      line_number INTEGER NOT NULL,
      description TEXT,
      engineer_id INTEGER,
      edi_uom TEXT DEFAULT '',
      edi_po_quantity REAL DEFAULT 0,
      edi_unit_price REAL DEFAULT 0,
      po_line_amount REAL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (engineer_id) REFERENCES users(id)
    )
  `);

  // Log of past-due statements emailed to customers
  db.exec(`
    CREATE TABLE IF NOT EXISTS past_due_statements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      sent_at DATETIME NOT NULL,
      recipient TEXT NOT NULL,
      cc TEXT,
      invoice_ids TEXT NOT NULL,
      invoice_count INTEGER NOT NULL,
      total_past_due REAL NOT NULL,
      note TEXT,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
    )
  `);

  // Year-end closes: records dated in a closed year are locked against edits
  db.exec(`
    CREATE TABLE IF NOT EXISTS year_closures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      year INTEGER NOT NULL,
      closed_at DATETIME NOT NULL,
      closed_by INTEGER,
      archive_file TEXT NOT NULL,
      reopened_at DATETIME,
      reopened_by INTEGER,
      reopen_reason TEXT,
      FOREIGN KEY (closed_by) REFERENCES users(id),
      FOREIGN KEY (reopened_by) REFERENCES users(id)
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_customer_po_lines_project_id ON customer_po_lines(project_id)`);
  migratePoLineBilling(db);
  migratePasswordSetup(db);

  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      applied_at DATETIME,
      applied_to_payment_id INTEGER,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (applied_to_payment_id) REFERENCES engineer_payments(id)
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_payment_adjustments_user_status ON payment_adjustments(user_id, status)`);

  const poCols = db.prepare("PRAGMA table_info(purchase_orders)").all();
  if (!poCols.find(c => c.name === 'vendor_quote_number')) {
    db.exec("ALTER TABLE purchase_orders ADD COLUMN vendor_quote_number TEXT");
    console.log('✅ Migration: Added vendor_quote_number column to purchase_orders');
  }
  // Vendor-PO billing: notes to print on the customer invoice, and the invoice that billed each vendor payment
  if (!poCols.find(c => c.name === 'invoice_notes')) {
    db.exec("ALTER TABLE purchase_orders ADD COLUMN invoice_notes TEXT");
    console.log('✅ Migration: Added invoice_notes column to purchase_orders');
  }
  const poPaymentCols = db.prepare("PRAGMA table_info(po_payments)").all();
  if (!poPaymentCols.find(c => c.name === 'invoice_id')) {
    db.exec("ALTER TABLE po_payments ADD COLUMN invoice_id INTEGER");
    console.log('✅ Migration: Added invoice_id column to po_payments');
  }
  const invoicePrintCols = db.prepare("PRAGMA table_info(invoices)").all();
  if (!invoicePrintCols.find(c => c.name === 'print_notes')) {
    db.exec("ALTER TABLE invoices ADD COLUMN print_notes TEXT");
    console.log('✅ Migration: Added print_notes column to invoices');
  }

  // Add carrier column to users for SMS via email-to-SMS gateway
  const userCols2 = db.prepare("PRAGMA table_info(users)").all();
  if (!userCols2.find(c => c.name === 'carrier')) {
    db.exec("ALTER TABLE users ADD COLUMN carrier TEXT DEFAULT ''");
    console.log('✅ Migration: Added carrier column to users');
  }
  if (!userCols2.find(c => c.name === 'active')) {
    db.exec("ALTER TABLE users ADD COLUMN active INTEGER DEFAULT 1");
    console.log('✅ Migration: Added active column to users');
  }

  // Add EDI response tracking columns to invoices
  const invCols = db.prepare("PRAGMA table_info(invoices)").all();
  if (!invCols.find(c => c.name === 'edi_status')) {
    db.exec("ALTER TABLE invoices ADD COLUMN edi_status TEXT");
    console.log('✅ Migration: Added edi_status column to invoices');
  }
  if (!invCols.find(c => c.name === 'edi_response_date')) {
    db.exec("ALTER TABLE invoices ADD COLUMN edi_response_date DATETIME");
    console.log('✅ Migration: Added edi_response_date column to invoices');
  }
  if (!invCols.find(c => c.name === 'edi_error_details')) {
    db.exec("ALTER TABLE invoices ADD COLUMN edi_error_details TEXT");
    console.log('✅ Migration: Added edi_error_details column to invoices');
  }

  if (!invCols.find(c => c.name === 'void_reason')) {
    db.exec("ALTER TABLE invoices ADD COLUMN void_reason TEXT");
    console.log('✅ Migration: Added void_reason column to invoices');
  }

  db.exec(`CREATE TABLE IF NOT EXISTS invoice_adjustments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    description TEXT NOT NULL,
    hours REAL DEFAULT 0,
    rate REAL DEFAULT 0,
    amount REAL NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE
  )`);

  const indexes = [
    'CREATE INDEX IF NOT EXISTS idx_timesheets_user_id ON timesheets(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_timesheets_project_id ON timesheets(project_id)',
    'CREATE INDEX IF NOT EXISTS idx_timesheets_week_ending ON timesheets(week_ending)',
    'CREATE INDEX IF NOT EXISTS idx_timesheets_status ON timesheets(status)',
    'CREATE INDEX IF NOT EXISTS idx_timesheet_entries_timesheet_id ON timesheet_entries(timesheet_id)',
    'CREATE INDEX IF NOT EXISTS idx_timesheet_entries_entry_date ON timesheet_entries(entry_date)',
    'CREATE INDEX IF NOT EXISTS idx_invoices_project_id ON invoices(project_id)',
    'CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status)',
    'CREATE INDEX IF NOT EXISTS idx_projects_customer_id ON projects(customer_id)',
    'CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status)',
    'CREATE INDEX IF NOT EXISTS idx_projects_po_number ON projects(po_number)',
    'CREATE INDEX IF NOT EXISTS idx_engineer_projects_user_id ON engineer_projects(user_id)',
    'CREATE INDEX IF NOT EXISTS idx_engineer_projects_project_id ON engineer_projects(project_id)',
    'CREATE INDEX IF NOT EXISTS idx_payments_invoice_id ON payments(invoice_id)',
    'CREATE INDEX IF NOT EXISTS idx_engineer_payments_user_id ON engineer_payments(user_id)',
  ];
  for (const sql of indexes) {
    try { db.exec(sql); } catch (e) { /* table may not exist yet */ }
  }
}

function replaceDatabase(newDbPath) {
  if (db) {
    try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (e) { /* ignore */ }
    try { db.pragma('journal_mode = DELETE'); } catch (e) { /* ignore */ }
    db.close();
    db = null;
  }
  // On Windows, WAL/SHM files may remain locked briefly after close.
  // Don't touch them — just overwrite the main .db file.
  // SQLite detects stale WAL on reopen and ignores it.
  const newData = fs.readFileSync(newDbPath);
  fs.writeFileSync(DB_PATH, newData);
  // Try to remove WAL/SHM but don't fail if locked
  for (const suffix of ['-wal', '-shm']) {
    try { fs.unlinkSync(DB_PATH + suffix); } catch (e) { /* locked or missing — OK */ }
  }
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  initSchema();
  console.log('✅ Database replaced and reopened from:', newDbPath);
  return db;
}

// Year-end archives use their own prefix so the 10-backup rotation never deletes them.
// Unlike backupDatabase, failures throw: a year must not close without its archive.
function createYearEndBackup(year) {
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `yearend-${year}-${timestamp}.db`;
  const backupPath = path.join(BACKUP_DIR, filename);
  getDb().exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
  console.log(`✅ Year-end archive created: ${backupPath}`);
  return filename;
}

module.exports = { getDb, backupDatabase, replaceDatabase, createYearEndBackup, BACKUP_DIR };
