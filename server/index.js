const express = require('express');
const cors = require('cors');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const puppeteer = require('puppeteer-core');
const chromium = require('@sparticuz/chromium');
const { getDb, backupDatabase, replaceDatabase, createYearEndBackup, BACKUP_DIR } = require('./db');
const multer = require('multer');
const XLSX = require('xlsx');
const { auth, adminOnly, JWT_SECRET } = require('./middleware');
const { createInvoiceCostCalculator, getEngineerPaymentsInPeriod } = require('./revenue-costs');
const vendorBilling = require('./vendor-billing');
const poLineBilling = require('./po-line-billing');
const invoicePdf = require('./invoice-pdf');
const { normalizeInvoiceLayout } = require('./classic-invoice-page');
const { normalizeBoxCount, BoxCountError } = require('./box-count');
const hoursBudget = require('./hours-budget');
const { parseMercedesItems, parseMercedesContact } = require('./mercedes-po');
const { parseFcaLineItems } = require('./fca-po');
const { getImportWarning } = require('./po-import-check');
const passwordSetup = require('./password-setup');
const { refreshInvoiceStatus } = require('./invoice-status');
const { moveInvoiceToProject, InvoiceMoveError } = require('./invoice-move');
const engineerStatement = require('./engineer-statement');
const { getCarryForwardRanges, getCarryRangeForUser } = require('./payroll-carryover');
const { findLateTimesheets } = require('./payroll-late-timesheets');
const additionalPay = require('./payroll-additional-pay');
const projectAvailability = require('./project-availability');
const { findForeignEntryIds } = require('./timesheet-entry-ownership');
const { createPoLineSubmissions } = require('./po-line-submissions');
const poCharges = require('./po-charges');
const invoiceRecipients = require('./invoice-recipients');
const { restoreProjects } = require('./project-restore');
const { checkEntriesBudget } = require('./entries-budget');
const timesheetReturn = require('./timesheet-return');
const { roundPayToCents, roundPayRows } = require('./pay-rounding');
const invoiceReadyDetail = require('./invoice-ready-detail');
const duplicateDays = require('./duplicate-days');
const { addDailyOvertime } = require('./invoice-overtime');
const decemberHold = require('./december-hold');
const holidayPay = require('./holiday-pay');
const taxName = require('./tax-name');
const { getEarningsPayments, getLetterPayments, get1099Totals } = require('./engineer-payment-totals');
const { buildWorksheet: build1099Worksheet } = require('./form-1099-worksheet');
const { maskBankFields, viewBankDetails } = require('./bank-details');
const { restoreUser } = require('./user-restore');
const vendorBillPayments = require('./vendor-bill-payments');
const remittanceEmail = require('./remittance-email');
const { getCompanyDetails } = require('./company-details');
const { toAdminSettings, toSavableSettings } = require('./admin-settings');
const invoiceCopyEmail = require('./invoice-copy-email');
const pastDueStatement = require('./past-due-statement');
const yearClose = require('./year-close');
const { buildYearEndWorkbook, buildWorkbookFilename } = require('./year-end-workbook');
const engineerData = require('./engineer-data-workbook');

// Route guards that reject changes to records dated in a closed year
const lockClosedYear = {
  timesheet: yearClose.rejectClosedYear(getDb, yearClose.timesheetDates),
  invoice: yearClose.rejectClosedYear(getDb, yearClose.invoiceDates),
  invoiceAmounts: yearClose.rejectClosedYear(getDb, yearClose.invoiceAmountDates),
  paymentDate: yearClose.rejectClosedYear(getDb, yearClose.bodyDates('payment_date')),
  customerPayment: yearClose.rejectClosedYear(getDb, yearClose.customerPaymentDates),
  engineerPayment: yearClose.rejectClosedYear(getDb, yearClose.engineerPaymentDates),
  markPaid: yearClose.rejectClosedYear(getDb, yearClose.markPaidDates),
  writeoff: yearClose.rejectClosedYear(getDb, yearClose.writeoffDates),
  vendorBillPayment: yearClose.rejectClosedYear(getDb, vendorBillPayments.paymentDates),
};

const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || '';
const TAX_ALGORITHM = 'aes-256-gcm';

function encryptTaxId(value) {
  if (!value || !ENCRYPTION_KEY) return '';
  const key = crypto.scryptSync(ENCRYPTION_KEY, 'timetracker-tax-salt', 32);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv(TAX_ALGORITHM, key, iv);
  let encrypted = cipher.update(value, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag();
  return iv.toString('hex') + ':' + authTag.toString('hex') + ':' + encrypted;
}

function decryptTaxId(stored) {
  if (!stored || !ENCRYPTION_KEY) return '';
  try {
    const [ivHex, authTagHex, encrypted] = stored.split(':');
    const key = crypto.scryptSync(ENCRYPTION_KEY, 'timetracker-tax-salt', 32);
    const decipher = crypto.createDecipheriv(TAX_ALGORITHM, key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch {
    return '';
  }
}

function maskTaxId(value) {
  if (!value) return '';
  const clean = value.replace(/[^0-9]/g, '');
  if (clean.length <= 4) return '***-**-' + clean;
  return '***-**-' + clean.slice(-4);
}

const formatMoney = (amt) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amt || 0);

// ─── EMAIL HELPER ─────────────────────────────────────────────────────────────

async function sendTelegram(text, botToken, chatId) {
  const https = require('https');
  const payload = JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' });
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.telegram.org',
      path: `/bot${botToken}/sendMessage`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch { resolve(data); }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function sendNotification(subject, htmlBody, textBody) {
  const db = getDb();
  const settings = {};
  const keys = ['smtp_email', 'smtp_password', 'admin_notification_email', 'notification_method', 'telegram_bot_token', 'telegram_chat_id'];
  const rows = db.prepare(`SELECT key, value FROM settings WHERE key IN (${keys.map(() => '?').join(',')})`).all(...keys);
  for (const row of rows) {
    settings[row.key] = row.value;
  }

  const method = settings.notification_method || 'email';
  if (method === 'none') return;

  // Send email if method is 'email' or 'both'
  if ((method === 'email' || method === 'both') && settings.smtp_email && settings.smtp_password && settings.admin_notification_email) {
    try {
      const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: { user: settings.smtp_email, pass: settings.smtp_password },
      });
      await transporter.sendMail({
        from: settings.smtp_email,
        to: settings.admin_notification_email,
        subject: subject,
        html: htmlBody,
      });
      console.log('Notification email sent successfully');
    } catch (err) {
      console.error('Failed to send notification email:', err.message);
    }
  }

  // Send Telegram if method is 'telegram' or 'both'
  if ((method === 'telegram' || method === 'both') && settings.telegram_bot_token && settings.telegram_chat_id) {
    try {
      const msg = textBody || subject;
      const result = await sendTelegram(msg, settings.telegram_bot_token, settings.telegram_chat_id);
      if (result.ok) {
        console.log('Telegram notification sent successfully');
      } else {
        console.error('Telegram error:', result.description || JSON.stringify(result));
      }
    } catch (err) {
      console.error('Failed to send Telegram notification:', err.message);
    }
  }
}

// Backward-compatible alias
async function sendNotificationEmail(subject, htmlBody) {
  return sendNotification(subject, htmlBody);
}

// Serve React app in production
if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(__dirname, '../client/build')));
}

// ─── AUTH ────────────────────────────────────────────────────────────────────

app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !bcrypt.compareSync(password, user.password))
    return res.status(401).json({ error: 'Invalid credentials' });
  if (user.active === 0)
    return res.status(403).json({ error: 'Account is inactive. Contact your administrator.' });

  // Update last_login timestamp
  db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);

  const token = jwt.sign({ id: user.id, email: user.email, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

app.get('/api/me', auth, (req, res) => {
  const db = getDb();
  // Update last_login when session is validated (user opened the app)
  db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(req.user.id);
  const user = db.prepare('SELECT id, name, email, role, engineer_id, address, city, state, zip, phone, carrier, start_date FROM users WHERE id = ?').get(req.user.id);
  res.json(user);
});

// Self-update profile (engineers can update their own address/phone/carrier)
app.put('/api/me/profile', auth, (req, res) => {
  const { address, city, state, zip, phone, carrier } = req.body;
  const db = getDb();
  const current = db.prepare('SELECT address, city, state, zip, phone, carrier FROM users WHERE id = ?').get(req.user.id);
  const fields = { address, city, state, zip, phone, carrier };
  const logChange = db.prepare('INSERT INTO user_profile_history (user_id, changed_by, field_name, old_value, new_value) VALUES (?, ?, ?, ?, ?)');
  for (const [field, newVal] of Object.entries(fields)) {
    const oldVal = current[field] || '';
    const nv = newVal || '';
    if (oldVal !== nv) {
      logChange.run(req.user.id, 'self', field, oldVal, nv);
    }
  }
  db.prepare('UPDATE users SET address=?, city=?, state=?, zip=?, phone=?, carrier=? WHERE id=?')
    .run(address || '', city || '', state || '', zip || '', phone || '', carrier || '', req.user.id);
  res.json({ success: true });
});

app.put('/api/users/change-password', auth, (req, res) => {
  const { current_password, new_password } = req.body;
  const db = getDb();

  // Get current user
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  // Verify current password
  if (!bcrypt.compareSync(current_password, user.password)) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }

  // Update password
  const hashed = bcrypt.hashSync(new_password, 10);
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashed, req.user.id);

  res.json({ message: 'Password changed successfully' });
});

// ─── BACKUPS ──────────────────────────────────────────────────────────────────

app.post('/api/backups', auth, adminOnly, (req, res) => {
  const result = backupDatabase();
  const fs = require('fs');
  const backups = fs.existsSync(BACKUP_DIR)
    ? fs.readdirSync(BACKUP_DIR)
        .filter(f => f.startsWith('timetracker-') && f.endsWith('.db'))
        .sort().reverse()
        .map(f => ({
          name: f,
          size: fs.statSync(path.join(BACKUP_DIR, f)).size,
          created: fs.statSync(path.join(BACKUP_DIR, f)).mtime,
        }))
    : [];
  res.json({ success: true, backups });
});

app.get('/api/backups', auth, adminOnly, (req, res) => {
  const fs = require('fs');
  const backups = fs.existsSync(BACKUP_DIR)
    ? fs.readdirSync(BACKUP_DIR)
        .filter(f => f.startsWith('timetracker-') && f.endsWith('.db'))
        .sort().reverse()
        .map(f => ({
          name: f,
          size: fs.statSync(path.join(BACKUP_DIR, f)).size,
          created: fs.statSync(path.join(BACKUP_DIR, f)).mtime,
        }))
    : [];
  res.json(backups);
});

// Download a specific backup file
app.get('/api/backups/:filename/download', auth, adminOnly, (req, res) => {
  const fs = require('fs');
  const filename = req.params.filename;
  // Sanitize: only allow timetracker-*.db filenames
  if (!/^timetracker-[\dT\-Z]+\.db$/.test(filename)) {
    return res.status(400).json({ error: 'Invalid backup filename' });
  }
  const filePath = path.join(BACKUP_DIR, filename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Backup file not found' });
  }
  res.download(filePath, filename);
});

// ─── YEAR-END CLOSE ───────────────────────────────────────────────────────────

const YEAR_END_ARCHIVE_PATTERN = /^yearend-\d{4}-[\dT\-Z]+\.db$/;

function sendYearCloseError(res, error, fallbackMessage) {
  if (error instanceof yearClose.YearCloseError) {
    return res.status(error.status).json({ error: error.message });
  }
  console.error(fallbackMessage, error);
  return res.status(500).json({ error: fallbackMessage });
}

app.get('/api/year-close', auth, adminOnly, (req, res) => {
  const db = getDb();
  const state = yearClose.getYearCloseState(db);
  const checklistYear = state.next_year_to_close || state.current_year - 1;
  res.json({ ...state, checklist_year: checklistYear, checklist: yearClose.getYearChecklist(db, checklistYear) });
});

app.get('/api/year-close/:year/workbook', auth, adminOnly, (req, res) => {
  try {
    const year = yearClose.parseYear(req.params.year);
    const db = getDb();
    const companyRow = db.prepare("SELECT value FROM settings WHERE key = 'company_name'").get();
    const companyName = companyRow?.value || 'TimeTracker';
    const buffer = buildYearEndWorkbook(db, year, companyName);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${buildWorkbookFilename(year, companyName)}"`);
    res.send(buffer);
  } catch (error) {
    sendYearCloseError(res, error, 'Could not build the year-end workbook');
  }
});

// ─── ENGINEER DATA EXPORT ─────────────────────────────────────────────────────

function sendEngineerDataWorkbook(res, userId, yearParam) {
  try {
    const year = engineerData.parseExportYear(yearParam);
    const { buffer, filename } = engineerData.buildEngineerDataWorkbook(getDb(), userId, year);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (error) {
    if (error instanceof engineerData.EngineerDataError) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('Could not build the data export', error);
    res.status(500).json({ error: 'Could not build the data export' });
  }
}

// Engineers download their own records; the user id always comes from the login token
app.get('/api/my-data/workbook', auth, (req, res) => {
  sendEngineerDataWorkbook(res, req.user.id, req.query.year);
});

app.get('/api/users/:id/data-workbook', auth, adminOnly, (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'Invalid user id' });
  sendEngineerDataWorkbook(res, userId, req.query.year);
});

app.post('/api/year-close/:year/close', auth, adminOnly, (req, res) => {
  try {
    const year = yearClose.parseYear(req.params.year);
    const result = yearClose.closeYear(getDb(), { year, userId: req.user.id, createArchive: createYearEndBackup });
    res.json({ ...result, message: `${year} is closed. The archive copy is saved as ${result.archive_file}.` });
  } catch (error) {
    sendYearCloseError(res, error, 'Could not close the year');
  }
});

app.post('/api/year-close/:year/reopen', auth, adminOnly, (req, res) => {
  try {
    const year = yearClose.parseYear(req.params.year);
    backupDatabase();
    const result = yearClose.reopenYear(getDb(), { year, userId: req.user.id, reason: req.body?.reason });
    res.json({ ...result, message: `${year} is reopened. Its records can be changed again.` });
  } catch (error) {
    sendYearCloseError(res, error, 'Could not reopen the year');
  }
});

app.get('/api/year-close/archives/:filename/download', auth, adminOnly, (req, res) => {
  const fs = require('fs');
  const filename = req.params.filename;
  if (!YEAR_END_ARCHIVE_PATTERN.test(filename)) {
    return res.status(400).json({ error: 'Invalid archive filename' });
  }
  const filePath = path.join(BACKUP_DIR, filename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Archive file not found' });
  }
  res.download(filePath, filename);
});

// Restore database from uploaded .db file
const dbUpload = multer({ dest: require('os').tmpdir(), limits: { fileSize: 100 * 1024 * 1024 } });
app.post('/api/backups/restore-db', auth, adminOnly, dbUpload.single('database'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }
  try {
    const fs = require('fs');
    // Validate it's a real SQLite file (magic bytes: "SQLite format 3\0")
    const buf = Buffer.alloc(16);
    const fd = fs.openSync(req.file.path, 'r');
    fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    if (buf.toString('utf8', 0, 15) !== 'SQLite format 3') {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'Invalid file — not a SQLite database' });
    }

    // Backup current database first
    backupDatabase();

    // Replace with uploaded file
    replaceDatabase(req.file.path);

    // Clean up temp file
    fs.unlinkSync(req.file.path);

    res.json({ success: true, message: 'Database restored successfully. You may need to refresh the page.' });
  } catch (err) {
    console.error('Restore error:', err);
    res.status(500).json({ error: 'Restore failed: ' + err.message });
  }
});

// ─── SETTINGS ─────────────────────────────────────────────────────────────────

// Public settings for printing (available to all authenticated users)
app.get('/api/settings/print', auth, (req, res) => {
  const db = getDb();
  const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('company_name', 'company_logo')").all();
  const settings = {};
  for (const row of rows) {
    settings[row.key] = row.value;
  }
  res.json(settings);
});

app.get('/api/settings', auth, adminOnly, (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  for (const row of rows) {
    settings[row.key] = row.value;
  }
  res.json(toAdminSettings(settings));
});

app.put('/api/settings', auth, adminOnly, (req, res) => {
  const db = getDb();
  const update = db.prepare('UPDATE settings SET value = ? WHERE key = ?');
  const insert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  const txn = db.transaction(() => {
    for (const [key, value] of Object.entries(toSavableSettings(req.body))) {
      const existing = db.prepare('SELECT id FROM settings WHERE key = ?').get(key);
      if (existing) {
        update.run(value, key);
      } else {
        insert.run(key, value);
      }
    }
  });
  txn();
  res.json({ success: true });
});

// Test email endpoint
app.post('/api/test-email', auth, adminOnly, async (req, res) => {
  const db = getDb();
  const settings = {};
  const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('smtp_email', 'smtp_password', 'admin_notification_email')").all();
  for (const row of rows) {
    settings[row.key] = row.value;
  }

  if (!settings.smtp_email || !settings.smtp_password || !settings.admin_notification_email) {
    return res.status(400).json({ error: 'Email settings not fully configured. Please fill in all email fields and save settings first.' });
  }

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: settings.smtp_email,
        pass: settings.smtp_password,
      },
    });

    await transporter.verify();

    const info = await transporter.sendMail({
      from: settings.smtp_email,
      to: settings.admin_notification_email,
      subject: 'TimeTracker Test Email',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #1e3a5f;">TimeTracker Email Test</h2>
          <p>This is a test email from your TimeTracker system.</p>
          <p>If you received this email, your email configuration is working correctly!</p>
          <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;">
          <p style="color: #64748b; font-size: 12px;">
            Sent from: ${settings.smtp_email}<br>
            Sent to: ${settings.admin_notification_email}<br>
            Time: ${new Date().toLocaleString()}
          </p>
        </div>
      `,
    });

    res.json({
      success: true,
      message: `Test email sent successfully! Message ID: ${info.messageId}`,
      details: {
        messageId: info.messageId,
        accepted: info.accepted,
        rejected: info.rejected
      }
    });
  } catch (err) {
    console.error('Test email failed:', err);
    res.status(500).json({ error: `Failed to send email: ${err.message}` });
  }
});

// Get Telegram chat ID by checking recent messages to the bot
app.post('/api/telegram/get-chat-id', auth, adminOnly, async (req, res) => {
  const db = getDb();
  const tokenRow = db.prepare("SELECT value FROM settings WHERE key = 'telegram_bot_token'").get();
  const botToken = tokenRow?.value;
  if (!botToken) return res.status(400).json({ error: 'Telegram bot token not configured. Save your settings first.' });

  try {
    const https = require('https');
    const data = await new Promise((resolve, reject) => {
      https.get(`https://api.telegram.org/bot${botToken}/getUpdates?limit=10`, (resp) => {
        let d = '';
        resp.on('data', chunk => d += chunk);
        resp.on('end', () => { try { resolve(JSON.parse(d)); } catch { reject(new Error('Invalid response')); } });
      }).on('error', reject);
    });

    if (!data.ok) return res.status(400).json({ error: 'Telegram API error: ' + (data.description || 'Unknown error. Check your bot token.') });

    const messages = data.result || [];
    if (messages.length === 0) {
      return res.status(400).json({ error: 'No messages found. Please open Telegram, find @UTechTimeBot, and send it any message first. Then try again.' });
    }

    // Get the most recent chat ID
    const lastMsg = messages[messages.length - 1];
    const chatId = lastMsg.message?.chat?.id || lastMsg.channel_post?.chat?.id;
    const chatName = lastMsg.message?.chat?.first_name || lastMsg.message?.chat?.title || 'Unknown';

    if (!chatId) return res.status(400).json({ error: 'Could not determine chat ID from messages.' });

    // Save it
    const existing = db.prepare("SELECT id FROM settings WHERE key = 'telegram_chat_id'").get();
    if (existing) {
      db.prepare("UPDATE settings SET value = ? WHERE key = 'telegram_chat_id'").run(String(chatId));
    } else {
      db.prepare("INSERT INTO settings (key, value) VALUES ('telegram_chat_id', ?)").run(String(chatId));
    }

    res.json({ success: true, chat_id: chatId, chat_name: chatName, message: `Chat ID detected: ${chatId} (${chatName}). Saved!` });
  } catch (err) {
    res.status(500).json({ error: 'Failed: ' + err.message });
  }
});

app.post('/api/test-telegram', auth, adminOnly, async (req, res) => {
  const db = getDb();
  const tokenRow = db.prepare("SELECT value FROM settings WHERE key = 'telegram_bot_token'").get();
  const chatRow = db.prepare("SELECT value FROM settings WHERE key = 'telegram_chat_id'").get();
  const botToken = tokenRow?.value;
  const chatId = chatRow?.value;

  if (!botToken) return res.status(400).json({ error: 'Telegram bot token not configured.' });
  if (!chatId) return res.status(400).json({ error: 'Telegram chat ID not detected. Click "Detect Chat ID" first.' });

  try {
    const result = await sendTelegram('TimeTracker test: Telegram notifications are working!', botToken, chatId);
    if (result.ok) {
      res.json({ success: true, message: 'Test message sent to Telegram!' });
    } else {
      res.status(400).json({ error: 'Telegram error: ' + (result.description || 'Unknown error') });
    }
  } catch (err) {
    res.status(500).json({ error: 'Failed: ' + err.message });
  }
});

// ─── HOLIDAYS ─────────────────────────────────────────────────────────────────

app.get('/api/holidays', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { year } = req.query;
  let query = 'SELECT * FROM holidays';
  const params = [];
  if (year) {
    query += " WHERE strftime('%Y', date) = ?";
    params.push(year);
  }
  query += ' ORDER BY date DESC';
  res.json(db.prepare(query).all(...params));
});

app.get('/api/my-holidays', auth, (req, res) => {
  const db = getDb();
  const user = db.prepare('SELECT holiday_pay_eligible, holiday_pay_rate, holiday_pay_rates, holiday_pay_end_date FROM users WHERE id = ?').get(req.user.id);
  if (!user || !user.holiday_pay_eligible) return res.json({ eligible: false, holidays: [] });
  const currentYear = new Date().getFullYear();
  const holidays = db.prepare("SELECT id, name, date, hours FROM holidays WHERE strftime('%Y', date) = ? ORDER BY date").all(String(currentYear))
    .map(holiday => ({ ...holiday, rate: holidayPay.getRateOn(user, holiday.date) }))
    .filter(holiday => holiday.rate > 0);
  res.json({ eligible: true, rate: holidayPay.getRateOn(user, holidayPay.getToday()), holidays });
});

app.post('/api/holidays', auth, adminOnly, (req, res) => {
  const { name, date, hours } = req.body;
  const db = getDb();
  const result = db.prepare('INSERT INTO holidays (name, date, hours) VALUES (?, ?, ?)').run(name, date, hours || 8);
  res.json({ id: result.lastInsertRowid, name, date, hours: hours || 8 });
});

app.put('/api/holidays/:id', auth, adminOnly, (req, res) => {
  const { name, date, hours } = req.body;
  const db = getDb();
  db.prepare('UPDATE holidays SET name=?, date=?, hours=? WHERE id=?').run(name, date, hours, req.params.id);
  res.json({ success: true });
});

app.delete('/api/holidays/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM holidays WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// ─── USERS ───────────────────────────────────────────────────────────────────

app.get('/api/users', auth, adminOnly, (req, res) => {
  const db = getDb();
  const users = db.prepare('SELECT id, name, email, role, engineer_id, active, holiday_pay_eligible, holiday_pay_rate, holiday_pay_rates, holiday_pay_end_date, exclude_from_costs, pay_delay_months, hold_december_pay, address, city, state, zip, start_date, phone, carrier, tax_id, company_name, tax_name_type, bank_routing, bank_account, bank_account_type, bank_routing_2, bank_account_2, bank_account_type_2, bank_pct_1, bank_pct_2, created_at, last_login FROM users ORDER BY name').all();
  const masked = users.map(u => {
    const decrypted = decryptTaxId(u.tax_id);
    return {
      ...holidayPay.withRates(maskBankFields(u)),
      tax_id: undefined,
      tax_id_masked: decrypted ? maskTaxId(decrypted) : '',
      has_tax_id: !!decrypted
    };
  });
  res.json(masked);
});

app.get('/api/users/export-csv', auth, adminOnly, (req, res) => {
  const db = getDb();
  const users = db.prepare('SELECT name, email, role, engineer_id, phone, carrier, address, city, state, zip, start_date, active, holiday_pay_eligible, holiday_pay_rate, holiday_pay_rates, holiday_pay_end_date, pay_delay_months, tax_id, company_name, tax_name_type, bank_routing, bank_account, bank_account_type, bank_routing_2, bank_account_2, bank_account_type_2, bank_pct_1, bank_pct_2, last_login FROM users ORDER BY role, name').all();

  const csvEscape = (val) => {
    if (val == null || val === '') return '';
    const str = String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  };

  const headers = ['Name','Company Name','1099 Name','Email','Role','Engineer ID','Phone','Carrier','Address','City','State','Zip','Start Date','Active','Holiday Eligible','Holiday Rate','Pay Delay Months','Tax ID','Bank Routing','Bank Account','Account Type','Bank Routing 2','Bank Account 2','Account Type 2','Split 1 %','Split 2 %','Last Login'];
  const rows = [headers.join(',')];

  for (const u of users) {
    const taxId = decryptTaxId(u.tax_id);
    rows.push([
      u.name, u.company_name || '', taxName.getTaxNames(u).tax_name, u.email, u.role, u.engineer_id || '', u.phone || '', u.carrier || '',
      u.address || '', u.city || '', u.state || '', u.zip || '', u.start_date || '',
      u.active === 0 ? 'No' : 'Yes',
      u.holiday_pay_eligible ? 'Yes' : 'No',
      holidayPay.withRates(u).holiday_pay_rate || '',
      u.pay_delay_months || '',
      taxId || '',
      u.bank_routing || '', u.bank_account || '', u.bank_account_type || '',
      u.bank_routing_2 || '', u.bank_account_2 || '', u.bank_account_type_2 || '',
      u.bank_pct_1 ?? 100, u.bank_pct_2 ?? 0,
      u.last_login || 'Never'
    ].map(csvEscape).join(','));
  }

  const csv = rows.join('\r\n');
  const date = new Date().toISOString().split('T')[0];
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="UTech_Users_Export_${date}.csv"`);
  res.send(csv);
});

// ─── WELCOME EMAIL / SET PASSWORD ───────────────────────────────────────────

async function sendWelcomeEmail(db, userId, origin) {
  const user = db.prepare('SELECT id, name, email, active FROM users WHERE id = ?').get(userId);
  if (!user) return { status: 404, error: 'User not found' };
  if (!user.email) return { status: 400, error: 'This user has no email address.' };
  if (user.active === 0) return { status: 400, error: 'This user is inactive. Make them active before sending a welcome email.' };
  const settings = {};
  db.prepare("SELECT key, value FROM settings WHERE key IN ('smtp_email', 'smtp_password', 'company_name')").all()
    .forEach(row => { settings[row.key] = row.value; });
  if (!settings.smtp_email || !settings.smtp_password) {
    return { status: 400, error: 'Email is not set up. Add the SMTP email and password in Settings.' };
  }
  const siteUrl = passwordSetup.resolveSiteUrl(origin);
  const token = passwordSetup.createSetupToken(db, user.id);
  const message = passwordSetup.buildWelcomeEmail({
    name: user.name, email: user.email, link: `${siteUrl}/?setup=${token}`, siteUrl, companyName: settings.company_name,
  });
  const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user: settings.smtp_email, pass: settings.smtp_password } });
  await transporter.sendMail({ from: settings.smtp_email, to: user.email, subject: message.subject, html: message.html, text: message.text });
  return { status: 200, message: `Welcome email sent to ${user.email}` };
}

app.post('/api/users/:id/welcome-email', auth, adminOnly, async (req, res) => {
  try {
    const result = await sendWelcomeEmail(getDb(), req.params.id, req.get('origin'));
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ success: true, message: result.message });
  } catch (err) {
    console.error('Failed to send welcome email:', err.message);
    res.status(500).json({ error: 'Failed to send the welcome email: ' + err.message });
  }
});

// Public: lets the set-password page greet the person and spot a dead link before they type.
app.get('/api/password-setup/:token', (req, res) => {
  const user = passwordSetup.findSetupUser(getDb(), req.params.token);
  if (!user) return res.status(404).json({ error: 'This link has expired or was already used. Ask your administrator to send a new one.' });
  res.json({ name: user.name, email: user.email });
});

app.post('/api/password-setup', (req, res) => {
  const { token, password } = req.body || {};
  try {
    const user = passwordSetup.setPasswordWithToken(getDb(), String(token || ''), password);
    res.json({ success: true, email: user.email });
  } catch (err) {
    if (err instanceof passwordSetup.PasswordSetupError) return res.status(400).json({ error: err.message });
    console.error('Failed to set password from link:', err.message);
    res.status(500).json({ error: 'Could not set the password. Try again.' });
  }
});

app.post('/api/users', auth, adminOnly, (req, res) => {
  const { name, email, password, role, engineer_id, pay_delay_months,
          address, city, state, zip, start_date, phone, carrier, tax_id,
          bank_routing, bank_account, bank_account_type,
          bank_routing_2, bank_account_2, bank_account_type_2, bank_pct_1, bank_pct_2 } = req.body;
  const db = getDb();
  if (!name || !email) return res.status(400).json({ error: 'Name and email are required' });
  let taxNameFields, holidayPayFields;
  try {
    taxNameFields = taxName.readTaxNameFields(req.body);
    holidayPayFields = holidayPay.readFields(req.body, null);
  } catch (err) {
    if (err instanceof taxName.TaxNameError || err instanceof holidayPay.HolidayPayError) return res.status(400).json({ error: err.message });
    throw err;
  }
  try {
    // With no password (welcome email path) the account gets a random one nobody knows until they set their own.
    const hash = bcrypt.hashSync(password || crypto.randomBytes(32).toString('hex'), 10);
    const encryptedTaxId = tax_id ? encryptTaxId(tax_id) : '';
    const result = db.prepare(`INSERT INTO users (name, email, password, role, engineer_id, pay_delay_months,
      address, city, state, zip, start_date, phone, carrier, tax_id,
      bank_routing, bank_account, bank_account_type, bank_routing_2, bank_account_2, bank_account_type_2, bank_pct_1, bank_pct_2)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        name, email, hash, role || 'engineer', engineer_id || null,
        parseInt(pay_delay_months) || 0,
        address || '', city || '', state || '', zip || '', start_date || '', phone || '', carrier || '', encryptedTaxId,
        bank_routing || null, bank_account || null, bank_account_type || 'checking',
        bank_routing_2 || null, bank_account_2 || null, bank_account_type_2 || 'checking',
        bank_pct_1 ?? 100, bank_pct_2 ?? 0
      );
    holidayPay.saveFields(db, result.lastInsertRowid, holidayPayFields);
    if (req.body.hold_december_pay) {
      db.prepare('UPDATE users SET hold_december_pay = 1 WHERE id = ?').run(result.lastInsertRowid);
    }
    if (req.body.exclude_from_costs) {
      db.prepare('UPDATE users SET exclude_from_costs = 1 WHERE id = ?').run(result.lastInsertRowid);
    }
    db.prepare('UPDATE users SET company_name = ?, tax_name_type = ? WHERE id = ?')
      .run(taxNameFields.company_name, taxNameFields.tax_name_type, result.lastInsertRowid);
    res.json({ id: result.lastInsertRowid, name, email, role: role || 'engineer' });
  } catch (e) {
    res.status(400).json({ error: 'Email already exists' });
  }
});

app.put('/api/users/:id', auth, adminOnly, (req, res) => {
  const { name, email, role, engineer_id, password,
          address, city, state, zip, start_date, phone, carrier, tax_id,
          bank_routing, bank_account, bank_account_type,
          bank_routing_2, bank_account_2, bank_account_type_2, bank_pct_1, bank_pct_2,
          pay_delay_months, active } = req.body;
  const db = getDb();

  // Company name and 1099 choice change only when the form sends them
  const sendsTaxName = req.body.company_name !== undefined || req.body.tax_name_type !== undefined;
  let taxNameFields = null;
  if (sendsTaxName) {
    try {
      taxNameFields = taxName.readTaxNameFields(req.body);
    } catch (err) {
      if (err instanceof taxName.TaxNameError) return res.status(400).json({ error: err.message });
      throw err;
    }
  }

  // Get current user to preserve banking info and log profile changes
  const current = db.prepare('SELECT holiday_pay_rate, holiday_pay_rates, holiday_pay_end_date, company_name, tax_name_type, tax_id, bank_routing, bank_account, bank_account_type, bank_routing_2, bank_account_2, bank_account_type_2, bank_pct_1, bank_pct_2, address, city, state, zip, phone, carrier, start_date FROM users WHERE id = ?').get(req.params.id);

  let holidayPayFields;
  try {
    holidayPayFields = holidayPay.readFields(req.body, current);
  } catch (err) {
    if (err instanceof holidayPay.HolidayPayError) return res.status(400).json({ error: err.message });
    throw err;
  }

  // Log profile field changes
  const profileFields = { address, city, state, zip, phone, carrier, start_date };
  const logChange = db.prepare('INSERT INTO user_profile_history (user_id, changed_by, field_name, old_value, new_value) VALUES (?, ?, ?, ?, ?)');
  for (const [field, newVal] of Object.entries(profileFields)) {
    const oldVal = current?.[field] || '';
    const nv = newVal || '';
    if (oldVal !== nv) {
      logChange.run(req.params.id, 'admin', field, oldVal, nv);
    }
  }

  const finalTaxId = tax_id !== undefined ? (tax_id ? encryptTaxId(tax_id) : '') : (current?.tax_id || '');
  const finalRouting = bank_routing || current?.bank_routing || null;
  const finalAccount = bank_account || current?.bank_account || null;
  const finalAccountType = bank_account_type || current?.bank_account_type || 'checking';
  const finalRouting2 = bank_routing_2 || current?.bank_routing_2 || null;
  const finalAccount2 = bank_account_2 || current?.bank_account_2 || null;
  const finalAccountType2 = bank_account_type_2 || current?.bank_account_type_2 || 'checking';
  const finalPct1 = bank_pct_1 ?? current?.bank_pct_1 ?? 100;
  const finalPct2 = bank_pct_2 ?? current?.bank_pct_2 ?? 0;

  const finalActive = active !== undefined ? (active ? 1 : 0) : 1;
  const updateFields = `name=?, email=?, role=?, engineer_id=?, active=?,
    address=?, city=?, state=?, zip=?, start_date=?, phone=?, carrier=?, tax_id=?,
    bank_routing=?, bank_account=?, bank_account_type=?,
    bank_routing_2=?, bank_account_2=?, bank_account_type_2=?, bank_pct_1=?, bank_pct_2=?,
    pay_delay_months=?`;

  if (password) {
    const hash = bcrypt.hashSync(password, 10);
    db.prepare(`UPDATE users SET ${updateFields}, password=? WHERE id=?`).run(
      name, email, role, engineer_id, finalActive,
      address || '', city || '', state || '', zip || '', start_date || '', phone || '', carrier || '', finalTaxId,
      finalRouting, finalAccount, finalAccountType,
      finalRouting2, finalAccount2, finalAccountType2, finalPct1, finalPct2,
      pay_delay_months || 0,
      hash, req.params.id
    );
  } else {
    db.prepare(`UPDATE users SET ${updateFields} WHERE id=?`).run(
      name, email, role, engineer_id, finalActive,
      address || '', city || '', state || '', zip || '', start_date || '', phone || '', carrier || '', finalTaxId,
      finalRouting, finalAccount, finalAccountType,
      finalRouting2, finalAccount2, finalAccountType2, finalPct1, finalPct2,
      pay_delay_months || 0,
      req.params.id
    );
  }
  holidayPay.saveFields(db, req.params.id, holidayPayFields);
  if (req.body.exclude_from_costs !== undefined) {
    db.prepare('UPDATE users SET exclude_from_costs = ? WHERE id = ?').run(req.body.exclude_from_costs ? 1 : 0, req.params.id);
  }
  if (req.body.hold_december_pay !== undefined) {
    db.prepare('UPDATE users SET hold_december_pay = ? WHERE id = ?').run(req.body.hold_december_pay ? 1 : 0, req.params.id);
  }
  if (taxNameFields) {
    taxName.logTaxNameChanges(db, req.params.id, 'admin', current, taxNameFields);
    db.prepare('UPDATE users SET company_name = ?, tax_name_type = ? WHERE id = ?')
      .run(taxNameFields.company_name, taxNameFields.tax_name_type, req.params.id);
  }
  res.json({ success: true });
});

app.get('/api/users/:id/tax-id', auth, adminOnly, (req, res) => {
  const db = getDb();
  const user = db.prepare('SELECT tax_id FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const decrypted = decryptTaxId(user.tax_id);
  res.json({ tax_id: decrypted });
});

// Full routing and account numbers for one user. POST because every view is recorded.
app.post('/api/users/:id/bank-details/view', auth, adminOnly, (req, res) => {
  try {
    const details = viewBankDetails(getDb(), req.params.id, req.user.name || req.user.email);
    if (!details) return res.status(404).json({ error: 'User not found' });
    res.set('Cache-Control', 'no-store');
    res.json(details);
  } catch (error) {
    console.error('Failed to show bank details:', error.message);
    res.status(500).json({ error: 'Could not show the bank numbers. Try again.' });
  }
});

// Profile change history for a user (admin only)
app.get('/api/users/:id/profile-history', auth, adminOnly, (req, res) => {
  const db = getDb();
  const history = db.prepare(
    'SELECT * FROM user_profile_history WHERE user_id = ? ORDER BY changed_at DESC'
  ).all(req.params.id);
  res.json(history);
});

app.delete('/api/users/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// ─── CUSTOMERS ───────────────────────────────────────────────────────────────

app.get('/api/customers', auth, (req, res) => {
  const db = getDb();
  res.json(db.prepare('SELECT * FROM customers ORDER BY name').all());
});

app.post('/api/customers', auth, adminOnly, (req, res) => {
  const { name, contact, contact_title, email, phone, address, supplier_number, payment_terms, ap_email, currency_symbol, send_invoice_to_self, edi_invoicing, outlook_invoice_sent_folder, outlook_invoice_received_folder, invoice_layout } = req.body;
  const db = getDb();
  const result = db.prepare('INSERT INTO customers (name, contact, email, phone, address, supplier_number, payment_terms, ap_email, currency_symbol, send_invoice_to_self, edi_invoicing, outlook_invoice_sent_folder, outlook_invoice_received_folder, invoice_layout) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(name, contact, email, phone, address, supplier_number, payment_terms || 'Net 30', ap_email || null, currency_symbol || '$', send_invoice_to_self ? 1 : 0, edi_invoicing ? 1 : 0, outlook_invoice_sent_folder || '', outlook_invoice_received_folder || '', normalizeInvoiceLayout(invoice_layout));
  const customerId = result.lastInsertRowid;

  // Auto-create a contact record if primary contact name is provided
  if (contact && contact.trim()) {
    db.prepare('INSERT INTO customer_contacts (customer_id, name, title, email, phone) VALUES (?, ?, ?, ?, ?)').run(customerId, contact, contact_title || '', email || '', phone || '');
  }

  res.json({ id: customerId, ...req.body });
});

app.put('/api/customers/:id', auth, adminOnly, (req, res) => {
  const { name, contact, email, phone, address, supplier_number, payment_terms, ap_email, currency_symbol, send_invoice_to_self, edi_invoicing, outlook_invoice_sent_folder, outlook_invoice_received_folder, invoice_layout } = req.body;
  const db = getDb();
  db.prepare('UPDATE customers SET name=?, contact=?, email=?, phone=?, address=?, supplier_number=?, payment_terms=?, ap_email=?, currency_symbol=?, send_invoice_to_self=?, edi_invoicing=?, outlook_invoice_sent_folder=?, outlook_invoice_received_folder=?, invoice_layout=? WHERE id=?').run(name, contact, email, phone, address, supplier_number, payment_terms || 'Net 30', ap_email || null, currency_symbol || '$', send_invoice_to_self ? 1 : 0, edi_invoicing ? 1 : 0, outlook_invoice_sent_folder || '', outlook_invoice_received_folder || '', normalizeInvoiceLayout(invoice_layout), req.params.id);
  res.json({ success: true });
});

app.delete('/api/customers/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM customers WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// ─── CUSTOMER CONTACTS ────────────────────────────────────────────────────────

app.get('/api/customers/:id/contacts', auth, (req, res) => {
  const db = getDb();
  const contacts = db.prepare('SELECT * FROM customer_contacts WHERE customer_id = ? ORDER BY name').all(req.params.id);
  res.json(contacts);
});

app.post('/api/customers/:id/contacts', auth, adminOnly, (req, res) => {
  const { name, title, email, phone } = req.body;
  const db = getDb();
  const result = db.prepare('INSERT INTO customer_contacts (customer_id, name, title, email, phone) VALUES (?, ?, ?, ?, ?)').run(req.params.id, name, title, email, phone);
  res.json({ id: result.lastInsertRowid, customer_id: parseInt(req.params.id), ...req.body });
});

app.put('/api/customers/:customerId/contacts/:id', auth, adminOnly, (req, res) => {
  const { name, title, email, phone } = req.body;
  const db = getDb();
  db.prepare('UPDATE customer_contacts SET name=?, title=?, email=?, phone=? WHERE id=?').run(name, title, email, phone, req.params.id);
  res.json({ success: true });
});

app.delete('/api/customers/:customerId/contacts/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM customer_contacts WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// ─── PROJECTS ────────────────────────────────────────────────────────────────

// Hourly projects on the engineer dashboard use the same remaining hours/pay as their
// statement (counts imported months, not-yet-invoiced time and allocations).
function withStatementRemaining(db, userId, project) {
  if (project.project_type !== 'hourly') return project;
  const statement = engineerStatement.getEngineerStatement(db, userId, project.id);
  if (statement.error) return project;
  return { ...project, statement_remaining: engineerStatement.toEngineerView(statement).remaining };
}

app.get('/api/projects', auth, (req, res) => {
  const db = getDb();
  let projects;
  // Admin can fetch projects assigned to a specific engineer via ?for_user=ID
  const forUserId = req.user.role === 'admin' && req.query.for_user ? parseInt(req.query.for_user) : null;
  if (forUserId) {
    projects = db.prepare(`
      SELECT p.*, c.name as customer_name, cc.name as contact_name, ep.pay_rate, ep.bill_rate as my_bill_rate, ep.ot_bill_rate as my_ot_bill_rate, ep.total_payment,
        ep.monthly_pay as monthly_engineer_pay,
        COALESCE((SELECT SUM(te.hours) FROM timesheet_entries te
                  JOIN timesheets ts ON ts.id = te.timesheet_id
                  WHERE ts.project_id = p.id AND ts.user_id = ? AND ts.status = 'approved'), 0) as my_hours_approved,
        COALESCE((SELECT SUM(i.total_amount) FROM invoices i
                  WHERE i.project_id = p.id AND i.voided_date IS NULL), 0) as amount_invoiced,
        COALESCE((SELECT SUM(
                    (te2.hours - COALESCE(ts2.ot_hours, 0)) * ep2.bill_rate
                    + COALESCE(ts2.ot_hours, 0) * COALESCE(ep2.ot_bill_rate, ep2.bill_rate)
                  ) FROM timesheet_entries te2
                  JOIN timesheets ts2 ON ts2.id = te2.timesheet_id
                  LEFT JOIN engineer_projects ep2 ON ep2.user_id = ts2.user_id AND ep2.project_id = ts2.project_id
                  WHERE ts2.project_id = p.id AND ts2.status IN ('draft', 'submitted', 'approved')), 0) as amount_allocated,
        COALESCE((SELECT SUM(ts3.amount) FROM timesheets ts3
                  WHERE ts3.project_id = p.id AND ts3.user_id = ? AND ts3.status IN ('draft', 'submitted', 'approved')), 0) as amount_claimed
      FROM projects p
      JOIN customers c ON p.customer_id = c.id
      LEFT JOIN customer_contacts cc ON p.contact_id = cc.id
      JOIN engineer_projects ep ON ep.project_id = p.id AND ep.user_id = ?
      WHERE p.status = 'active'
      ORDER BY c.name, p.name
    `).all(forUserId, forUserId, forUserId);
  } else if (req.user.role === 'admin') {
    // For admin, compute amount_billed, amount_paid, and amount_allocated from timesheets/invoices
    projects = db.prepare(`
      SELECT p.*, c.name as customer_name, cc.name as contact_name,
        COALESCE(SUM(CASE WHEN p.project_type = 'fixed_price' THEN 0 ELSE te.hours END), 0) as hours_used,
        COALESCE((SELECT SUM(i.total_amount) FROM invoices i
          WHERE i.project_id = p.id AND i.voided_date IS NULL), 0) as amount_billed,
        COALESCE((SELECT SUM(i.amount_paid) FROM invoices i
          WHERE i.project_id = p.id AND i.voided_date IS NULL), 0) as amount_paid,
        COALESCE((SELECT SUM(
                    (te2.hours - COALESCE(ts2.ot_hours, 0)) * ep2.bill_rate
                    + COALESCE(ts2.ot_hours, 0) * COALESCE(ep2.ot_bill_rate, ep2.bill_rate)
                  ) FROM timesheet_entries te2
          JOIN timesheets ts2 ON ts2.id = te2.timesheet_id
          LEFT JOIN engineer_projects ep2 ON ep2.user_id = ts2.user_id AND ep2.project_id = ts2.project_id
          WHERE ts2.project_id = p.id AND ts2.status IN ('submitted', 'approved')
          AND te2.invoice_id IS NULL), 0) as amount_unbilled,
        (SELECT GROUP_CONCAT(pl.description, ' | ') FROM customer_po_lines pl
          WHERE pl.project_id = p.id) as po_line_text
      FROM projects p
      JOIN customers c ON p.customer_id = c.id
      LEFT JOIN customer_contacts cc ON p.contact_id = cc.id
      LEFT JOIN timesheets ts ON ts.project_id = p.id AND ts.status = 'approved'
      LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
      LEFT JOIN engineer_projects ep ON ep.project_id = p.id AND ep.user_id = ts.user_id
      GROUP BY p.id ORDER BY c.name, p.name
    `).all();
  } else {
    // For engineers: show personal hours and project-wide hours separately
    // my_hours_approved/pending = this engineer only
    // project_hours_approved/pending = all engineers on this project
    projects = db.prepare(`
      SELECT p.*, c.name as customer_name, cc.name as contact_name, ep.pay_rate, ep.bill_rate as my_bill_rate, ep.ot_bill_rate as my_ot_bill_rate, ep.total_payment,
        -- My personal hours (this engineer only)
        COALESCE((SELECT SUM(te.hours) FROM timesheet_entries te
                  JOIN timesheets ts ON ts.id = te.timesheet_id
                  WHERE ts.project_id = p.id AND ts.user_id = ? AND ts.status = 'approved'), 0) as my_hours_approved,
        COALESCE((SELECT SUM(te.hours) FROM timesheet_entries te
                  JOIN timesheets ts ON ts.id = te.timesheet_id
                  WHERE ts.project_id = p.id AND ts.user_id = ? AND ts.status IN ('draft', 'submitted')), 0) as my_hours_pending,
        -- Project-wide hours (all engineers)
        COALESCE((SELECT SUM(te.hours) FROM timesheet_entries te
                  JOIN timesheets ts ON ts.id = te.timesheet_id
                  WHERE ts.project_id = p.id AND ts.status = 'approved'), 0) as project_hours_approved,
        COALESCE((SELECT SUM(te.hours) FROM timesheet_entries te
                  JOIN timesheets ts ON ts.id = te.timesheet_id
                  WHERE ts.project_id = p.id AND ts.status IN ('draft', 'submitted')), 0) as project_hours_pending,
        -- Budgeted hours for this engineer (PO / bill rate)
        CASE
          WHEN p.project_type = 'fixed_price' THEN NULL
          WHEN ep.bill_rate > 0 THEN ROUND(p.po_amount / ep.bill_rate, 1)
          ELSE NULL
        END as budgeted_hours,
        -- Amount already invoiced (non-voided)
        COALESCE((SELECT SUM(i.total_amount) FROM invoices i
                  WHERE i.project_id = p.id AND i.voided_date IS NULL), 0) as amount_invoiced,
        -- Amount allocated (all hours * bill rate, including draft/submitted/approved)
        COALESCE((SELECT SUM(
                    (te2.hours - COALESCE(ts2.ot_hours, 0)) * ep2.bill_rate
                    + COALESCE(ts2.ot_hours, 0) * COALESCE(ep2.ot_bill_rate, ep2.bill_rate)
                  ) FROM timesheet_entries te2
                  JOIN timesheets ts2 ON ts2.id = te2.timesheet_id
                  LEFT JOIN engineer_projects ep2 ON ep2.user_id = ts2.user_id AND ep2.project_id = ts2.project_id
                  WHERE ts2.project_id = p.id AND ts2.status IN ('draft', 'submitted', 'approved')), 0) as amount_allocated,
        -- Fixed price: total claimed via timesheets (this engineer only)
        COALESCE((SELECT SUM(ts3.amount) FROM timesheets ts3
                  WHERE ts3.project_id = p.id AND ts3.user_id = ? AND ts3.status IN ('draft', 'submitted', 'approved')), 0) as amount_claimed
      FROM projects p
      JOIN customers c ON p.customer_id = c.id
      LEFT JOIN customer_contacts cc ON p.contact_id = cc.id
      JOIN engineer_projects ep ON ep.project_id = p.id AND ep.user_id = ?
      WHERE p.status = 'active'
      ORDER BY c.name, p.name
    `).all(req.user.id, req.user.id, req.user.id, req.user.id);
    projects = projects.map(project => withStatementRemaining(db, req.user.id, project));
  }
  res.json(projects);
});

// Parse PO PDF (FCA or Mercedes) and extract project fields
const poUpload = multer({ dest: require('os').tmpdir(), limits: { fileSize: 5 * 1024 * 1024 } });
app.post('/api/parse-po', auth, adminOnly, poUpload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const fs = require('fs');
    const pdfParse = require('pdf-parse');
    const dataBuffer = fs.readFileSync(req.file.path);
    const pdf = await pdfParse(dataBuffer);
    fs.unlinkSync(req.file.path);
    const text = pdf.text;

    const isMercedes = text.includes('Mercedes-Benz') || text.includes('MBUSI') || text.includes('Document Number:\n');
    const isFCA = text.includes('Plant Code:') || text.includes('Chrysler') || text.includes('Stellantis');
    const isAlabama = text.includes('State of Alabama') && text.includes('Division of Procurement');
    const isRockwell = text.includes('Rockwell Automation') || text.includes('rockwellautomation.com');

    let result;
    if (isAlabama) {
      result = parseAlabamaPoPdf(text);
    } else if (isRockwell && !isFCA && !isMercedes) {
      result = parseRockwellPoPdf(text);
    } else if (isMercedes && !isFCA) {
      result = parseMercedesPoPdf(text);
    } else {
      result = parseFcaPoPdf(text);
    }

    res.json({ ...result, import_warning: getImportWarning(text, result) });
  } catch (err) {
    if (req.file) { try { require('fs').unlinkSync(req.file.path); } catch(e) {} }
    res.status(500).json({ error: 'Failed to parse PO PDF: ' + err.message });
  }
});

function parseAlabamaPoPdf(text) {
  const poMatch = text.match(/ORDER\s*#\s*(PO\d+)/);
  const poNumber = poMatch ? poMatch[1] : '';

  const dateMatch = text.match(/ORDER\s*#\s*PO\d+\s*\n([\d/]+)/);
  const poDate = dateMatch ? dateMatch[1] : '';

  let description = '';
  const descMatch = text.match(/TOTAL\n\d+([A-Z][\s\S]*?)(?:\nComments:|\n-)/);
  if (descMatch) {
    description = descMatch[1].trim().split('\n')[0].trim();
  }

  let netAmount = '';
  const totalMatch = text.match(/Total\s+([\d,.]+)\s*USD/);
  if (totalMatch) netAmount = totalMatch[1].replace(/,/g, '');

  let unitPrice = '';
  let quantity = '';

  const priceMatch = text.match(/\@\s*\n?\$\s*([\d,.]+)/);
  if (priceMatch) {
    unitPrice = priceMatch[1].replace(/,/g, '');
  }

  if (!netAmount) {
    const amtMatch = text.match(/Total\s+([\d,.]+)\s*USD/);
    if (amtMatch) netAmount = amtMatch[1].replace(/,/g, '');
  }

  if (unitPrice && netAmount) {
    const up = parseFloat(unitPrice);
    const na = parseFloat(netAmount);
    if (up > 0) quantity = Math.round(na / up).toString();
  }

  let requesterName = '';
  let requesterEmail = '';
  const reqMatch = text.match(/Requestor:\s*(.+?)(?:\n|$)/);
  if (reqMatch) requesterName = reqMatch[1].trim();
  const emailMatch = text.match(/Email:\s*([\w.@-]+)/);
  if (emailMatch) requesterEmail = emailMatch[1].trim();

  let location = '';
  const deliverMatch = text.match(/DELIVER TO[\s\S]*?Address:\s*([\s\S]*?)(?:\n\s*UNITED STATES)/);
  if (deliverMatch) {
    location = deliverMatch[1].replace(/\n/g, ', ').replace(/\s{2,}/g, ' ').replace(/,\s*,/g, ',').trim();
  }

  return {
    po_number: poNumber,
    name: description,
    edi_plant_code: '',
    edi_uom: '',
    po_amount: netAmount ? parseFloat(netAmount).toFixed(2) : (unitPrice && quantity ? (parseFloat(unitPrice) * parseFloat(quantity)).toFixed(2) : ''),
    unit_price: unitPrice ? parseFloat(unitPrice).toFixed(2) : '',
    quantity: quantity,
    location: location,
    po_date: poDate,
    requester_name: requesterName,
    requester_email: requesterEmail,
  };
}

function parseRockwellPoPdf(text) {
  const poMatch = text.match(/PO number\/date\n(\d+)\s*\/\s*([\d/]+)/);
  const poNumber = poMatch ? poMatch[1] : '';
  const poDate = poMatch ? poMatch[2] : '';

  const vendorMatch = text.match(/Your vendor number with us\n(\d+)/);
  const vendorNumber = vendorMatch ? vendorMatch[1] : '';

  let requesterName = '';
  let requesterEmail = '';
  const contactMatch = text.match(/contact:([\s\S]*?)\/([\w.@]+)/i);
  if (contactMatch) {
    requesterName = contactMatch[1].replace(/\n/g, ' ').replace(/\s+/g, ' ').trim();
    requesterEmail = contactMatch[2].trim();
  }
  if (!requesterName) {
    const reqMatch = text.match(/REQUESTOR:\s*(.+?)(?:\n|$)/);
    if (reqMatch) requesterName = reqMatch[1].trim();
  }

  let location = '';
  const cityStateMatch = text.match(/REQUESTOR:[\s\S]*?(\w+)\s+(MI|OH|WI|IN|IL|CA|TX|NY|PA|GA|NC|SC|FL|AL|TN|KY|VA|WA|OR|AZ|CO|MN|IA|MO|WV|MD|NJ|CT|MA|NH|VT|ME|RI|DE|DC|NM|NV|UT|ID|MT|WY|ND|SD|NE|KS|OK|AR|LA|MS|HI|AK|PR)\s+(\d{5})/);
  if (cityStateMatch) {
    location = cityStateMatch[1] + ' ' + cityStateMatch[2] + ' ' + cityStateMatch[3];
  }

  const lineItems = [];
  const serviceSection = text.match(/The item covers the following services:([\s\S]*?)(?:The following documents|_{5,}|Total net value)/);
  if (serviceSection) {
    const svcText = serviceSection[1];
    const svcLinePattern = /(\d+)([\w\s.,'/-]+)\n\s+([\d,.]+)\s+(HR|LO|EA|MON|PCE)\s+([\d,.]+)\s+([\d,.]+)/g;
    let svcMatch;
    while ((svcMatch = svcLinePattern.exec(svcText)) !== null) {
      lineItems.push({
        line_number: parseInt(svcMatch[1]),
        description: svcMatch[2].trim(),
        quantity: parseFloat(svcMatch[3].replace(/,/g, '')),
        uom: svcMatch[4],
        unit_price: parseFloat(svcMatch[5].replace(/,/g, '')),
        po_line_amount: parseFloat(svcMatch[6].replace(/,/g, '')),
      });
    }
  }

  let description = '';
  let quantity = '';
  let unitPrice = '';
  let uom = '';
  let netAmount = '';

  if (lineItems.length > 0) {
    description = lineItems[0].description;
    quantity = String(lineItems[0].quantity);
    unitPrice = String(lineItems[0].unit_price);
    uom = lineItems[0].uom;
    netAmount = lineItems.reduce((sum, li) => sum + li.po_line_amount, 0).toFixed(2);
  } else {
    const totalMatch = text.match(/Total net value incl\. tax\s*USD\s*([\d,.]+)/);
    if (totalMatch) netAmount = totalMatch[1].replace(/,/g, '');

    const itemDescMatch = text.match(/The item covers the following services:\n\d+([\w\s.,'/-]+?)(?:\n)/);
    if (itemDescMatch) description = itemDescMatch[1].trim();

    const priceMatch = text.match(/([\d,.]+)\s+(HR|LO|EA|MON|PCE)\s+([\d,.]+)\s+([\d,.]+)/);
    if (priceMatch) {
      quantity = parseFloat(priceMatch[1].replace(/,/g, '')).toString();
      uom = priceMatch[2];
      unitPrice = priceMatch[3].replace(/,/g, '');
    }
  }

  const result = {
    po_number: poNumber,
    name: description,
    edi_plant_code: '',
    edi_uom: lineItems.length <= 1 ? uom : '',
    po_amount: netAmount || '',
    unit_price: lineItems.length <= 1 ? unitPrice : '',
    quantity: lineItems.length <= 1 ? quantity : '',
    edi_po_quantity: lineItems.length <= 1 ? quantity : '',
    edi_unit_price: lineItems.length <= 1 ? unitPrice : '',
    location: location,
    po_date: poDate,
    requester_name: requesterName,
    requester_email: requesterEmail,
    vendor_number: vendorNumber,
  };

  if (lineItems.length > 1) {
    result.line_items = lineItems;
  }

  return result;
}

function parseFcaPoPdf(text) {
  const poMatch = text.match(/Purchase Order:\s*(\d+)/);
  const plantMatch = text.match(/Plant Code:\s*(\d+)/);
  const dateMatch = text.match(/Original Document Date:\s*([\d/]+)/);

  const lineItems = parseFcaLineItems(text);

  let description = '';
  let uom = '';
  let quantity = '';
  let unitPrice = '';

  if (lineItems.length > 0) {
    description = lineItems[0].description;
    uom = lineItems[0].uom;
    quantity = String(lineItems[0].quantity);
    unitPrice = String(lineItems[0].unit_price);
  } else {
    const uomMatch = text.match(/([\d,.]+)(HR|LO|EA|MON|PCE|UN)([\d,.]+)\/1\//);
    if (uomMatch) {
      quantity = parseFloat(uomMatch[1].replace(/,/g, '')).toString();
      uom = uomMatch[2];
      unitPrice = uomMatch[3].replace(/,/g, '');
    }
    const descMatch = text.match(/Item\s*Material[\s\S]*?\n\d+(.+?)(?:\n|Delivery date)/);
    if (descMatch) description = descMatch[1].trim();
  }

  // Calculate total PO amount from all line items, or fall back to USD amounts in text
  let netAmount = '';
  if (lineItems.length > 0) {
    netAmount = lineItems.reduce((sum, li) => sum + li.po_line_amount, 0).toFixed(2);
  } else {
    const amounts = [...text.matchAll(/([\d,.]+)\s*USD/g)];
    if (amounts.length >= 2) {
      netAmount = amounts[amounts.length - 1][1].replace(/,/g, '');
    } else if (amounts.length === 1) {
      netAmount = amounts[0][1].replace(/,/g, '');
    }
  }

  let requesterName = '';
  let requesterEmail = '';
  const reqSection = text.match(/Requester\n([\s\S]*?)(?:Vendor Address|$)/);
  if (reqSection) {
    const lines = reqSection[1].split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length > 0 && !lines[0].startsWith('Vendor')) {
      requesterName = lines[0];
    }
    const emailLine = lines.find(l => l.includes('@'));
    if (emailLine) requesterEmail = emailLine;
  }
  if (!requesterName) {
    const nameMatch = text.match(/NAME\s*-\s*(.+?)(?:\s+EMAIL|\n)/i);
    if (nameMatch) requesterName = nameMatch[1].trim();
  }
  if (!requesterEmail) {
    const emailMatch = text.match(/EMAIL\s*-\s*\n?([\w.@]+)/i);
    if (emailMatch) requesterEmail = emailMatch[1].trim();
  }

  const deliveryMatch = text.match(/Delivery Address:\s*\n?\s*(.+?)(?:\n|Plant Code)/s);
  let location = '';
  if (deliveryMatch) {
    location = deliveryMatch[1].replace(/\n/g, ', ').replace(/\s+/g, ' ').trim();
  }

  const result = {
    po_number: poMatch ? poMatch[1] : '',
    name: description,
    edi_plant_code: plantMatch ? plantMatch[1] : '',
    edi_uom: lineItems.length <= 1 ? uom : '',
    po_amount: netAmount || (unitPrice && quantity ? (parseFloat(unitPrice) * parseFloat(quantity)).toFixed(2) : ''),
    unit_price: lineItems.length <= 1 ? unitPrice : '',
    quantity: lineItems.length <= 1 ? quantity : '',
    edi_po_quantity: lineItems.length <= 1 ? quantity : '',
    edi_unit_price: lineItems.length <= 1 ? unitPrice : '',
    location: location,
    po_date: dateMatch ? dateMatch[1] : '',
    requester_name: requesterName,
    requester_email: requesterEmail,
  };

  if (lineItems.length > 1) {
    result.line_items = lineItems;
  }

  return result;
}

function parseMercedesPoPdf(text) {
  let poNumber = '', poDate = '', description = '', quantity = '', unitPrice = '', netAmount = '';
  let requesterName = '', requesterEmail = '';
  let location = '';
  let lineItems = [];

  const isSpanishFormat = text.includes('Número de documento:') || text.includes('Pedido\n');
  const isNewFormat = text.includes('Document Number:\n');

  if (isSpanishFormat) {
    const docMatch = text.match(/Número de documento:\s*(\d+)/);
    if (docMatch) poNumber = docMatch[1];

    const dateMatch = text.match(/Fecha:\s*([\d.]+)/);
    if (dateMatch) {
      const parts = dateMatch[1].split('.');
      if (parts.length === 3) poDate = parts[1] + '/' + parts[0] + '/' + parts[2];
    }

    const contactMatch = text.match(/Persona de contacto:\s*\n(.+)\n[+\d ]+\n([\w.@-]+)/);
    if (contactMatch) {
      requesterName = contactMatch[1].trim();
      requesterEmail = contactMatch[2].trim();
    }
    if (!requesterName) {
      const techMatch = text.match(/Contacto para cuestiones técnicas[^:]*:\s*\n(.+)\n[+\d ]+\n([\w.@-]+)/);
      if (techMatch) {
        requesterName = techMatch[1].trim();
        requesterEmail = techMatch[2].trim();
      }
    }

    const descMatch = text.match(/Artículo\s*\d+\s*\nDescripción\n(.+)\nCantidad/s);
    if (descMatch) description = descMatch[1].trim().split('\n')[0].trim();
    if (!description) {
      const descAlt = text.match(/Descripción\n(.+?)(?:\n|$)/);
      if (descAlt) description = descAlt[1].trim();
    }

    const parseEuropeanNumber = (str) => str.replace(/\./g, '').replace(',', '.');

    const netMatch = text.match(/Valor neto total\s*\n([\d.,]+)\s*EUR/);
    if (netMatch) netAmount = parseEuropeanNumber(netMatch[1]);
    if (!netAmount) {
      const netAlt = text.match(/Precio neto total\s*\n([\d.,]+)\s*EUR/);
      if (netAlt) netAmount = parseEuropeanNumber(netAlt[1]);
    }

    const qtyMatch = text.match(/Cantidad\s*\n([\d.,]+)\s/);
    if (qtyMatch) quantity = parseFloat(parseEuropeanNumber(qtyMatch[1])).toString();

    const priceMatch = text.match(/Precio por unidad\s*\n([\d.,]+)\s*EUR/);
    if (priceMatch) unitPrice = parseEuropeanNumber(priceMatch[1]);

    const locMatch = text.match(/Centro de consumo:\s*(.+?)(?:\n|$)/);
    if (locMatch) location = locMatch[1].trim();

  } else if (isNewFormat) {
    const docMatch = text.match(/Document Number:\s*\n(\d+)/);
    if (docMatch) poNumber = docMatch[1];

    const dateMatch = text.match(/Date:([\d]+-\w+-\d+)/);
    if (dateMatch) poDate = dateMatch[1];

    const contact = parseMercedesContact(text);
    requesterName = contact.name;
    requesterEmail = contact.email;

    lineItems = parseMercedesItems(text);
    const descMatch = text.match(/Item 1\s+\nDescription\n(.+)\nQuantity/);
    if (descMatch) description = descMatch[1].trim();

    const netMatch = text.match(/Total Net Value\s*\n([\d,.]+)\s*USD/);
    if (netMatch) netAmount = netMatch[1].replace(/,/g, '');

    const qtyMatch = text.match(/Quantity\s*\n([\d,.]+)\s+/);
    if (qtyMatch) quantity = parseFloat(qtyMatch[1].replace(/,/g, '')).toString();

    const priceMatch = text.match(/Price Per Unit\s*\n([\d,.]+)\s*USD/);
    if (priceMatch) unitPrice = priceMatch[1].replace(/,/g, '');

    const locMatch = text.match(/Consumption plant:\s*(.+?)(?:\n|$)/);
    if (locMatch) location = locMatch[1].trim();
  } else {
    const docMatch = text.match(/Document no\.\s*Date\s*\n(\d{10})(\d{2}\/\d{2}\/\d{4})/);
    if (docMatch) { poNumber = docMatch[1]; poDate = docMatch[2]; }

    const nameMatch = text.match(/Name:\s+(.+)/);
    if (nameMatch) requesterName = nameMatch[1].trim();
    const emailMatch = text.match(/Email:\s+([\w.@-]+)/);
    if (emailMatch) requesterEmail = emailMatch[1].trim();

    const itemMatch = text.match(/\d{5}(.+)\n\s*([\d,.]+)\s+\w[\w. ]*\s+([\d,.]+)\d\s+\w+\s+([\d,.]+)/);
    if (itemMatch) {
      description = itemMatch[1].trim();
      quantity = parseFloat(itemMatch[2].replace(/,/g, '')).toString();
      unitPrice = itemMatch[3].replace(/,/g, '');
      netAmount = itemMatch[4].replace(/,/g, '');
    }

    if (!netAmount) {
      const totalMatch = text.match(/Total net value excl\. tax\s+([\d,.]+)/);
      if (totalMatch) netAmount = totalMatch[1].replace(/,/g, '');
    }
  }

  const multiLine = lineItems.length > 1;
  const result = {
    po_number: poNumber,
    name: description,
    edi_plant_code: '',
    edi_uom: '',
    po_amount: netAmount || (unitPrice && quantity ? (parseFloat(unitPrice) * parseFloat(quantity)).toFixed(2) : ''),
    unit_price: multiLine ? '' : unitPrice,
    quantity: multiLine ? '' : quantity,
    location: location || 'MBUSI Tuscaloosa',
    po_date: poDate,
    requester_name: requesterName,
    requester_email: requesterEmail,
  };
  if (multiLine) result.line_items = lineItems;
  return result;
}

app.get('/api/projects/:id/hours-budget', auth, adminOnly, (req, res) => {
  const budget = hoursBudget.getHoursBudget(getDb(), req.params.id);
  if (!budget) return res.status(404).json({ error: 'Project not found' });
  res.json(budget);
});

app.put('/api/projects/:id/hours-plan', auth, adminOnly, (req, res) => {
  const db = getDb();
  if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(req.params.id)) {
    return res.status(404).json({ error: 'Project not found' });
  }
  try {
    const plan = hoursBudget.saveHoursPlan(db, req.params.id, req.body.plan);
    res.json({ plan });
  } catch (error) {
    if (error instanceof hoursBudget.HoursPlanError) return res.status(400).json({ error: error.message });
    throw error;
  }
});

app.post('/api/projects', auth, adminOnly, (req, res) => {
  const { customer_id, contact_id, name, description, po_number, po_amount, location, status, include_timesheets, project_type, total_cost, requires_daily_logs, billing_method, monthly_engineer_pay, monthly_invoice_amount, internal, edi_uom, edi_plant_code, edi_po_quantity, edi_unit_price, overtime_type, invoice_consolidate, unit_price } = req.body;
  const db = getDb();
  let boxCount;
  let availableFrom;
  let invoiceCcEmails;
  try {
    boxCount = normalizeBoxCount(req.body.box_count);
    availableFrom = projectAvailability.normalizeAvailableFrom(req.body.available_from);
    invoiceCcEmails = req.body.invoice_cc_emails === undefined
      ? null
      : invoiceRecipients.normalizeEmailList(req.body.invoice_cc_emails, 'Also send invoices to');
  } catch (error) {
    if (error instanceof BoxCountError || error instanceof projectAvailability.AvailabilityError
      || error instanceof invoiceRecipients.InvoiceRecipientsError) {
      return res.status(400).json({ error: error.message });
    }
    throw error;
  }
  if (po_number && po_number.trim()) {
    const existing = db.prepare('SELECT id, name FROM projects WHERE po_number = ?').get(po_number.trim());
    if (existing) {
      return res.status(409).json({ error: `A project with PO number "${po_number}" already exists: "${existing.name}"` });
    }
  }
  const result = db.prepare('INSERT INTO projects (customer_id, contact_id, name, description, po_number, po_amount, location, status, include_timesheets, project_type, total_cost, requires_daily_logs, billing_method, monthly_engineer_pay, monthly_invoice_amount, internal, edi_uom, edi_plant_code, edi_po_quantity, edi_unit_price, overtime_type, invoice_consolidate, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(customer_id, contact_id || null, name, description || null, po_number, po_amount || 0, location, status || 'active', include_timesheets !== false ? 1 : 0, project_type || 'hourly', total_cost || 0, requires_daily_logs !== false ? 1 : 0, billing_method || 'percentage', monthly_engineer_pay || 0, monthly_invoice_amount || 0, internal ? 1 : 0, edi_uom || '', edi_plant_code || '', edi_po_quantity || 0, edi_unit_price || 0, overtime_type || 'none', invoice_consolidate ? 1 : 0, unit_price || 0);
  if (req.body.show_invoice_period === false) {
    db.prepare('UPDATE projects SET show_invoice_period = 0 WHERE id = ?').run(result.lastInsertRowid);
  }
  if (boxCount !== null) {
    db.prepare('UPDATE projects SET box_count = ? WHERE id = ?').run(boxCount, result.lastInsertRowid);
  }
  if (availableFrom !== null) {
    db.prepare('UPDATE projects SET available_from = ? WHERE id = ?').run(availableFrom, result.lastInsertRowid);
  }
  if (invoiceCcEmails) {
    db.prepare('UPDATE projects SET invoice_cc_emails = ? WHERE id = ?').run(invoiceCcEmails, result.lastInsertRowid);
  }
  res.json({ id: result.lastInsertRowid, ...req.body });
});

app.put('/api/projects/:id', auth, adminOnly, (req, res) => {
  const { customer_id, contact_id, name, description, po_number, po_amount, location, status, include_timesheets, project_type, total_cost, requires_daily_logs, billing_method, monthly_engineer_pay, monthly_invoice_amount, internal, edi_uom, edi_plant_code, edi_po_quantity, edi_unit_price, overtime_type, invoice_consolidate, confirm_inactive, unit_price } = req.body;
  const db = getDb();
  let boxCount;
  let availableFrom;
  let invoiceCcEmails;
  try {
    boxCount = normalizeBoxCount(req.body.box_count);
    availableFrom = projectAvailability.normalizeAvailableFrom(req.body.available_from);
    invoiceCcEmails = req.body.invoice_cc_emails === undefined
      ? null
      : invoiceRecipients.normalizeEmailList(req.body.invoice_cc_emails, 'Also send invoices to');
  } catch (error) {
    if (error instanceof BoxCountError || error instanceof projectAvailability.AvailabilityError
      || error instanceof invoiceRecipients.InvoiceRecipientsError) {
      return res.status(400).json({ error: error.message });
    }
    throw error;
  }

  if (po_number && po_number.trim()) {
    const existing = db.prepare('SELECT id, name FROM projects WHERE po_number = ? AND id != ?').get(po_number.trim(), req.params.id);
    if (existing) {
      return res.status(409).json({ error: `A project with PO number "${po_number}" already exists: "${existing.name}"` });
    }
  }

  if (status === 'inactive' && !confirm_inactive) {
    const current = db.prepare('SELECT status FROM projects WHERE id = ?').get(req.params.id);
    if (current && current.status === 'active') {
      const openInvoices = db.prepare(`
        SELECT COUNT(*) as count, COALESCE(SUM(total_amount - amount_paid), 0) as balance
        FROM invoices WHERE project_id = ? AND status IN ('unpaid', 'partial')
      `).get(req.params.id);
      if (openInvoices.count > 0) {
        return res.status(409).json({
          error: `This project has ${openInvoices.count} open invoice(s) with $${openInvoices.balance.toFixed(2)} outstanding. Make inactive anyway?`,
          open_count: openInvoices.count,
          open_balance: openInvoices.balance
        });
      }
    }
  }

  db.prepare('UPDATE projects SET customer_id=?, contact_id=?, name=?, description=?, po_number=?, po_amount=?, location=?, status=?, include_timesheets=?, project_type=?, total_cost=?, requires_daily_logs=?, billing_method=?, monthly_engineer_pay=?, monthly_invoice_amount=?, internal=?, edi_uom=?, edi_plant_code=?, edi_po_quantity=?, edi_unit_price=?, overtime_type=?, invoice_consolidate=?, unit_price=? WHERE id=?').run(customer_id, contact_id || null, name, description || null, po_number, po_amount, location, status, include_timesheets ? 1 : 0, project_type || 'hourly', total_cost || 0, requires_daily_logs ? 1 : 0, billing_method || 'percentage', monthly_engineer_pay || 0, monthly_invoice_amount || 0, internal ? 1 : 0, edi_uom || '', edi_plant_code || '', edi_po_quantity || 0, edi_unit_price || 0, overtime_type || 'none', invoice_consolidate ? 1 : 0, unit_price || 0, req.params.id);
  if (req.body.show_invoice_period !== undefined) {
    db.prepare('UPDATE projects SET show_invoice_period = ? WHERE id = ?').run(req.body.show_invoice_period ? 1 : 0, req.params.id);
  }
  if (req.body.box_count !== undefined) {
    db.prepare('UPDATE projects SET box_count = ? WHERE id = ?').run(boxCount, req.params.id);
  }
  if (req.body.available_from !== undefined) {
    db.prepare('UPDATE projects SET available_from = ? WHERE id = ?').run(availableFrom, req.params.id);
  }
  if (invoiceCcEmails !== null) {
    db.prepare('UPDATE projects SET invoice_cc_emails = ? WHERE id = ?').run(invoiceCcEmails, req.params.id);
  }
  res.json({ success: true });
});

app.delete('/api/projects/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  try {
    // Check for related invoices
    const invoices = db.prepare('SELECT COUNT(*) as count FROM invoices WHERE project_id = ?').get(req.params.id);
    if (invoices.count > 0) {
      return res.status(400).json({ error: `Cannot delete: ${invoices.count} invoice(s) exist for this project. Delete invoices first.` });
    }

    // Delete related records first
    db.prepare('DELETE FROM timesheet_entries WHERE timesheet_id IN (SELECT id FROM timesheets WHERE project_id = ?)').run(req.params.id);
    db.prepare('DELETE FROM timesheets WHERE project_id = ?').run(req.params.id);
    db.prepare('DELETE FROM engineer_projects WHERE project_id = ?').run(req.params.id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Error deleting project:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── ENGINEER PROJECT ASSIGNMENTS ────────────────────────────────────────────

app.get('/api/projects/:id/engineers', auth, adminOnly, (req, res) => {
  const db = getDb();
  const engineers = db.prepare(`
    SELECT ep.*, u.name, u.email, u.engineer_id
    FROM engineer_projects ep
    JOIN users u ON u.id = ep.user_id
    WHERE ep.project_id = ?
  `).all(req.params.id);
  res.json(engineers);
});

app.post('/api/projects/:id/engineers', auth, adminOnly, (req, res) => {
  const { user_id, pay_rate, bill_rate, total_payment, monthly_pay, monthly_bill, max_hours, ot_pay_rate, ot_bill_rate } = req.body;
  const db = getDb();
  try {
    db.prepare('INSERT OR REPLACE INTO engineer_projects (user_id, project_id, pay_rate, bill_rate, total_payment, monthly_pay, monthly_bill, max_hours, ot_pay_rate, ot_bill_rate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(user_id, req.params.id, pay_rate || 0, bill_rate || 0, total_payment || 0, monthly_pay || 0, monthly_bill || 0, max_hours || 0, ot_pay_rate || 0, ot_bill_rate || 0);
    res.json({ success: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.delete('/api/projects/:id/engineers/:userId', auth, adminOnly, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM engineer_projects WHERE project_id = ? AND user_id = ?').run(req.params.id, req.params.userId);
  res.json({ success: true });
});

// ─── CUSTOMER PO LINES ──────────────────────────────────────────────────────

app.get('/api/projects/:id/po-lines', auth, adminOnly, (req, res) => {
  const db = getDb();
  const lines = db.prepare(`
    SELECT cpl.*, u.name as engineer_name
    FROM customer_po_lines cpl
    LEFT JOIN users u ON u.id = cpl.engineer_id
    WHERE cpl.project_id = ?
    ORDER BY cpl.line_number
  `).all(req.params.id);
  res.json(lines);
});

app.post('/api/projects/:id/po-lines', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { line_number, description, engineer_id, edi_uom, edi_po_quantity, edi_unit_price, po_line_amount, pay_per_unit } = req.body;
  if (!line_number) return res.status(400).json({ error: 'line_number is required' });
  const existing = db.prepare('SELECT id FROM customer_po_lines WHERE project_id = ? AND line_number = ?').get(req.params.id, line_number);
  if (existing) return res.status(400).json({ error: `Line number ${line_number} already exists for this project` });
  const result = db.prepare(
    'INSERT INTO customer_po_lines (project_id, line_number, description, engineer_id, edi_uom, edi_po_quantity, edi_unit_price, po_line_amount, pay_per_unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(req.params.id, line_number, description || '', engineer_id || null, edi_uom || '', edi_po_quantity || 0, edi_unit_price || 0, po_line_amount || 0, parseFloat(pay_per_unit) || 0);
  res.json({ id: result.lastInsertRowid });
});

app.put('/api/projects/:id/po-lines/:lineId', auth, adminOnly, (req, res) => {
  const db = getDb();
  const line = db.prepare('SELECT * FROM customer_po_lines WHERE id = ? AND project_id = ?').get(req.params.lineId, req.params.id);
  if (!line) return res.status(404).json({ error: 'PO line not found' });
  const { line_number, description, engineer_id, edi_uom, edi_po_quantity, edi_unit_price, po_line_amount, pay_per_unit } = req.body;
  db.prepare(
    'UPDATE customer_po_lines SET line_number = ?, description = ?, engineer_id = ?, edi_uom = ?, edi_po_quantity = ?, edi_unit_price = ?, po_line_amount = ?, pay_per_unit = ? WHERE id = ?'
  ).run(
    line_number ?? line.line_number, description ?? line.description, engineer_id !== undefined ? (engineer_id || null) : line.engineer_id,
    edi_uom ?? line.edi_uom, edi_po_quantity ?? line.edi_po_quantity, edi_unit_price ?? line.edi_unit_price, po_line_amount ?? line.po_line_amount,
    pay_per_unit !== undefined ? (parseFloat(pay_per_unit) || 0) : line.pay_per_unit, req.params.lineId
  );
  res.json({ success: true });
});

app.delete('/api/projects/:id/po-lines/:lineId', auth, adminOnly, (req, res) => {
  const db = getDb();
  const line = db.prepare('SELECT line_number FROM customer_po_lines WHERE id = ? AND project_id = ?').get(req.params.lineId, req.params.id);
  if (!line) return res.status(404).json({ error: 'PO line not found' });
  const keptLineNumbers = db.prepare('SELECT line_number FROM customer_po_lines WHERE project_id = ? AND id != ?')
    .all(req.params.id, req.params.lineId).map(l => l.line_number);
  try {
    poLineBilling.assertLinesRemovable(db, req.params.id, keptLineNumbers);
  } catch (err) {
    if (err instanceof poLineBilling.PoLineBillingError) return res.status(400).json({ error: err.message });
    throw err;
  }
  db.prepare('DELETE FROM customer_po_lines WHERE id = ? AND project_id = ?').run(req.params.lineId, req.params.id);
  res.json({ success: true });
});

app.post('/api/projects/:id/po-lines/bulk', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { lines } = req.body;
  if (!Array.isArray(lines)) return res.status(400).json({ error: 'lines array is required' });
  try {
    poLineBilling.assertLinesRemovable(db, req.params.id, lines.map(l => l.line_number || 0));
  } catch (err) {
    if (err instanceof poLineBilling.PoLineBillingError) return res.status(400).json({ error: err.message });
    throw err;
  }
  const project = db.prepare('SELECT project_type FROM projects WHERE id = ?').get(req.params.id);
  const deleteAll = db.prepare('DELETE FROM customer_po_lines WHERE project_id = ?');
  const insert = db.prepare(
    'INSERT INTO customer_po_lines (project_id, line_number, description, engineer_id, edi_uom, edi_po_quantity, edi_unit_price, po_line_amount, pay_per_unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const transaction = db.transaction(() => {
    deleteAll.run(req.params.id);
    for (const l of lines) {
      insert.run(req.params.id, l.line_number || 0, l.description || '', l.engineer_id || null, l.edi_uom || '', l.edi_po_quantity || 0, l.edi_unit_price || 0, l.po_line_amount || 0, parseFloat(l.pay_per_unit) || 0);
    }
    if (project && project.project_type === 'piece_rate') {
      poLineBilling.ensureLineEngineersAssigned(db, req.params.id, lines);
    }
  });
  transaction();
  const saved = db.prepare('SELECT * FROM customer_po_lines WHERE project_id = ? ORDER BY line_number').all(req.params.id);
  res.json(saved);
});

// PO lines with reported, billed and remaining units (admin invoice screen)
app.get('/api/projects/:id/po-line-status', auth, adminOnly, (req, res) => {
  res.json(poLineBilling.getPoLineStatus(getDb(), req.params.id));
});

// The PO lines an engineer reports units on; admins may ask on behalf of an engineer
app.get('/api/projects/:id/my-po-lines', auth, (req, res) => {
  const userId = req.user.role === 'admin' && req.query.user_id ? req.query.user_id : req.user.id;
  const lines = poLineBilling.getEngineerPoLines(getDb(), req.params.id, userId);
  res.json(lines.map(l => ({
    line_number: l.line_number,
    description: l.description,
    edi_uom: l.edi_uom,
    po_quantity: l.edi_po_quantity,
    pay_per_unit: l.pay_per_unit,
    remaining_units: Math.max(0, l.remaining_units),
  })));
});

app.post('/api/projects/:id/notify-engineer', auth, adminOnly, async (req, res) => {
  const { user_id, preview } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });
  const db = getDb();

  const project = db.prepare('SELECT p.*, c.name as customer_name FROM projects p JOIN customers c ON c.id = p.customer_id WHERE p.id = ?').get(req.params.id);
  if (!project) return res.status(404).json({ error: 'Project not found' });

  const engineer = db.prepare('SELECT id, name, email FROM users WHERE id = ?').get(user_id);
  if (!engineer || !engineer.email) return res.status(400).json({ error: 'Engineer not found or has no email' });

  const assignment = db.prepare('SELECT * FROM engineer_projects WHERE project_id = ? AND user_id = ?').get(req.params.id, user_id);
  if (!assignment) return res.status(400).json({ error: 'Engineer is not assigned to this project' });

  const settings = {};
  db.prepare("SELECT key, value FROM settings").all().forEach(s => { settings[s.key] = s.value; });
  if (!preview && !settings.smtp_email) return res.status(400).json({ error: 'SMTP not configured' });

  let compensationHtml = '';
  let estTotal = 0;
  if (project.project_type === 'fixed_price') {
    estTotal = parseFloat(assignment.total_payment || 0);
    compensationHtml = `<li><strong>Compensation:</strong> $${estTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (fixed price)</li>`;
  } else if (project.project_type === 'fixed_monthly') {
    const monthlyPay = parseFloat(assignment.monthly_pay || 0);
    compensationHtml = `<li><strong>Monthly Pay:</strong> $${monthlyPay.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/month</li>`;
    if (project.po_amount && assignment.monthly_bill) {
      // Whole months: a PO that doesn't divide evenly by the monthly bill still runs a whole number of months
      const months = Math.round(project.po_amount / assignment.monthly_bill);
      estTotal = months * monthlyPay;
      compensationHtml += `<li><strong>Duration:</strong> ${months} months</li>`;
    } else {
      estTotal = monthlyPay;
    }
  } else if (project.project_type === 'piece_rate' && poLineBilling.hasPoLines(db, project.id)) {
    const lines = poLineBilling.getEngineerPoLines(db, project.id, user_id);
    if (lines.length === 0) return res.status(400).json({ error: 'Assign this engineer to a PO line before sending the assignment email.' });
    const described = poLineBilling.describeEngineerLinesHtml(lines);
    compensationHtml = described.html;
    estTotal = described.total;
  } else if (project.project_type === 'piece_rate') {
    const payRate = parseFloat(assignment.pay_rate || 0);
    compensationHtml = `<li><strong>Pay Rate:</strong> $${payRate.toFixed(2)}/unit</li>`;
    if (project.po_amount && project.unit_price > 0) {
      const totalUnits = Math.floor(project.po_amount / project.unit_price);
      estTotal = totalUnits * payRate;
      compensationHtml += `<li><strong>Total Units:</strong> ${totalUnits} units (PO $${parseFloat(project.po_amount).toLocaleString('en-US', { minimumFractionDigits: 2 })} / $${parseFloat(project.unit_price).toFixed(2)} per unit)</li>`;
    }
  } else {
    compensationHtml = `<li><strong>Pay Rate:</strong> $${parseFloat(assignment.pay_rate || 0).toFixed(2)}/hr</li>`;
    if (project.overtime_type && project.overtime_type !== 'none' && assignment.ot_pay_rate > 0) {
      const otLabel = project.overtime_type === 'daily_8' ? 'After 8 Hours' : 'After 40 Hours';
      compensationHtml += `<li><strong>Overtime Rate:</strong> $${parseFloat(assignment.ot_pay_rate).toFixed(2)}/hr (${otLabel})</li>`;
    }
    const assignedHours = assignment.max_hours > 0
      ? assignment.max_hours
      : (project.po_amount && assignment.bill_rate ? project.po_amount / assignment.bill_rate : 0);
    if (assignedHours > 0) {
      estTotal = assignedHours * parseFloat(assignment.pay_rate || 0);
    }
  }

  const assignedHoursForDisplay = assignment.max_hours > 0
    ? assignment.max_hours
    : (project.po_amount && assignment.bill_rate ? project.po_amount / assignment.bill_rate : 0);
  const budgetHtml = project.project_type === 'hourly' && assignedHoursForDisplay > 0
    ? `<li><strong>Assigned Hours:</strong> ${assignedHoursForDisplay.toFixed(1)} hours${assignment.max_hours > 0 ? '' : ' (project total)'}</li>`
    : '';

  const estTotalHtml = estTotal > 0
    ? `<li><strong>Estimated Total Compensation:</strong> $${estTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</li>`
    : '';

  const emailBody = `
    <div style="font-family: Arial, sans-serif; max-width: 600px;">
      <h2 style="color: #1e293b;">Project Assignment</h2>
      <p>Hi ${engineer.name},</p>
      <p>You have been assigned to the following project:</p>
      <table style="border-collapse: collapse; width: 100%; margin: 16px 0;">
        <tr style="background: #f8fafc;">
          <td style="padding: 10px 14px; border: 1px solid #e2e8f0; font-weight: 600; width: 140px;">Project</td>
          <td style="padding: 10px 14px; border: 1px solid #e2e8f0;">${project.name}</td>
        </tr>
        <tr>
          <td style="padding: 10px 14px; border: 1px solid #e2e8f0; font-weight: 600;">Customer</td>
          <td style="padding: 10px 14px; border: 1px solid #e2e8f0;">${project.customer_name}</td>
        </tr>
        <tr style="background: #f8fafc;">
          <td style="padding: 10px 14px; border: 1px solid #e2e8f0; font-weight: 600;">PO Number</td>
          <td style="padding: 10px 14px; border: 1px solid #e2e8f0;">${project.po_number || 'N/A'}</td>
        </tr>
        <tr>
          <td style="padding: 10px 14px; border: 1px solid #e2e8f0; font-weight: 600;">Start Date</td>
          <td style="padding: 10px 14px; border: 1px solid #e2e8f0;">${projectAvailability.describeStartDate(project.available_from, projectAvailability.getTodayEastern())}</td>
        </tr>
        ${project.location ? `<tr><td style="padding: 10px 14px; border: 1px solid #e2e8f0; font-weight: 600;">Location</td><td style="padding: 10px 14px; border: 1px solid #e2e8f0;">${project.location}</td></tr>` : ''}
        <tr style="background: #f8fafc;">
          <td style="padding: 10px 14px; border: 1px solid #e2e8f0; font-weight: 600;">Type</td>
          <td style="padding: 10px 14px; border: 1px solid #e2e8f0;">${project.project_type === 'piece_rate' ? 'Piece Rate' : project.project_type === 'fixed_price' ? 'Fixed Price' : project.project_type === 'fixed_monthly' ? 'Fixed Monthly' : 'Hourly'}</td>
        </tr>
      </table>
      <h3 style="color: #1e293b; margin-top: 24px;">Compensation Details</h3>
      <ul style="line-height: 1.8;">
        ${compensationHtml}
        ${budgetHtml}
        ${estTotalHtml}
      </ul>
      ${project.description ? `<h3 style="color: #1e293b; margin-top: 24px;">Description</h3><p style="color: #475569;">${project.description}</p>` : ''}
      <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
      <p style="font-size: 13px; color: #64748b;">Please log your time at <a href="https://timetracker.utechconsulting.net">timetracker.utechconsulting.net</a></p>
      <p style="font-size: 13px; color: #64748b;">${settings.company_name || 'UTech Consulting'}</p>
    </div>
  `;

  const subject = `Project Assignment: ${project.name} (PO: ${project.po_number || 'N/A'})`;

  if (preview) {
    return res.json({ subject, to: engineer.email, html: emailBody, engineerName: engineer.name });
  }

  if (!settings.smtp_password) return res.status(400).json({ error: 'SMTP password not configured' });

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: settings.smtp_email, pass: settings.smtp_password },
    });
    await transporter.sendMail({
      from: settings.smtp_email,
      to: engineer.email,
      subject,
      html: emailBody,
    });
    res.json({ success: true, message: `Assignment email sent to ${engineer.email}` });
  } catch (err) {
    console.error('Failed to send assignment email:', err);
    res.status(500).json({ error: 'Failed to send email: ' + err.message });
  }
});

// Get all engineer-project assignments (for filtering)
app.get('/api/engineer-projects', auth, adminOnly, (req, res) => {
  const db = getDb();
  const assignments = db.prepare(`
    SELECT ep.*, u.name as engineer_name
    FROM engineer_projects ep
    JOIN users u ON u.id = ep.user_id
  `).all();
  res.json(assignments);
});

// ─── TIMESHEETS ───────────────────────────────────────────────────────────────

app.get('/api/timesheets', auth, (req, res) => {
  const db = getDb();
  const { week_ending, project_id, user_id, status, period_start, period_end } = req.query;

  let query = `
    SELECT ts.*, u.name as engineer_name, p.name as project_name,
           c.name as customer_name, p.po_number, p.project_type, p.requires_daily_logs, p.overtime_type,
           p.unit_price,
           COALESCE(SUM(te.hours), 0) as total_hours,
           MAX(te.invoice_id IS NOT NULL) as has_invoiced_days,
           ep.pay_rate, ep.total_payment
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE 1=1
  `;
  const params = [];
  if (req.user.role !== 'admin') { query += ' AND ts.user_id = ?'; params.push(req.user.id); }
  else if (user_id) { query += ' AND ts.user_id = ?'; params.push(user_id); }
  if (week_ending) { query += ' AND ts.week_ending = ?'; params.push(week_ending); }
  if (project_id) { query += ' AND ts.project_id = ?'; params.push(project_id); }
  if (status) { query += ' AND ts.status = ?'; params.push(status); }
  if (period_start && period_end) {
    query += ` AND (
      (ts.period_start IS NOT NULL AND ts.period_start <= ? AND ts.period_end >= ?)
      OR (ts.period_start IS NULL AND ts.week_ending >= date(?, '-6 days') AND date(ts.week_ending, '-6 days') <= ?)
    )`;
    params.push(period_end, period_start, period_start, period_end);
  }
  query += ' GROUP BY ts.id ORDER BY ts.week_ending DESC, u.name';
  let results = db.prepare(query).all(...params);

  if (period_start && period_end) {
    const periodHoursStmt = db.prepare(
      'SELECT COALESCE(SUM(hours), 0) as ph FROM timesheet_entries WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ?'
    );
    results = results.map(ts => ({
      ...ts,
      period_hours: periodHoursStmt.get(ts.id, period_start, period_end).ph
    }));
  }

  res.json(results);
});

app.get('/api/timesheets/:id', auth, (req, res) => {
  const db = getDb();
  const ts = db.prepare(`
    SELECT ts.*, u.name as engineer_name, u.engineer_id as eng_id,
           p.name as project_name, p.po_number, p.location, p.project_type, p.total_cost, p.requires_daily_logs,
           c.name as customer_name, ep.bill_rate, ep.pay_rate, ep.total_payment, ep.monthly_pay, ep.monthly_bill
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.id = ?
  `).get(req.params.id);
  if (!ts) return res.status(404).json({ error: 'Not found' });
  if (req.user.role !== 'admin' && ts.user_id !== req.user.id)
    return res.status(403).json({ error: 'Forbidden' });
  const entries = db.prepare('SELECT * FROM timesheet_entries WHERE timesheet_id = ? ORDER BY entry_date').all(req.params.id);
  const duplicate_days = duplicateDays.describeDuplicateDays(
    duplicateDays.findDuplicateDays(db, ts.id), { showInvoice: req.user.role === 'admin' }
  );
  res.json({ ...ts, entries, duplicate_days });
});

function getProjectBudgetStatus(db, projectId, excludeTimesheetId) {
  const row = db.prepare('SELECT po_amount, total_cost, project_type, unit_price FROM projects WHERE id = ?').get(projectId);
  if (!row) return null;
  // Fixed-price contract value lives in total_cost, not po_amount
  const budgetAmount = row.project_type === 'fixed_price' ? row.total_cost : row.po_amount;
  if (!budgetAmount || budgetAmount <= 0) return null;
  const project = { ...row, po_amount: budgetAmount };

  const excludeClause = excludeTimesheetId ? 'AND ts.id != ?' : '';
  const params = excludeTimesheetId ? [projectId, excludeTimesheetId] : [projectId];

  // Invoiced amount is the locked-in baseline (source of truth for billed work)
  const invoicedTotal = db.prepare(`
    SELECT COALESCE(SUM(total_amount), 0) as total
    FROM invoices
    WHERE project_id = ? AND status != 'voided'
  `).get(projectId).total;

  if (project.project_type === 'piece_rate' || project.project_type === 'fixed_price') {
    // No timesheet_entries for these types; billing lives on the timesheet row
    // PO-line submissions carry their own customer price; plain piece rate uses the project's
    const billExpr = project.project_type === 'piece_rate'
      ? 'COALESCE(ts.units, 0) * COALESCE(ts.bill_unit_price, ?)'
      : 'COALESCE(ts.amount, 0)';
    const billParams = project.project_type === 'piece_rate' ? [project.unit_price || 0] : [];
    const uninvoiced = db.prepare(`
      SELECT COALESCE(SUM(${billExpr}), 0) as total
      FROM timesheets ts
      WHERE ts.project_id = ? AND ts.status IN ('draft', 'submitted', 'approved')
        AND ts.invoice_id IS NULL ${excludeClause}
    `).get(...billParams, ...params);
    const totalBilled = invoicedTotal + (uninvoiced.total || 0);
    return {
      po_amount: project.po_amount,
      total_billed: totalBilled,
      remaining: project.po_amount - totalBilled,
    };
  }

  // Uninvoiced entries: draft/submitted/approved entries not yet on an invoice
  const uninvoiced = db.prepare(`
    SELECT COALESCE(SUM(
      (te.hours - COALESCE(ts.ot_hours, 0)) * COALESCE(ep.bill_rate, 0)
      + COALESCE(ts.ot_hours, 0) * COALESCE(NULLIF(ep.ot_bill_rate, 0), ep.bill_rate, 0)
    ), 0) as total
    FROM timesheet_entries te
    JOIN timesheets ts ON ts.id = te.timesheet_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.project_id = ? AND ts.status IN ('draft', 'submitted', 'approved')
      AND te.invoice_id IS NULL ${excludeClause}
  `).get(...params);

  const totalBilled = invoicedTotal + (uninvoiced.total || 0);
  return {
    po_amount: project.po_amount,
    total_billed: totalBilled,
    remaining: project.po_amount - totalBilled,
  };
}

app.get('/api/projects/over-budget', auth, adminOnly, (req, res) => {
  const db = getDb();
  const projects = db.prepare(`
    SELECT p.id, p.name, p.po_number, p.po_amount, p.project_type, c.name as customer_name
    FROM projects p
    JOIN customers c ON c.id = p.customer_id
    WHERE p.po_amount > 0 AND p.status != 'closed'
  `).all();

  const overBudget = [];
  for (const proj of projects) {
    const budget = getProjectBudgetStatus(db, proj.id);
    if (budget && budget.total_billed > budget.po_amount) {
      overBudget.push({
        project_id: proj.id,
        project_name: proj.name,
        po_number: proj.po_number,
        customer_name: proj.customer_name,
        po_amount: budget.po_amount,
        total_billed: budget.total_billed,
        over_by: budget.total_billed - budget.po_amount,
      });
    }
  }
  res.json(overBudget);
});

function sendPoLineError(res, err) {
  if (err instanceof poLineBilling.PoLineBillingError) return res.status(400).json({ error: err.message });
  throw err;
}

// Piece-rate units reported against one of the engineer's PO lines (one submission per line per month)
function createPoLineSubmission(db, res, { user_id, project_id, period_start, period_end, units, po_line_number }) {
  let line, priced;
  try {
    line = poLineBilling.resolveEngineerLine(db, project_id, user_id, po_line_number);
    priced = poLineBilling.priceEngineerUnits(line, units);
  } catch (err) {
    return sendPoLineError(res, err);
  }
  const existing = db.prepare(
    "SELECT id FROM timesheets WHERE user_id = ? AND project_id = ? AND po_line_number = ? AND period_start = ? AND status != 'rejected'"
  ).get(user_id, project_id, line.line_number, period_start);
  if (existing) {
    return res.status(400).json({ error: `A submission for PO line ${line.line_number} already exists for this month. Edit that one instead.` });
  }
  const result = db.prepare(`
    INSERT INTO timesheets (user_id, project_id, week_ending, period_start, period_end, units, amount, po_line_number, bill_unit_price)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(user_id, project_id, period_end, period_start, period_end, units, priced.amount, line.line_number, priced.bill_unit_price);
  return res.json({ id: result.lastInsertRowid });
}

// "Available from" checks for edits (see project-availability.js)
function getTimesheetPeriodBlockedMessage(db, projectId, periodEnd) {
  const project = db.prepare('SELECT available_from FROM projects WHERE id = ?').get(projectId);
  return projectAvailability.getPeriodBlockedMessage(project?.available_from, periodEnd);
}

function getEntriesBlockedMessage(db, ts, entries) {
  const project = db.prepare('SELECT available_from FROM projects WHERE id = ?').get(ts.project_id);
  if (!project?.available_from || !Array.isArray(entries)) return null;
  const datesById = new Map(db.prepare('SELECT id, entry_date FROM timesheet_entries WHERE timesheet_id = ?')
    .all(ts.id).map(row => [row.id, row.entry_date]));
  const checked = entries
    .filter(entry => datesById.has(entry.id))
    .map(entry => ({ entry_date: datesById.get(entry.id), has_hours: Boolean(entry.start_time && entry.end_time) }));
  return projectAvailability.getEntriesBlockedMessage(project.available_from, checked);
}

app.post('/api/timesheets', auth, lockClosedYear.timesheet, (req, res) => {
  const { project_id, week_ending, period_start, period_end, percentage, monthly_hours, description, ot_hours } = req.body;
  const user_id = req.user.role === 'admin' && req.body.user_id ? req.body.user_id : req.user.id;
  const db = getDb();

  // Check project type and settings
  const project = db.prepare('SELECT project_type, total_cost, requires_daily_logs, po_amount, status, billing_method, monthly_engineer_pay, monthly_invoice_amount, overtime_type, unit_price, available_from FROM projects WHERE id = ?').get(project_id);
  if (!project) {
    return res.status(404).json({ error: 'Project not found' });
  }

  // Block timesheets against fully-used projects (PO-line projects are checked per line below)
  const usesPoLines = project.project_type === 'piece_rate' && poLineBilling.hasPoLines(db, project_id);
  if (project.project_type === 'piece_rate') {
    if (project.po_amount > 0 && !usesPoLines) {
      const claimed = db.prepare(`
        SELECT COALESCE(SUM(COALESCE(ts.units, 0) * ?), 0) as total
        FROM timesheets ts
        WHERE ts.project_id = ? AND ts.status IN ('draft', 'submitted', 'approved')
      `).get(project.unit_price || 0, project_id);
      if (claimed.total >= project.po_amount) {
        return res.status(400).json({ error: 'This project has been fully claimed. No remaining budget.' });
      }
    }
  } else if (project.project_type === 'fixed_price') {
    // Fixed price: check if total_cost has been fully claimed via timesheets
    if (project.total_cost > 0) {
      const claimed = db.prepare(`
        SELECT COALESCE(SUM(ts.amount), 0) as total
        FROM timesheets ts
        WHERE ts.project_id = ? AND ts.status IN ('draft', 'submitted', 'approved')
      `).get(project_id);
      if (claimed.total >= project.total_cost) {
        return res.status(400).json({ error: 'This project has been fully claimed. No remaining budget.' });
      }
    }
  } else if (project.po_amount > 0) {
    // Hourly/fixed monthly: check hours * bill_rate against PO amount
    const billed = db.prepare(`
      SELECT COALESCE(SUM(
        (te.hours - COALESCE(ts.ot_hours, 0)) * ep.bill_rate
        + COALESCE(ts.ot_hours, 0) * COALESCE(ep.ot_bill_rate, ep.bill_rate)
      ), 0) as total
      FROM timesheet_entries te
      JOIN timesheets ts ON ts.id = te.timesheet_id
      LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
      WHERE ts.project_id = ? AND ts.status IN ('draft', 'submitted', 'approved')
    `).get(project_id);
    const remaining = project.po_amount - (billed.total || 0);
    if (remaining <= 0) {
      return res.status(400).json({ error: 'This project has no remaining PO balance. All funds have been allocated.' });
    }
  }

  // Block timesheets against closed projects
  if (project.status === 'closed') {
    return res.status(400).json({ error: 'This project is closed and cannot accept new timesheets.' });
  }

  // Block time dated before the PO's "Available from" day (weekly sheets are checked per day on save)
  const notYetOpen = projectAvailability.getPeriodBlockedMessage(project.available_from, week_ending || period_end);
  if (notYetOpen) {
    return res.status(400).json({ error: notYetOpen });
  }

  const isMonthly = project.project_type !== 'fixed_price' && project.project_type !== 'piece_rate' && project.requires_daily_logs === 0;

  if (isMonthly && project.po_amount > 0 && monthly_hours) {
    const ep = db.prepare('SELECT bill_rate, ot_bill_rate FROM engineer_projects WHERE user_id = ? AND project_id = ?').get(user_id, project_id);
    const billRate = ep?.bill_rate || 0;
    const otBillRate = ep?.ot_bill_rate || 0;
    if (billRate > 0) {
      const allocated = db.prepare(`
        SELECT COALESCE(SUM(
          (te.hours - COALESCE(ts.ot_hours, 0)) * ep2.bill_rate
          + COALESCE(ts.ot_hours, 0) * COALESCE(ep2.ot_bill_rate, ep2.bill_rate)
        ), 0) as total
        FROM timesheet_entries te
        JOIN timesheets ts ON ts.id = te.timesheet_id
        LEFT JOIN engineer_projects ep2 ON ep2.user_id = ts.user_id AND ep2.project_id = ts.project_id
        WHERE ts.project_id = ? AND ts.status IN ('draft', 'submitted', 'approved')
      `).get(project_id);
      const remainingBudget = project.po_amount - (allocated.total || 0);
      const otHoursVal = ot_hours ? parseFloat(ot_hours) : 0;
      const requestedCost = (parseFloat(monthly_hours) * billRate) + (otHoursVal * (otBillRate || billRate));
      if (requestedCost > remainingBudget + 0.01) {
        const maxHours = Math.floor((remainingBudget / billRate) * 100) / 100;
        return res.status(400).json({
          error: `Hours exceed the remaining project budget. Maximum hours available: ${maxHours}. Please contact admin to get this resolved.`,
          max_hours: maxHours,
          remaining_budget: Math.round(remainingBudget * 100) / 100
        });
      }
    }
  }

  try {
    if (project.project_type === 'piece_rate') {
      if (!period_start || !period_end) {
        return res.status(400).json({ error: 'Period start and end are required' });
      }
      if (usesPoLines && req.body.po_lines !== undefined) {
        try {
          const ids = createPoLineSubmissions(db, { user_id, project_id, period_start, period_end, lines: req.body.po_lines });
          return res.json({ id: ids[0], ids });
        } catch (err) {
          return sendPoLineError(res, err);
        }
      }
      const units = parseFloat(req.body.units);
      if (!units || units <= 0) {
        return res.status(400).json({ error: 'Number of units is required and must be positive' });
      }
      if (usesPoLines) {
        return createPoLineSubmission(db, res, { user_id, project_id, period_start, period_end, units, po_line_number: req.body.po_line_number });
      }
      const existing = db.prepare(
        "SELECT id FROM timesheets WHERE user_id = ? AND project_id = ? AND period_start = ? AND status != 'rejected'"
      ).get(user_id, project_id, period_start);
      if (existing) {
        return res.status(400).json({ error: 'A submission already exists for this month' });
      }
      const ep = db.prepare('SELECT pay_rate FROM engineer_projects WHERE user_id = ? AND project_id = ?')
        .get(user_id, project_id);
      const payRate = ep?.pay_rate || 0;
      const amount = units * payRate;
      const result = db.prepare(
        'INSERT INTO timesheets (user_id, project_id, week_ending, period_start, period_end, units, amount) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(user_id, project_id, period_end, period_start, period_end, units, amount);
      return res.json({ id: result.lastInsertRowid });
    } else if (project.project_type === 'fixed_price') {
      if (project.billing_method === 'monthly_installment') {
        // Monthly installment: engineer picks a month, amount is pre-defined
        if (!period_start || !period_end) {
          return res.status(400).json({ error: 'Period start and end are required' });
        }
        const amount = project.monthly_engineer_pay || 0;
        if (amount <= 0) {
          return res.status(400).json({ error: 'Monthly engineer pay has not been configured for this project' });
        }
        const result = db.prepare('INSERT INTO timesheets (user_id, project_id, week_ending, period_start, period_end, percentage, amount) VALUES (?, ?, ?, ?, ?, ?, ?)').run(user_id, project_id, period_end, period_start, period_end, 0, amount);
        res.json({ id: result.lastInsertRowid });
      } else {
        // Percentage-based: use date range and percentage
        if (!period_start || !period_end || !percentage) {
          return res.status(400).json({ error: 'Period start, end, and percentage are required for fixed price projects' });
        }
        // Get engineer's total_payment for this project
        const ep = db.prepare('SELECT total_payment FROM engineer_projects WHERE user_id = ? AND project_id = ?').get(user_id, project_id);
        const totalPayment = ep?.total_payment || 0;
        // Calculate amount based on percentage of total_payment
        const amount = (percentage / 100) * totalPayment;
        // For fixed price, week_ending can be same as period_end
        const result = db.prepare('INSERT INTO timesheets (user_id, project_id, week_ending, period_start, period_end, percentage, amount) VALUES (?, ?, ?, ?, ?, ?, ?)').run(user_id, project_id, period_end, period_start, period_end, percentage, amount);
        res.json({ id: result.lastInsertRowid });
      }
    } else if (isMonthly) {
      // Monthly hours: simple total without daily breakdown
      if (!period_start || !period_end || !monthly_hours) {
        return res.status(400).json({ error: 'Month and hours are required' });
      }
      const otHoursVal = ot_hours ? parseFloat(ot_hours) : 0;
      const result = db.prepare('INSERT INTO timesheets (user_id, project_id, week_ending, period_start, period_end, status, submitted_at, ot_hours) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)').run(user_id, project_id, period_end, period_start, period_end, 'submitted', otHoursVal);
      const totalHours = parseFloat(monthly_hours) + otHoursVal;
      // Create single entry with total hours (ST + OT combined for the entry row)
      db.prepare('INSERT INTO timesheet_entries (timesheet_id, entry_date, hours, description) VALUES (?, ?, ?, ?)').run(result.lastInsertRowid, period_end, totalHours, description || null);
      res.json({ id: result.lastInsertRowid });
    } else {
      // Hourly: traditional weekly timesheet with daily entries
      if (!week_ending) {
        return res.status(400).json({ error: 'Week ending date is required' });
      }
      const weDay = new Date(week_ending + 'T00:00:00').getDay();
      if (weDay !== 0) {
        return res.status(400).json({ error: 'Week ending must be a Sunday' });
      }
      const result = db.prepare('INSERT INTO timesheets (user_id, project_id, week_ending) VALUES (?, ?, ?)').run(user_id, project_id, week_ending);
      // Auto-create 7 entries for the week (Sun through Sat based on week_ending Sunday)
      const weekEnd = new Date(week_ending + 'T00:00:00');
      const insertEntry = db.prepare('INSERT INTO timesheet_entries (timesheet_id, entry_date) VALUES (?, ?)');
      for (let i = 6; i >= 0; i--) {
        const d = new Date(weekEnd);
        d.setDate(d.getDate() - i);
        insertEntry.run(result.lastInsertRowid, d.toISOString().split('T')[0]);
      }
      res.json({ id: result.lastInsertRowid });
    }
  } catch (e) {
    res.status(400).json({ error: e.message || 'Error creating timesheet' });
  }
});

// Update fixed price timesheet
app.put('/api/timesheets/:id/fixed-price', auth, lockClosedYear.timesheet, (req, res) => {
  const { period_start, period_end, percentage } = req.body;
  const db = getDb();
  const ts = db.prepare('SELECT * FROM timesheets WHERE id = ?').get(req.params.id);
  if (!ts) return res.status(404).json({ error: 'Not found' });
  if (req.user.role !== 'admin' && ts.user_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
  if (ts.status === 'approved') return res.status(400).json({ error: 'Cannot edit approved timesheet' });
  const periodBlocked = getTimesheetPeriodBlockedMessage(db, ts.project_id, period_end);
  if (periodBlocked) return res.status(400).json({ error: periodBlocked });

  // Get engineer's total_payment for this project
  const ep = db.prepare('SELECT total_payment FROM engineer_projects WHERE user_id = ? AND project_id = ?').get(ts.user_id, ts.project_id);
  const totalPayment = ep?.total_payment || 0;
  const amount = (percentage / 100) * totalPayment;

  db.prepare('UPDATE timesheets SET period_start=?, period_end=?, week_ending=?, percentage=?, amount=? WHERE id=?')
    .run(period_start, period_end, period_end, percentage, amount, req.params.id);
  res.json({ success: true });
});

app.put('/api/timesheets/:id/piece-rate', auth, lockClosedYear.timesheet, (req, res) => {
  const { period_start, period_end, units } = req.body;
  const db = getDb();
  const ts = db.prepare('SELECT * FROM timesheets WHERE id = ?').get(req.params.id);
  if (!ts) return res.status(404).json({ error: 'Not found' });
  if (req.user.role !== 'admin' && ts.user_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
  if (ts.status === 'approved') return res.status(400).json({ error: 'Cannot edit approved timesheet' });
  const periodBlocked = getTimesheetPeriodBlockedMessage(db, ts.project_id, period_end);
  if (periodBlocked) return res.status(400).json({ error: periodBlocked });
  const unitCount = parseFloat(units);
  if (!unitCount || unitCount <= 0) return res.status(400).json({ error: 'Number of units is required and must be positive' });

  if (ts.po_line_number !== null && ts.po_line_number !== undefined) {
    let priced;
    try {
      const line = poLineBilling.resolveEngineerLine(db, ts.project_id, ts.user_id, ts.po_line_number, { excludeTimesheetId: ts.id });
      priced = poLineBilling.priceEngineerUnits(line, unitCount);
    } catch (err) {
      return sendPoLineError(res, err);
    }
    db.prepare('UPDATE timesheets SET period_start=?, period_end=?, week_ending=?, units=?, amount=?, bill_unit_price=? WHERE id=?')
      .run(period_start, period_end, period_end, unitCount, priced.amount, priced.bill_unit_price, req.params.id);
    return res.json({ success: true });
  }

  const ep = db.prepare('SELECT pay_rate FROM engineer_projects WHERE user_id = ? AND project_id = ?')
    .get(ts.user_id, ts.project_id);
  const payRate = ep?.pay_rate || 0;
  const amount = unitCount * payRate;

  db.prepare('UPDATE timesheets SET period_start=?, period_end=?, week_ending=?, units=?, amount=? WHERE id=?')
    .run(period_start, period_end, period_end, unitCount, amount, req.params.id);
  res.json({ success: true });
});

app.put('/api/timesheets/:id/entries', auth, lockClosedYear.timesheet, (req, res) => {
  const { entries } = req.body;
  const db = getDb();
  const ts = db.prepare('SELECT * FROM timesheets WHERE id = ?').get(req.params.id);
  if (!ts) return res.status(404).json({ error: 'Not found' });
  if (req.user.role !== 'admin' && ts.user_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
  if (ts.status === 'approved' && req.user.role !== 'admin') return res.status(400).json({ error: 'Cannot edit approved timesheet' });

  if (!Array.isArray(entries)) return res.status(400).json({ error: 'entries must be a list' });
  if (findForeignEntryIds(db, ts.id, entries).length > 0) {
    return res.status(400).json({ error: 'Some of these days are not part of this timesheet. Reload the timesheet and try again.' });
  }

  const entriesBlocked = getEntriesBlockedMessage(db, ts, entries);
  if (entriesBlocked) return res.status(400).json({ error: entriesBlocked });

  // For admin editing approved timesheets, identify invoiced entries to skip
  const invoicedEntryIds = new Set();
  if (ts.status === 'approved' && req.user.role === 'admin') {
    const rows = db.prepare('SELECT id FROM timesheet_entries WHERE timesheet_id = ? AND invoice_id IS NOT NULL').all(req.params.id);
    rows.forEach(r => invoicedEntryIds.add(r.id));
  }

  // Check max_hours limit for hourly projects
  const epRecord = db.prepare('SELECT max_hours, bill_rate, ot_bill_rate FROM engineer_projects WHERE user_id = ? AND project_id = ?').get(ts.user_id, ts.project_id);
  let hoursWarning = null;

  const thisTimesheetHours = entries.reduce((sum, e) => {
    if (invoicedEntryIds.has(e.id)) return sum;
    if (e.start_time && e.end_time) {
      const [sh, sm] = e.start_time.split(':').map(Number);
      const [eh, em] = e.end_time.split(':').map(Number);
      let h = (eh * 60 + em - sh * 60 - sm) / 60;
      if (h < 0) h += 24;
      h = Math.max(0, h - (parseFloat(e.lunch_break) || 0));
      return sum + h;
    }
    return sum;
  }, 0);

  if (epRecord && epRecord.max_hours > 0) {
    const currentTotal = db.prepare(`
      SELECT COALESCE(SUM(te.hours), 0) as total
      FROM timesheet_entries te
      JOIN timesheets t ON t.id = te.timesheet_id
      WHERE t.user_id = ? AND t.project_id = ? AND t.id != ?
    `).get(ts.user_id, ts.project_id, ts.id);
    const projectedTotal = (currentTotal.total || 0) + thisTimesheetHours;
    if (projectedTotal > epRecord.max_hours) {
      hoursWarning = `Warning: This brings total hours to ${projectedTotal.toFixed(2)} which exceeds the ${epRecord.max_hours} hour limit for this engineer.`;
    }
  }

  // Check PO budget
  const budget = getProjectBudgetStatus(db, ts.project_id, ts.id);
  const savedHours = db.prepare('SELECT COALESCE(SUM(hours), 0) as total FROM timesheet_entries WHERE timesheet_id = ? AND invoice_id IS NULL').get(ts.id).total;
  const budgetCheck = checkEntriesBudget({
    budget,
    billRate: epRecord?.bill_rate,
    newHours: thisTimesheetHours,
    savedHours,
    isAdmin: req.user.role === 'admin',
  });
  if (budgetCheck.error) {
    return res.status(400).json({
      error: budgetCheck.error,
      max_hours: budgetCheck.max_hours,
      remaining_budget: budgetCheck.remaining_budget,
    });
  }
  if (budgetCheck.warning) hoursWarning = budgetCheck.warning;

  const update = db.prepare('UPDATE timesheet_entries SET start_time=?, end_time=?, hours=?, description=?, shift=?, lunch_break=? WHERE id=? AND timesheet_id=?');
  const txn = db.transaction(() => {
    for (const e of entries) {
      // Skip invoiced entries — they're locked
      if (invoicedEntryIds.has(e.id)) continue;

      let hours = 0;
      const lunchBreak = parseFloat(e.lunch_break) || 0;
      if (e.start_time && e.end_time) {
        const [sh, sm] = e.start_time.split(':').map(Number);
        const [eh, em] = e.end_time.split(':').map(Number);
        hours = (eh * 60 + em - sh * 60 - sm) / 60;
        if (hours < 0) hours += 24;
        // Subtract lunch break from hours
        hours = Math.max(0, hours - lunchBreak);
      }
      update.run(e.start_time || null, e.end_time || null, hours, e.description || null, e.shift || 1, lunchBreak, e.id, ts.id);
    }
  });
  const duplicatesBefore = duplicateDays.findDuplicateDays(db, ts.id);
  txn();
  const newDuplicates = duplicateDays.findNewDuplicateDays(duplicatesBefore, duplicateDays.findDuplicateDays(db, ts.id));
  res.json({
    success: true,
    warning: hoursWarning,
    duplicate_days: duplicateDays.describeDuplicateDays(newDuplicates, { showInvoice: req.user.role === 'admin' }),
  });
});

app.put('/api/timesheets/:id/submit', auth, lockClosedYear.timesheet, async (req, res) => {
  const db = getDb();
  const ts = db.prepare(`
    SELECT ts.*, u.name as engineer_name, p.name as project_name, p.project_type, c.name as customer_name,
           ep.bill_rate,
           COALESCE((SELECT SUM(hours) FROM timesheet_entries WHERE timesheet_id = ts.id), 0) as total_hours
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.id = ?
  `).get(req.params.id);
  if (!ts) return res.status(404).json({ error: 'Not found' });
  if (req.user.role !== 'admin' && ts.user_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });

  // Block submission if it would exceed PO budget
  if (req.user.role !== 'admin') {
    const budget = getProjectBudgetStatus(db, ts.project_id, parseInt(req.params.id));
    if (budget && ts.bill_rate > 0) {
      const thisCost = ts.total_hours * ts.bill_rate;
      if (budget.total_billed + thisCost > budget.po_amount + 0.01) {
        const overageAmt = (budget.total_billed + thisCost - budget.po_amount).toFixed(2);
        const maxHours = Math.floor((budget.remaining / ts.bill_rate) * 100) / 100;
        return res.status(400).json({
          error: `Cannot submit: this timesheet would exceed the project PO budget by $${overageAmt}. Maximum hours you can submit: ${maxHours}. Please reduce your hours or contact admin.`,
          max_hours: maxHours,
          remaining_budget: Math.round(budget.remaining * 100) / 100
        });
      }
    }
  }

  db.prepare("UPDATE timesheets SET status='submitted', submitted_at=CURRENT_TIMESTAMP WHERE id=?").run(req.params.id);

  // Auto-clear month confirmation if submitting time for a confirmed month
  const weekEnd = new Date((ts.week_ending || ts.period_end) + 'T00:00:00');
  const tsMonth = `${weekEnd.getFullYear()}-${String(weekEnd.getMonth() + 1).padStart(2, '0')}`;
  db.prepare('DELETE FROM month_confirmations WHERE user_id = ? AND month = ?').run(ts.user_id, tsMonth);
  const weekStart = new Date(weekEnd);
  weekStart.setDate(weekStart.getDate() - 6);
  const startMonth = `${weekStart.getFullYear()}-${String(weekStart.getMonth() + 1).padStart(2, '0')}`;
  if (startMonth !== tsMonth) {
    db.prepare('DELETE FROM month_confirmations WHERE user_id = ? AND month = ?').run(ts.user_id, startMonth);
  }

  // Calculate amount based on project type
  const isFixedPrice = ts.project_type === 'fixed_price';
  const isPieceRate = ts.project_type === 'piece_rate';
  const amount = (isFixedPrice || isPieceRate) ? (ts.amount || 0) : (ts.total_hours * (ts.bill_rate || 0));

  // Send notification to admin
  const weekEnding = new Date(ts.week_ending + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const amountStr = `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  sendNotification(
    `Timesheet Submitted - ${ts.engineer_name}`,
    `
    <h2>New Timesheet Submitted</h2>
    <p>A timesheet has been submitted and is ready for your review.</p>
    <table style="border-collapse: collapse; margin: 20px 0;">
      <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Engineer:</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${ts.engineer_name}</td></tr>
      <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Project:</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${ts.project_name}</td></tr>
      <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Customer:</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${ts.customer_name}</td></tr>
      <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Week Ending:</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${weekEnding}</td></tr>
      ${isPieceRate
        ? `<tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Units:</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${ts.units || 0}</td></tr>`
        : isFixedPrice
        ? `<tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Percentage:</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${ts.percentage || 0}%</td></tr>`
        : `<tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Total Hours:</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${ts.total_hours.toFixed(2)}</td></tr>`
      }
      <tr><td style="padding: 8px; border: 1px solid #ddd;"><strong>Amount:</strong></td><td style="padding: 8px; border: 1px solid #ddd;">${amountStr}</td></tr>
    </table>
    <p>Log in to <a href="https://timetracker.utechconsulting.net">UTech TimeTracker</a> to review and approve.</p>
    `,
    `Timesheet: ${ts.engineer_name} - ${ts.project_name} WE ${weekEnding} ${isPieceRate ? (ts.units || 0) + ' units' : isFixedPrice ? ts.percentage + '%' : ts.total_hours.toFixed(2) + 'hrs'} ${amountStr}`
  );

  res.json({ success: true });
});

app.put('/api/timesheets/:id/approve', auth, adminOnly, lockClosedYear.timesheet, (req, res) => {
  const db = getDb();
  const ts = db.prepare(`
    SELECT ts.*, ep.bill_rate, p.po_amount, p.name as project_name, p.project_type, p.unit_price
    FROM timesheets ts
    JOIN projects p ON p.id = ts.project_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.id = ?
  `).get(req.params.id);
  if (!ts) return res.status(404).json({ error: 'Not found' });

  let budgetWarning = null;
  const budget = getProjectBudgetStatus(db, ts.project_id, parseInt(req.params.id));
  if (budget) {
    let thisCost;
    if (ts.project_type === 'piece_rate') {
      thisCost = (ts.units || 0) * (ts.bill_unit_price ?? ts.unit_price ?? 0);
    } else {
      const totalHours = db.prepare('SELECT COALESCE(SUM(hours), 0) as total FROM timesheet_entries WHERE timesheet_id = ?').get(req.params.id);
      thisCost = (totalHours.total || 0) * (ts.bill_rate || 0);
    }
    if (budget.total_billed + thisCost > budget.po_amount + 0.01) {
      const overage = (budget.total_billed + thisCost - budget.po_amount).toFixed(2);
      budgetWarning = `This approval will exceed the PO budget by $${overage} (PO: $${budget.po_amount.toLocaleString()}, total billed after: $${(budget.total_billed + thisCost).toLocaleString()}).`;
    }
  }

  const duplicates = duplicateDays.describeDuplicateDays(
    duplicateDays.findDuplicateDays(db, ts.id, { includeDrafts: false }), { showInvoice: true }
  );
  const duplicateWarning = duplicates.length > 0
    ? `This timesheet repeats a day that is on another timesheet for the same engineer and PO:\n${duplicates.join('\n')}`
    : null;
  const approvalWarning = [budgetWarning, duplicateWarning].filter(Boolean).join('\n\n') || null;
  if (approvalWarning && !req.body.force) {
    return res.status(409).json({ error: approvalWarning, requires_force: true });
  }

  db.prepare("UPDATE timesheets SET status='approved', approved_at=CURRENT_TIMESTAMP, approved_by=? WHERE id=?").run(req.user.id, req.params.id);
  res.json({ success: true, warning: approvalWarning });
});

app.put('/api/timesheets/:id/reject', auth, adminOnly, lockClosedYear.timesheet, (req, res) => {
  const db = getDb();
  const ts = db.prepare('SELECT status FROM timesheets WHERE id = ?').get(req.params.id);
  if (!ts) return res.status(404).json({ error: 'Not found' });
  // Approved timesheets go back through Return to Engineer, which checks invoices and payroll
  if (ts.status === 'approved') return res.status(400).json({ error: 'This timesheet is approved. Use Return to Engineer instead.' });
  db.prepare("UPDATE timesheets SET status='draft' WHERE id=?").run(req.params.id);
  res.json({ success: true });
});

app.put('/api/timesheets/:id/return', auth, adminOnly, lockClosedYear.timesheet, (req, res) => {
  try {
    timesheetReturn.returnTimesheet(getDb(), req.params.id, req.user.id);
    res.json({ success: true });
  } catch (err) {
    if (err instanceof timesheetReturn.ReturnError) return res.status(400).json({ error: err.message });
    console.error('Failed to return timesheet:', err);
    res.status(500).json({ error: 'Failed to return the timesheet' });
  }
});

app.delete('/api/timesheets/:id', auth, lockClosedYear.timesheet, (req, res) => {
  const db = getDb();
  const timesheet = db.prepare('SELECT * FROM timesheets WHERE id = ?').get(req.params.id);

  if (!timesheet) {
    return res.status(404).json({ error: 'Timesheet not found' });
  }

  // Admins can delete any timesheet
  // Engineers can only delete their own draft timesheets
  if (req.user.role !== 'admin') {
    if (timesheet.user_id !== req.user.id) {
      return res.status(403).json({ error: 'You can only delete your own timesheets' });
    }
    if (timesheet.status !== 'draft') {
      return res.status(403).json({ error: 'You can only delete timesheets that have not been submitted' });
    }
  }

  // Delete entries first, then the timesheet
  db.prepare('DELETE FROM timesheet_entries WHERE timesheet_id = ?').run(req.params.id);
  db.prepare('DELETE FROM timesheets WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// ─── MONTH CONFIRMATIONS ─────────────────────────────────────────────────────

app.get('/api/month-confirmation', auth, (req, res) => {
  const { month } = req.query;
  if (!month) return res.status(400).json({ error: 'month parameter required' });
  const db = getDb();
  const row = db.prepare('SELECT * FROM month_confirmations WHERE user_id = ? AND month = ?').get(req.user.id, month);
  res.json({ confirmed: !!row, confirmed_at: row ? row.confirmed_at : null });
});

app.post('/api/month-confirmation', auth, (req, res) => {
  const { month } = req.body;
  if (!month) return res.status(400).json({ error: 'month is required' });
  const db = getDb();
  db.prepare('INSERT OR REPLACE INTO month_confirmations (user_id, month, confirmed_at) VALUES (?, ?, ?)').run(req.user.id, month, new Date().toISOString());
  res.json({ success: true, confirmed_at: new Date().toISOString() });
});

app.delete('/api/month-confirmation', auth, (req, res) => {
  const { month } = req.body;
  if (!month) return res.status(400).json({ error: 'month is required' });
  const db = getDb();
  db.prepare('DELETE FROM month_confirmations WHERE user_id = ? AND month = ?').run(req.user.id, month);
  res.json({ success: true });
});

app.get('/api/month-confirmations/summary', auth, adminOnly, (req, res) => {
  const { month } = req.query;
  if (!month) return res.status(400).json({ error: 'month parameter required' });
  const db = getDb();
  const engineers = db.prepare(`
    SELECT DISTINCT u.id as user_id, u.name, mc.confirmed_at
    FROM users u
    JOIN engineer_projects ep ON ep.user_id = u.id
    JOIN projects p ON p.id = ep.project_id
    LEFT JOIN month_confirmations mc ON mc.user_id = u.id AND mc.month = ?
    WHERE u.role = 'engineer' AND p.status = 'active'
    ORDER BY u.name
  `).all(month);
  const confirmed_count = engineers.filter(e => e.confirmed_at).length;
  res.json({ month, total_engineers: engineers.length, confirmed_count, engineers });
});

// ─── INVOICES ────────────────────────────────────────────────────────────────

app.get('/api/invoices', auth, adminOnly, (req, res) => {
  const db = getDb();
  const invoices = db.prepare(`
    SELECT i.*, p.name as project_name, p.po_number, c.name as customer_name,
           c.supplier_number, c.address as customer_address, c.payment_terms, c.edi_invoicing, cc.name as contact_name,
           (SELECT GROUP_CONCAT(DISTINCT u.name) FROM timesheets ts
            JOIN users u ON u.id = ts.user_id
            WHERE ts.project_id = i.project_id AND ts.status = 'approved') as engineers
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN customer_contacts cc ON p.contact_id = cc.id
    ORDER BY i.created_at DESC
  `).all();
  res.json(invoices);
});

function describeBillableDuplicates(db, projectId, periodStart, periodEnd) {
  return duplicateDays.describeDuplicateDays(
    duplicateDays.findBillableDuplicateDays(db, projectId, periodStart, periodEnd), { showInvoice: true, showName: true }
  );
}

// Find projects with approved timesheets ready to invoice
// NOTE: This route MUST come before /api/invoices/:id to avoid matching :id = "find-ready"
app.get('/api/invoices/find-ready', auth, adminOnly, (req, res) => {
  const { period_start, period_end } = req.query;
  if (!period_start || !period_end) {
    return res.status(400).json({ error: 'period_start and period_end are required' });
  }

  const db = getDb();

  // Find all projects with approved timesheets in the date range
  const projects = db.prepare(`
    SELECT
      p.id, p.name as project_name, p.po_number, p.po_amount, p.project_type, p.total_cost, p.unit_price,
      c.name as customer_name,
      COUNT(DISTINCT ts.id) as timesheet_count,
      COALESCE(SUM(CASE WHEN p.project_type IN ('fixed_price', 'piece_rate') THEN ts.amount ELSE 0 END), 0) as fixed_amount,
      COALESCE(SUM(CASE WHEN p.project_type = 'piece_rate' THEN ts.units ELSE 0 END), 0) as total_units,
      COALESCE(SUM(CASE WHEN p.project_type = 'piece_rate' THEN ts.units * COALESCE(ts.bill_unit_price, p.unit_price, 0) ELSE 0 END), 0) as piece_rate_amount,
      COALESCE(SUM(CASE WHEN p.project_type NOT IN ('fixed_price', 'piece_rate') THEN te.hours ELSE 0 END), 0) as total_hours,
      COALESCE(SUM(CASE WHEN p.project_type NOT IN ('fixed_price', 'fixed_monthly', 'piece_rate') THEN
        (te.hours - COALESCE(ts.ot_hours, 0)) * ep.bill_rate
        + COALESCE(ts.ot_hours, 0) * COALESCE(ep.ot_bill_rate, ep.bill_rate)
      ELSE 0 END), 0) as hourly_amount
    FROM projects p
    JOIN customers c ON c.id = p.customer_id
    JOIN timesheets ts ON ts.project_id = p.id
    LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.status = 'approved'
    AND COALESCE(p.internal, 0) = 0
    AND (
      (p.project_type NOT IN ('fixed_price', 'piece_rate') AND te.entry_date BETWEEN ? AND ? AND te.invoice_id IS NULL)
      OR (p.project_type IN ('fixed_price', 'piece_rate') AND ts.invoice_id IS NULL AND (
        ts.week_ending BETWEEN ? AND ?
        OR (ts.period_end IS NOT NULL AND ts.period_end BETWEEN ? AND ?)
      ))
    )
    GROUP BY p.id
    ORDER BY c.name, p.name
  `).all(period_start, period_end, period_start, period_end, period_start, period_end);

  // Calculate estimated invoice amount for each project
  const results = projects.map(p => {
    let estimated_amount;
    if (p.project_type === 'piece_rate') {
      estimated_amount = p.piece_rate_amount || 0;
    } else if (p.project_type === 'fixed_price') {
      const engineerTotals = db.prepare('SELECT SUM(total_payment) as total FROM engineer_projects WHERE project_id = ?').get(p.id);
      const totalEngineerPayments = engineerTotals?.total || 0;
      if (totalEngineerPayments > 0) {
        const percentageClaimed = p.fixed_amount / totalEngineerPayments;
        estimated_amount = percentageClaimed * (p.total_cost || 0);
      } else {
        estimated_amount = 0;
      }
    } else if (p.project_type === 'fixed_monthly') {
      const monthlyTotals = db.prepare('SELECT SUM(monthly_bill) as total FROM engineer_projects WHERE project_id = ?').get(p.id);
      estimated_amount = monthlyTotals?.total || 0;
    } else {
      const project = db.prepare('SELECT overtime_type, requires_daily_logs FROM projects WHERE id = ?').get(p.id);
      const otType = project?.overtime_type;
      const hasOt = otType && otType !== 'none';
      if (hasOt) {
        const tsList = db.prepare(`
          SELECT ts.id, ts.ot_hours, COALESCE(SUM(te.hours), 0) as total_hours,
                 ep.bill_rate, ep.ot_bill_rate
          FROM timesheets ts
          LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
          LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
          WHERE ts.project_id = ? AND ts.status = 'approved'
            AND te.entry_date BETWEEN ? AND ? AND te.invoice_id IS NULL
          GROUP BY ts.id
        `).all(p.id, period_start, period_end);
        estimated_amount = tsList.reduce((sum, ts) => {
          const billRate = ts.bill_rate || 0;
          const otBillRate = ts.ot_bill_rate || 0;
          const isMonthlyTs = project.requires_daily_logs === 0;
          let otHrs = 0;
          let regularHrs = ts.total_hours;
          if (isMonthlyTs && ts.ot_hours > 0) {
            otHrs = ts.ot_hours;
            regularHrs = ts.total_hours - otHrs;
          } else if (!isMonthlyTs && otType === 'weekly_40') {
            if (ts.total_hours > 40) {
              otHrs = ts.total_hours - 40;
              regularHrs = 40;
            }
          }
          return sum + (regularHrs * billRate) + (otHrs * otBillRate);
        }, 0);
      } else {
        estimated_amount = p.hourly_amount;
      }
    }

    // Get engineers assigned to this project with approved timesheets in the period
    const engineers = db.prepare(`
      SELECT DISTINCT u.name
      FROM timesheets ts
      JOIN users u ON u.id = ts.user_id
      WHERE ts.project_id = ? AND ts.status = 'approved'
    `).all(p.id).map(e => e.name);

    // Check for existing non-voided invoice in same period
    const existingInvoice = db.prepare(`
      SELECT id, invoice_number FROM invoices
      WHERE project_id = ? AND voided_date IS NULL
      AND period_start = ? AND period_end = ?
    `).get(p.id, period_start, period_end);

    // Get remaining PO balance
    const billedSoFar = db.prepare(`
      SELECT COALESCE(SUM(total_amount), 0) as total_billed
      FROM invoices WHERE project_id = ? AND voided_date IS NULL
    `).get(p.id);
    const budget = p.project_type === 'fixed_price' ? (p.total_cost || 0) : (p.po_amount || 0);
    const total_billed = billedSoFar.total_billed || 0;
    const remaining_balance = budget > 0 ? budget - total_billed : null;
    const over_budget = budget > 0 && estimated_amount > (remaining_balance + 0.01);

    return {
      id: p.id,
      project_name: p.project_name,
      customer_name: p.customer_name,
      po_number: p.po_number,
      project_type: p.project_type,
      timesheet_count: p.timesheet_count,
      total_hours: p.total_hours,
      fixed_amount: p.fixed_amount,
      estimated_amount,
      engineers,
      existing_invoice: existingInvoice ? existingInvoice.invoice_number : null,
      po_amount: budget,
      total_billed,
      remaining_balance,
      over_budget
    };
  });

  // Fixed-price projects with paid, unbilled vendor POs are billable even without timesheets
  const vendorProjects = db.prepare(`
    SELECT p.id, p.name as project_name, p.po_number, p.total_cost, c.name as customer_name
    FROM po_payments pay
    JOIN purchase_orders po ON po.id = pay.purchase_order_id
    JOIN projects p ON p.id = po.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE pay.invoice_id IS NULL AND DATE(pay.payment_date) BETWEEN ? AND ?
      AND p.project_type = 'fixed_price' AND COALESCE(p.internal, 0) = 0
    GROUP BY p.id
  `).all(period_start, period_end);

  const withVendorWork = vendorProjects.reduce((acc, vp) => {
    const items = vendorBilling.buildVendorLineItems(
      vendorBilling.getUnbilledVendorPayments(db, vp.id, period_start, period_end), vp.total_cost
    );
    const vendorAmount = items.reduce((s, i) => s + i.amount, 0);
    const vendorCost = items.reduce((s, i) => s + i.engineer_amount, 0);
    const vendorPos = items.map(i => i.vendor_po_number);
    const existing = acc.find(r => r.id === vp.id);
    if (existing) {
      const estimated = existing.estimated_amount + vendorAmount;
      return acc.map(r => r.id !== vp.id ? r : {
        ...r,
        estimated_amount: estimated,
        fixed_amount: r.fixed_amount + vendorCost,
        vendor_pos: vendorPos,
        over_budget: r.po_amount > 0 && estimated > (r.remaining_balance + 0.01),
      });
    }
    const billed = db.prepare('SELECT COALESCE(SUM(total_amount), 0) as total FROM invoices WHERE project_id = ? AND voided_date IS NULL').get(vp.id).total;
    const budget = vp.total_cost || 0;
    const remaining = budget > 0 ? budget - billed : null;
    return [...acc, {
      id: vp.id,
      project_name: vp.project_name,
      customer_name: vp.customer_name,
      po_number: vp.po_number,
      project_type: 'fixed_price',
      timesheet_count: 0,
      total_hours: 0,
      fixed_amount: vendorCost,
      estimated_amount: vendorAmount,
      engineers: vendorPos.map(n => `Vendor ${n}`),
      vendor_pos: vendorPos,
      existing_invoice: null,
      po_amount: budget,
      total_billed: billed,
      remaining_balance: remaining,
      over_budget: budget > 0 && vendorAmount > (remaining + 0.01),
    }];
  }, results);

  // Filter out projects with no billable data available
  // For fixed_monthly: must have actual hours to invoice (not just a monthly rate)
  const filtered = withVendorWork.filter(r => {
    if (r.project_type === 'fixed_monthly') return r.total_hours > 0;
    if (r.project_type === 'fixed_price') return r.fixed_amount > 0;
    if (r.project_type === 'piece_rate') return r.fixed_amount > 0;
    return r.estimated_amount > 0 || r.total_hours > 0;
  });
  res.json(filtered.map(r => ({ ...r, duplicate_days: describeBillableDuplicates(db, r.id, period_start, period_end) })));
});

// What one project in the batch invoice generator would bill, timesheet by timesheet
app.get('/api/invoices/find-ready/:projectId', auth, adminOnly, (req, res) => {
  const { period_start, period_end } = req.query;
  if (!period_start || !period_end) {
    return res.status(400).json({ error: 'period_start and period_end are required' });
  }
  try {
    const detail = invoiceReadyDetail.getReadyDetail(getDb(), req.params.projectId, period_start, period_end);
    if (!detail) return res.status(404).json({ error: 'Project not found' });
    res.json({ ...detail, duplicate_days: describeBillableDuplicates(getDb(), req.params.projectId, period_start, period_end) });
  } catch (error) {
    console.error('Ready invoice detail failed:', error);
    res.status(500).json({ error: 'Could not load what this invoice would bill.' });
  }
});

app.get('/api/invoices/:id', auth, adminOnly, (req, res) => {
  try {
  const db = getDb();
  const invoice = db.prepare(`
    SELECT i.*, p.name as project_name, p.description as project_description, p.po_number, p.location,
           p.project_type, p.total_cost, p.include_timesheets, p.billing_method, p.invoice_consolidate, p.overtime_type, p.requires_daily_logs, p.unit_price,
           p.show_invoice_period,
           c.name as customer_name, c.address as customer_address, c.supplier_number, c.payment_terms,
           c.currency_symbol, c.invoice_layout, cc.name as contact_name
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN customer_contacts cc ON p.contact_id = cc.id
    WHERE i.id = ?
  `).get(req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Not found' });

  const isFixedPrice = invoice.project_type === 'fixed_price';
  const isFixedMonthly = invoice.project_type === 'fixed_monthly';
  const isPieceRate = invoice.project_type === 'piece_rate';

  // Get company settings
  const settingsRows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  for (const row of settingsRows) {
    settings[row.key] = row.value;
  }

  // Get line items from approved timesheets in the period
  // For hourly: find timesheets that have any entry_date in the period
  // For fixed price / piece rate: use week_ending or period_end
  // When viewing an invoice, prefer entries stamped with this invoice_id;
  // fall back to date-range query for invoices created before stamping was added
  const timesheets = db.prepare(`
    SELECT DISTINCT ts.*, u.name as engineer_name, u.engineer_id, ep.bill_rate, ep.total_payment, ep.monthly_pay, ep.monthly_bill, ep.ot_bill_rate
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
    WHERE ts.project_id = ? AND ts.status = 'approved'
    AND (
      (p.project_type NOT IN ('fixed_price', 'piece_rate') AND te.invoice_id = ?)
      OR (p.project_type IN ('fixed_price', 'piece_rate') AND ts.invoice_id = ?)
    )
    ORDER BY u.name, ts.week_ending
  `).all(invoice.project_id, req.params.id, req.params.id);

  // If no stamped entries found, fall back to date-range query (legacy invoices)
  const useLegacy = timesheets.length === 0;
  const timesheetsToUse = useLegacy ? db.prepare(`
    SELECT DISTINCT ts.*, u.name as engineer_name, u.engineer_id, ep.bill_rate, ep.total_payment, ep.monthly_pay, ep.monthly_bill, ep.ot_bill_rate
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
    WHERE ts.project_id = ? AND ts.status = 'approved'
    AND (
      (p.project_type NOT IN ('fixed_price', 'piece_rate') AND te.entry_date BETWEEN ? AND ?)
      OR (p.project_type IN ('fixed_price', 'piece_rate') AND (
        ts.week_ending BETWEEN ? AND ?
        OR (ts.period_end IS NOT NULL AND ts.period_end BETWEEN ? AND ?)
      ))
    )
    ORDER BY u.name, ts.week_ending
  `).all(invoice.project_id, invoice.period_start, invoice.period_end, invoice.period_start, invoice.period_end, invoice.period_start, invoice.period_end) : timesheets;

  const lineItems = [];
  const timesheetDetails = [];

  // For fixed price projects, calculate based on project total cost
  let totalEngineerPayments = 0;
  let totalEngineerAmountClaimed = 0;

  if (isFixedPrice) {
    // Get total of all engineer payments for this project
    const engineerTotals = db.prepare('SELECT SUM(total_payment) as total FROM engineer_projects WHERE project_id = ?').get(invoice.project_id);
    totalEngineerPayments = engineerTotals?.total || 0;
  }

  const invoicePoLines = isPieceRate ? poLineBilling.getPoLineStatus(db, invoice.project_id) : [];

  for (const ts of timesheetsToUse) {
    if (isPieceRate) {
      const line = invoicePoLines.find(l => l.line_number === ts.po_line_number);
      lineItems.push(poLineBilling.buildPieceRateItem(ts, { line, fallbackUnitPrice: invoice.unit_price }));
      timesheetDetails.push({
        id: ts.id,
        engineer_name: ts.engineer_name,
        engineer_id: ts.engineer_id,
        units: ts.units || 0,
        amount: ts.amount || 0,
        po_line_number: ts.po_line_number,
        period_start: ts.period_start,
        period_end: ts.period_end,
        is_piece_rate: true
      });
    } else if (isFixedPrice) {
      // Fixed price: calculate engineer's claimed amount
      let engineerAmt = ts.amount || 0;
      if ((engineerAmt === 0 || engineerAmt === null) && ts.percentage && ts.total_payment) {
        engineerAmt = (ts.percentage / 100) * ts.total_payment;
      }
      totalEngineerAmountClaimed += engineerAmt;

      if (engineerAmt > 0 || ts.percentage > 0) {
        lineItems.push({
          engineer: ts.engineer_name,
          percentage: ts.percentage,
          engineer_amount: engineerAmt,
          period_start: ts.period_start,
          period_end: ts.period_end,
          is_fixed_price: true
        });
        timesheetDetails.push({
          id: ts.id,
          engineer_name: ts.engineer_name,
          engineer_id: ts.engineer_id,
          percentage: ts.percentage,
          amount: engineerAmt,
          period_start: ts.period_start,
          period_end: ts.period_end,
          is_fixed_price: true
        });
      }
    } else if (isFixedMonthly) {
      // Fixed monthly: show hours worked but bill the fixed monthly amount per engineer
      const entries = useLegacy
        ? db.prepare('SELECT * FROM timesheet_entries WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ? ORDER BY entry_date')
            .all(ts.id, invoice.period_start, invoice.period_end)
        : db.prepare('SELECT * FROM timesheet_entries WHERE timesheet_id = ? AND invoice_id = ? ORDER BY entry_date')
            .all(ts.id, req.params.id);
      const hrs = entries.reduce((s, e) => s + (e.hours || 0), 0);
      if (hrs > 0) {
        // Check if we already have a line item for this engineer (aggregate hours, keep one monthly bill)
        const existing = lineItems.find(li => li.engineer === ts.engineer_name && li.is_fixed_monthly);
        if (existing) {
          existing.hours += hrs;
        } else {
          lineItems.push({
            engineer: ts.engineer_name,
            hours: hrs,
            rate: ts.monthly_bill || 0,
            amount: ts.monthly_bill || 0,
            is_fixed_monthly: true
          });
        }
        timesheetDetails.push({
          id: ts.id,
          engineer_name: ts.engineer_name,
          engineer_id: ts.engineer_id,
          week_ending: ts.week_ending,
          bill_rate: ts.monthly_bill,
          is_fixed_monthly: true,
          total_hours: hrs,
          entries: entries.map(e => ({
            entry_date: e.entry_date,
            start_time: e.start_time,
            end_time: e.end_time,
            hours: e.hours,
            shift: e.shift,
            description: e.description
          }))
        });
      }
    } else {
      // Hourly: calculate from entries within the invoice period only
      const entries = useLegacy
        ? db.prepare('SELECT * FROM timesheet_entries WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ? ORDER BY entry_date')
            .all(ts.id, invoice.period_start, invoice.period_end)
        : db.prepare('SELECT * FROM timesheet_entries WHERE timesheet_id = ? AND invoice_id = ? ORDER BY entry_date')
            .all(ts.id, req.params.id);
      const hrs = entries.reduce((s, e) => s + (e.hours || 0), 0);
      if (hrs > 0) {
        let regularHrs = hrs, otHrs = 0;
        const otType = invoice.overtime_type;
        const otBillRate = ts.ot_bill_rate || 0;
        const isMonthlyTs = invoice.project_type !== 'fixed_price' && invoice.requires_daily_logs === 0;
        if (isMonthlyTs) {
          if (ts.ot_hours > 0 && otBillRate > 0) {
            otHrs = ts.ot_hours;
            regularHrs = hrs - otHrs;
          }
        } else if (otType === 'weekly_40' && hrs > 40 && otBillRate > 0) {
          regularHrs = 40;
          otHrs = hrs - 40;
        } else if (otType === 'daily_8' && otBillRate > 0) {
          regularHrs = 0; otHrs = 0;
          for (const e of entries) {
            const h = e.hours || 0;
            regularHrs += Math.min(h, 8);
            otHrs += Math.max(0, h - 8);
          }
        }
        lineItems.push({ engineer: ts.engineer_name, hours: regularHrs, rate: ts.bill_rate || 0, amount: regularHrs * (ts.bill_rate || 0), week_ending: ts.week_ending });
        if (otHrs > 0) {
          lineItems.push({ engineer: ts.engineer_name + ' (OT)', hours: otHrs, rate: otBillRate, amount: otHrs * otBillRate, week_ending: ts.week_ending, is_overtime: true });
        }
        timesheetDetails.push({
          id: ts.id,
          engineer_name: ts.engineer_name,
          engineer_id: ts.engineer_id,
          week_ending: ts.week_ending,
          bill_rate: ts.bill_rate,
          ot_bill_rate: otBillRate,
          regular_hours: regularHrs,
          ot_hours: otHrs,
          total_hours: hrs,
          entries: addDailyOvertime(entries, { overtimeType: otType, isMonthlyTimesheet: isMonthlyTs, regularHours: regularHrs, otHours: otHrs }).map(e => ({
            entry_date: e.entry_date,
            start_time: e.start_time,
            end_time: e.end_time,
            hours: e.hours,
            ot_hours: e.ot_hours,
            shift: e.shift,
            description: e.description
          }))
        });
      }
    }
  }

  // For fixed price projects, calculate customer invoice based on project total cost
  if (isFixedPrice && totalEngineerPayments > 0) {
    const percentageClaimed = totalEngineerAmountClaimed / totalEngineerPayments;
    const customerInvoiceTotal = percentageClaimed * (invoice.total_cost || 0);

    lineItems.forEach(item => {
      if (item.is_fixed_price) {
        const engineerPortion = item.engineer_amount / totalEngineerAmountClaimed;
        item.amount = engineerPortion * customerInvoiceTotal;
      }
    });
  }

  if (isFixedPrice) {
    const vendorPayments = vendorBilling.getInvoiceVendorPayments(db, req.params.id);
    lineItems.push(...vendorBilling.buildVendorLineItems(vendorPayments, invoice.total_cost));
  }

  // PO-line invoices: add admin-billed lines and show one row per PO line
  if (isPieceRate) {
    const merged = poLineBilling.mergePoLineItems([...lineItems, ...poLineBilling.getBilledLineItems(db, req.params.id)]);
    lineItems.splice(0, lineItems.length, ...merged);
  }
  const poLineQuantities = isPieceRate ? poLineBilling.getBilledLineQuantities(db, req.params.id) : [];

  // Consolidate line items into a single line if project is configured for it
  if (invoice.invoice_consolidate && lineItems.length > 1) {
    const totalHours = lineItems.reduce((sum, item) => sum + (item.hours || 0), 0);
    const totalAmt = lineItems.reduce((sum, item) => sum + (item.amount || 0), 0);
    const consolidated = {
      hours: totalHours || undefined,
      rate: totalHours > 0 ? totalAmt / totalHours : undefined,
      amount: totalAmt,
      engineer: 'Engineering Services',
      is_consolidated: true,
    };
    if (isPieceRate) {
      consolidated.is_piece_rate = true;
    } else if (isFixedPrice) {
      consolidated.is_fixed_price = true;
    } else if (isFixedMonthly) {
      consolidated.is_fixed_monthly = true;
    }
    lineItems.length = 0;
    lineItems.push(consolidated);
  }

  const adjustments = db.prepare('SELECT * FROM invoice_adjustments WHERE invoice_id = ? ORDER BY id').all(req.params.id);
  adjustments.forEach(adj => {
    lineItems.push({
      description: adj.description,
      hours: adj.hours || 0,
      rate: adj.rate || 0,
      amount: adj.amount,
      is_adjustment: true,
      adjustment_id: adj.id,
    });
  });

  res.json({ ...invoice, settings: getCompanyDetails(settings), lineItems, timesheetDetails, adjustments, po_line_quantities: poLineQuantities, is_fixed_price: isFixedPrice, is_fixed_monthly: isFixedMonthly, is_piece_rate: isPieceRate });
  } catch (err) {
    console.error('Error viewing invoice:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/invoices/:id/adjustments', auth, adminOnly, lockClosedYear.invoice, (req, res) => {
  const { description, hours, rate, amount } = req.body;
  if (!description || !description.trim()) return res.status(400).json({ error: 'Description is required' });
  if (amount == null || amount === 0) return res.status(400).json({ error: 'Amount is required' });

  const db = getDb();
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  if (invoice.status === 'voided') return res.status(400).json({ error: 'Cannot adjust a voided invoice' });

  db.prepare('INSERT INTO invoice_adjustments (invoice_id, description, hours, rate, amount) VALUES (?, ?, ?, ?, ?)')
    .run(req.params.id, description.trim(), hours || 0, rate || 0, amount);

  db.prepare('UPDATE invoices SET total_amount = total_amount + ? WHERE id = ?').run(amount, req.params.id);
  const updated = refreshInvoiceStatus(db, req.params.id);

  res.json({ success: true, status: updated.status });
});

app.delete('/api/invoices/:id/adjustments/:adjId', auth, adminOnly, lockClosedYear.invoice, (req, res) => {
  const db = getDb();
  const adj = db.prepare('SELECT * FROM invoice_adjustments WHERE id = ? AND invoice_id = ?').get(req.params.adjId, req.params.id);
  if (!adj) return res.status(404).json({ error: 'Adjustment not found' });

  db.prepare('DELETE FROM invoice_adjustments WHERE id = ?').run(req.params.adjId);
  db.prepare('UPDATE invoices SET total_amount = total_amount - ? WHERE id = ?').run(adj.amount, req.params.id);
  const updated = refreshInvoiceStatus(db, req.params.id);

  res.json({ success: true, status: updated.status });
});

// Move a stand-alone invoice (e.g. a historical import) to the project it belongs to
app.post('/api/invoices/:id/move-project', auth, adminOnly, lockClosedYear.invoice, (req, res) => {
  const targetProjectId = Number(req.body?.target_project_id);
  if (!Number.isInteger(targetProjectId) || targetProjectId <= 0) {
    return res.status(400).json({ error: 'target_project_id is required' });
  }
  try {
    const db = getDb();
    const result = db.transaction(() => moveInvoiceToProject(db, Number(req.params.id), targetProjectId))();
    res.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof InvoiceMoveError) return res.status(err.status).json({ error: err.message });
    console.error('Invoice move failed:', err);
    res.status(500).json({ error: 'The invoice could not be moved.' });
  }
});

app.delete('/api/invoices/:id', auth, adminOnly, lockClosedYear.invoice, (req, res) => {
  const db = getDb();
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  // Un-stamp timesheet entries, timesheets and vendor PO payments before deleting
  db.prepare('UPDATE timesheet_entries SET invoice_id = NULL WHERE invoice_id = ?').run(req.params.id);
  db.prepare('UPDATE timesheets SET invoice_id = NULL WHERE invoice_id = ?').run(req.params.id);
  vendorBilling.releaseVendorPayments(db, req.params.id);
  poLineBilling.deleteBilledLineItems(db, req.params.id);

  db.prepare('DELETE FROM invoices WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// ─── SUBMISSION STATUS (for pre-invoicing check) ─────────────────────────────
app.get('/api/submission-status', auth, adminOnly, (req, res) => {
  try {
    const db = getDb();
    const { month } = req.query; // format: YYYY-MM
    if (!month || !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ error: 'month parameter required (YYYY-MM)' });
    }

    const [year, mon] = month.split('-').map(Number);
    const monthStart = `${month}-01`;
    const monthEnd = new Date(year, mon, 0).toISOString().split('T')[0]; // last day of month
    const lastDayNum = new Date(year, mon, 0).getDate();

    // Calculate ALL week-ending Sundays where Mon-Sat of that week has at least
    // one day in the selected month. Week = Mon after prev Sunday through Sunday.
    const weeks = [];
    const firstDay = new Date(year, mon - 1, 1);
    const lastDay = new Date(year, mon - 1, lastDayNum);

    // Start from the Sunday before or on the first day of month, go forward
    let sunday = new Date(firstDay);
    // Back up to previous Sunday
    sunday.setDate(sunday.getDate() - sunday.getDay());
    // Now iterate forward — include this Sunday if Mon-Sat of its week overlaps the month
    while (true) {
      // The week for this Sunday: Mon (sunday+1) through next Sunday (sunday+7)
      // But we consider Mon-Sat = sunday-6 through sunday (the week ENDING on this Sunday)
      // Actually week ending Sunday means: Mon = sunday-6 ... Sun = sunday
      const weekMon = new Date(sunday);
      weekMon.setDate(weekMon.getDate() - 6);
      const weekSat = new Date(sunday);
      weekSat.setDate(weekSat.getDate() - 1);

      // Does Mon-Sat overlap with the month?
      if (weekSat >= firstDay && weekMon <= lastDay) {
        weeks.push(sunday.toISOString().split('T')[0]);
      }

      // Stop once we've passed the end of month
      if (weekMon > lastDay) break;
      sunday.setDate(sunday.getDate() + 7);
    }

    // Get all active engineer-project assignments with project info
    const assignments = db.prepare(`
      SELECT ep.user_id, ep.project_id, u.name as engineer_name, u.email as engineer_email,
             p.name as project_name, p.project_type, p.requires_daily_logs,
             p.include_timesheets, c.name as customer_name
      FROM engineer_projects ep
      JOIN users u ON u.id = ep.user_id
      JOIN projects p ON p.id = ep.project_id
      JOIN customers c ON c.id = p.customer_id
      WHERE p.status = 'active'
      ORDER BY u.name, p.name
    `).all();

    // Get weekly timesheets matching week-ending Sundays
    // For projects with include_timesheets = 1 (requires timesheets)
    // Only count hours from entry_dates within the selected month
    const weeklyTimesheets = weeks.length > 0 ? db.prepare(`
      SELECT ts.id, ts.user_id, ts.project_id, ts.week_ending, ts.status,
             ts.period_start, ts.period_end, ts.amount,
             COALESCE(SUM(CASE WHEN te.entry_date >= ? AND te.entry_date <= ? THEN te.hours ELSE 0 END), 0) as month_hours
      FROM timesheets ts
      JOIN projects p ON p.id = ts.project_id
      LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
      WHERE ts.status IN ('submitted', 'approved')
        AND COALESCE(p.include_timesheets, 1) = 1
        AND ts.week_ending IN (${weeks.map(() => '?').join(',')})
      GROUP BY ts.id
    `).all(monthStart, monthEnd, ...weeks) : [];

    // Get non-weekly timesheets (projects that don't require timesheets)
    // These are fixed-price or monthly projects where include_timesheets = 0
    // Engineer submits total hours/amount for the period
    // Match by: period overlap OR week_ending within the month (fallback)
    const nonWeeklyTimesheets = db.prepare(`
      SELECT ts.id, ts.user_id, ts.project_id, ts.week_ending, ts.status,
             ts.period_start, ts.period_end, ts.amount, ts.percentage,
             COALESCE(SUM(te.hours), 0) as total_hours
      FROM timesheets ts
      JOIN projects p ON p.id = ts.project_id
      LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
      WHERE ts.status IN ('submitted', 'approved')
        AND COALESCE(p.include_timesheets, 1) = 0
        AND (
          (ts.period_start IS NOT NULL AND ts.period_start <= ? AND ts.period_end >= ?)
          OR (ts.period_start IS NULL AND ts.week_ending >= ? AND ts.week_ending <= ?)
        )
      GROUP BY ts.id
    `).all(monthEnd, monthStart, monthStart, monthEnd);

    // Build the status grid
    const engineers = {};
    for (const a of assignments) {
      const key = `${a.user_id}-${a.project_id}`;
      if (!engineers[key]) {
        engineers[key] = {
          user_id: a.user_id,
          project_id: a.project_id,
          engineer_name: a.engineer_name,
          engineer_email: a.engineer_email,
          project_name: a.project_name,
          project_type: a.project_type,
          requires_daily_logs: a.requires_daily_logs,
          include_timesheets: a.include_timesheets,
          customer_name: a.customer_name,
          weeks: {},
        };
      }
    }

    // Map weekly timesheets to their week slots
    for (const ts of weeklyTimesheets) {
      const key = `${ts.user_id}-${ts.project_id}`;
      if (!engineers[key]) continue;
      // Skip if timesheet exists but has no hours for days in this month
      if (ts.month_hours <= 0) continue;
      engineers[key].weeks[ts.week_ending] = {
        id: ts.id,
        status: ts.status,
        total_hours: ts.month_hours,
        amount: ts.amount,
        period_start: ts.period_start,
        period_end: ts.period_end,
      };
    }

    // Map non-weekly timesheets — use period_start as key (for display purposes)
    for (const ts of nonWeeklyTimesheets) {
      const key = `${ts.user_id}-${ts.project_id}`;
      if (!engineers[key]) continue;
      // Use a synthetic key based on period
      const slotKey = ts.period_start || ts.week_ending;
      engineers[key].weeks[slotKey] = {
        id: ts.id,
        status: ts.status,
        total_hours: ts.total_hours,
        amount: ts.amount,
        percentage: ts.percentage,
        period_start: ts.period_start,
        period_end: ts.period_end,
      };
    }

    res.json({
      month,
      monthStart,
      monthEnd,
      weeks,
      engineers: Object.values(engineers),
    });
  } catch (err) {
    console.error('Error fetching submission status:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/send-bulk-email', auth, adminOnly, async (req, res) => {
  const { recipients, subject, body } = req.body;
  if (!recipients || !recipients.length || !subject || !body) {
    return res.status(400).json({ error: 'Recipients, subject, and body are required' });
  }

  const db = getDb();
  const settingsRows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  for (const row of settingsRows) settings[row.key] = row.value;

  if (!settings.smtp_email || !settings.smtp_password) {
    return res.status(400).json({ error: 'Email not configured. Set up SMTP in Settings.' });
  }

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: settings.smtp_email, pass: settings.smtp_password },
    });

    let sent = 0;
    for (const r of recipients) {
      const html = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <p>Hi ${r.name},</p>
          <div style="white-space: pre-wrap;">${body.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>
          <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;">
          <p style="color: #94a3b8; font-size: 12px;">${settings.company_name || 'UTech Consulting'}</p>
        </div>
      `;

      await transporter.sendMail({
        from: settings.smtp_email,
        to: r.email,
        subject,
        html,
      });
      sent++;
    }

    res.json({ success: true, sent });
  } catch (err) {
    console.error('Error sending bulk email:', err);
    res.status(500).json({ error: err.message });
  }
});

const CARRIER_GATEWAYS = {
  'verizon': 'vtext.com',
  'att': 'txt.att.net',
  'tmobile': 'tmomail.net',
  'sprint': 'messaging.sprintpcs.com',
  'uscellular': 'email.uscc.net',
  'boost': 'sms.myboostmobile.com',
  'cricket': 'sms.cricketwireless.net',
  'metro': 'mymetropcs.com',
  'googlefi': 'msg.fi.google.com',
  'mint': 'tmomail.net',
  'visible': 'vtext.com',
  'xfinity': 'vtext.com',
  'spectrum': 'vtext.com',
};

app.post('/api/send-bulk-text', auth, adminOnly, async (req, res) => {
  const { recipients, message } = req.body;
  if (!recipients || !recipients.length || !message) {
    return res.status(400).json({ error: 'Recipients and message are required' });
  }

  const db = getDb();
  const settingsRows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  for (const row of settingsRows) settings[row.key] = row.value;

  if (!settings.smtp_email || !settings.smtp_password) {
    return res.status(400).json({ error: 'Email not configured. Set up SMTP in Settings first.' });
  }

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: settings.smtp_email, pass: settings.smtp_password },
    });

    let sent = 0;
    const errors = [];
    for (const r of recipients) {
      const digits = (r.phone || '').replace(/\D/g, '');
      const gateway = CARRIER_GATEWAYS[r.carrier];
      if (!digits || digits.length < 10 || !gateway) {
        errors.push(`${r.name}: missing phone or carrier`);
        continue;
      }
      const smsEmail = `${digits}@${gateway}`;
      await transporter.sendMail({
        from: settings.smtp_email,
        to: smsEmail,
        subject: '',
        text: message,
      });
      sent++;
    }

    res.json({ success: true, sent, errors });
  } catch (err) {
    console.error('Error sending bulk text:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/timesheet-reminders', auth, adminOnly, async (req, res) => {
  const { recipients, month } = req.body;
  if (!recipients || !recipients.length || !month) {
    return res.status(400).json({ error: 'Recipients and month are required' });
  }

  const db = getDb();
  const settingsRows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  for (const row of settingsRows) settings[row.key] = row.value;

  if (!settings.smtp_email || !settings.smtp_password) {
    return res.status(400).json({ error: 'Email not configured. Set up SMTP in Settings.' });
  }

  const monthLabel = new Date(month + '-15').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: settings.smtp_email, pass: settings.smtp_password },
    });

    let sent = 0;
    for (const r of recipients) {
      const missingWeeks = (r.missing_weeks || []).map(w =>
        new Date(w + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      ).join(', ');

      const html = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #1e3a5f;">Timesheet Reminder</h2>
          <p>Hi ${r.engineer_name},</p>
          <p>This is a friendly reminder that you have outstanding timesheet(s) for <strong>${monthLabel}</strong>.</p>
          <table style="border-collapse: collapse; width: 100%; margin: 16px 0;">
            <tr style="background: #f8fafc;">
              <td style="padding: 10px 14px; border: 1px solid #e2e8f0; font-weight: 600;">Project</td>
              <td style="padding: 10px 14px; border: 1px solid #e2e8f0;">${r.project_name}</td>
            </tr>
            <tr>
              <td style="padding: 10px 14px; border: 1px solid #e2e8f0; font-weight: 600;">Missing Week(s)</td>
              <td style="padding: 10px 14px; border: 1px solid #e2e8f0;">${missingWeeks || 'Timesheet not submitted'}</td>
            </tr>
          </table>
          <p>Please log in and submit your timesheet at your earliest convenience:</p>
          <p><a href="https://timetracker.utechconsulting.net" style="display: inline-block; padding: 10px 20px; background: #1e3a5f; color: white; text-decoration: none; border-radius: 6px;">Open TimeTracker</a></p>
          <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;">
          <p style="color: #94a3b8; font-size: 12px;">${settings.company_name || 'UTech Consulting'}</p>
        </div>
      `;

      await transporter.sendMail({
        from: settings.smtp_email,
        to: r.email,
        subject: `Timesheet Reminder - ${r.project_name} - ${monthLabel}`,
        html,
      });
      sent++;
    }

    res.json({ success: true, sent });
  } catch (err) {
    console.error('Error sending reminders:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/invoices/generate', auth, adminOnly, (req, res) => {
  try {
    const { project_id, period_start, period_end, notes } = req.body;
    const db = getDb();

    // Check project type
    const project = db.prepare(`
      SELECT p.*, p.description as project_description, c.name as customer_name, c.address as customer_address,
             c.supplier_number, c.payment_terms, c.currency_symbol, c.invoice_layout, cc.name as contact_name
      FROM projects p
      JOIN customers c ON c.id = p.customer_id
      LEFT JOIN customer_contacts cc ON p.contact_id = cc.id
      WHERE p.id = ?
    `).get(project_id);

    if (!project) {
      return res.status(404).json({ error: 'Project not found' });
    }
    if (project.internal) {
      return res.status(400).json({ error: 'Cannot generate invoices for internal projects' });
    }

    const isFixedPrice = project.project_type === 'fixed_price';
    const isFixedMonthly = project.project_type === 'fixed_monthly';
    const isPieceRate = project.project_type === 'piece_rate';

    const timesheets = db.prepare(`
      SELECT DISTINCT ts.*, u.name as engineer_name, u.engineer_id, ep.bill_rate, ep.pay_rate, ep.total_payment, ep.monthly_pay, ep.monthly_bill, ep.ot_pay_rate, ep.ot_bill_rate
      FROM timesheets ts
      JOIN users u ON u.id = ts.user_id
      JOIN projects p ON p.id = ts.project_id
      LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
      LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
      WHERE ts.project_id = ? AND ts.status = 'approved'
      AND (
        (p.project_type NOT IN ('fixed_price', 'piece_rate') AND te.entry_date BETWEEN ? AND ? AND te.invoice_id IS NULL)
        OR (p.project_type IN ('fixed_price', 'piece_rate') AND ts.invoice_id IS NULL AND (
          ts.week_ending BETWEEN ? AND ?
          OR (ts.period_end IS NOT NULL AND ts.period_end BETWEEN ? AND ?)
        ))
      )
      ORDER BY u.name, ts.week_ending
    `).all(project_id, period_start, period_end, period_start, period_end, period_start, period_end);

    let total_hours = 0, total_amount = 0;
    const lineItems = [];
    const timesheetDetails = [];

    // For fixed price projects, calculate based on project total cost
    let totalEngineerPayments = 0;
    let totalEngineerAmountClaimed = 0;

    if (isFixedPrice) {
      // Get total of all engineer payments for this project
      const engineerTotals = db.prepare('SELECT SUM(total_payment) as total FROM engineer_projects WHERE project_id = ?').get(project_id);
      totalEngineerPayments = engineerTotals?.total || 0;
    }

    const projectPoLines = isPieceRate ? poLineBilling.getPoLineStatus(db, project_id) : [];

    for (const ts of timesheets) {
      if (isPieceRate) {
        const line = projectPoLines.find(l => l.line_number === ts.po_line_number);
        const item = poLineBilling.buildPieceRateItem(ts, { line, fallbackUnitPrice: project.unit_price });
        total_amount += item.amount;
        lineItems.push(item);
        timesheetDetails.push({
          id: ts.id,
          engineer_name: ts.engineer_name,
          engineer_id: ts.engineer_id,
          units: ts.units || 0,
          amount: ts.amount || 0,
          po_line_number: ts.po_line_number,
          period_start: ts.period_start,
          period_end: ts.period_end,
          is_piece_rate: true
        });
      } else if (isFixedPrice) {
        // Fixed price: calculate engineer's claimed amount
        let engineerAmt = ts.amount || 0;
        if ((engineerAmt === 0 || engineerAmt === null) && ts.percentage && ts.total_payment) {
          engineerAmt = (ts.percentage / 100) * ts.total_payment;
        }
        totalEngineerAmountClaimed += engineerAmt;

        if (engineerAmt > 0 || ts.percentage > 0) {
          lineItems.push({
            engineer: ts.engineer_name,
            percentage: ts.percentage,
            engineer_amount: engineerAmt,
            period_start: ts.period_start,
            period_end: ts.period_end,
            is_fixed_price: true
          });
          timesheetDetails.push({
            id: ts.id,
            engineer_name: ts.engineer_name,
            engineer_id: ts.engineer_id,
            percentage: ts.percentage,
            amount: engineerAmt,
            period_start: ts.period_start,
            period_end: ts.period_end,
            is_fixed_price: true
          });
        }
      } else if (isFixedMonthly) {
        // Fixed monthly: show hours but bill the fixed monthly amount per engineer
        const entries = db.prepare('SELECT * FROM timesheet_entries WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ? AND invoice_id IS NULL ORDER BY entry_date')
          .all(ts.id, period_start, period_end);
        const hrs = entries.reduce((s, e) => s + (e.hours || 0), 0);
        total_hours += hrs;
        if (hrs > 0) {
          const existing = lineItems.find(li => li.engineer === ts.engineer_name && li.is_fixed_monthly);
          if (existing) {
            existing.hours += hrs;
          } else {
            lineItems.push({
              engineer: ts.engineer_name,
              hours: hrs,
              rate: ts.monthly_bill || 0,
              amount: ts.monthly_bill || 0,
              is_fixed_monthly: true
            });
            total_amount += (ts.monthly_bill || 0);
          }
          timesheetDetails.push({
            id: ts.id,
            engineer_name: ts.engineer_name,
            engineer_id: ts.engineer_id,
            week_ending: ts.week_ending,
            bill_rate: ts.monthly_bill,
            is_fixed_monthly: true,
            total_hours: hrs,
            entries: entries.map(e => ({
              entry_date: e.entry_date,
              start_time: e.start_time,
              end_time: e.end_time,
              hours: e.hours,
              shift: e.shift,
              description: e.description
            }))
          });
        }
      } else {
        // Hourly: calculate from entries within the invoice period only
        const entries = db.prepare('SELECT * FROM timesheet_entries WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ? AND invoice_id IS NULL ORDER BY entry_date')
          .all(ts.id, period_start, period_end);
        const hrs = entries.reduce((s, e) => s + (e.hours || 0), 0);

        let regularHrs = hrs, otHrs = 0;
        const otType = project.overtime_type;
        const otBillRate = ts.ot_bill_rate || 0;
        const isMonthlyTs = project.requires_daily_logs === 0;
        if (isMonthlyTs) {
          if (ts.ot_hours > 0 && otBillRate > 0) {
            otHrs = ts.ot_hours;
            regularHrs = hrs - otHrs;
          }
        } else if (otType === 'weekly_40' && hrs > 40 && otBillRate > 0) {
          regularHrs = 40;
          otHrs = hrs - 40;
        } else if (otType === 'daily_8' && otBillRate > 0) {
          regularHrs = 0; otHrs = 0;
          for (const e of entries) {
            const dayHrs = e.hours || 0;
            regularHrs += Math.min(dayHrs, 8);
            otHrs += Math.max(0, dayHrs - 8);
          }
        }

        const amt = regularHrs * (ts.bill_rate || 0) + otHrs * otBillRate;
        total_hours += hrs;
        total_amount += amt;
        if (hrs > 0) {
          lineItems.push({ engineer: ts.engineer_name, hours: regularHrs, rate: ts.bill_rate, amount: regularHrs * (ts.bill_rate || 0), week_ending: ts.week_ending });
          if (otHrs > 0) {
            lineItems.push({ engineer: ts.engineer_name + ' (OT)', hours: otHrs, rate: otBillRate, amount: otHrs * otBillRate, week_ending: ts.week_ending, is_overtime: true });
          }
          timesheetDetails.push({
            id: ts.id,
            engineer_name: ts.engineer_name,
            engineer_id: ts.engineer_id,
            week_ending: ts.week_ending,
            bill_rate: ts.bill_rate,
            ot_bill_rate: otBillRate,
            regular_hours: regularHrs,
            ot_hours: otHrs,
            total_hours: hrs,
            entries: addDailyOvertime(entries, { overtimeType: otType, isMonthlyTimesheet: isMonthlyTs, regularHours: regularHrs, otHours: otHrs }).map(e => ({
              entry_date: e.entry_date,
              start_time: e.start_time,
              end_time: e.end_time,
              hours: e.hours,
              ot_hours: e.ot_hours,
              shift: e.shift,
              description: e.description
            }))
          });
        }
      }
    }

    // For fixed price projects, calculate customer invoice based on project total cost
    if (isFixedPrice) {
      if (project.billing_method === 'monthly_installment' && project.monthly_invoice_amount > 0) {
        // Monthly installment: invoice the fixed monthly amount
        total_amount = project.monthly_invoice_amount;
        lineItems.forEach(item => {
          if (item.is_fixed_price) {
            item.amount = project.monthly_invoice_amount;
          }
        });
      } else if (totalEngineerPayments > 0) {
        // Percentage-based: calculate from engineer budget ratio
        const percentageClaimed = totalEngineerAmountClaimed / totalEngineerPayments;
        total_amount = percentageClaimed * (project.total_cost || 0);

        // Update line items to show customer amount (proportional)
        lineItems.forEach(item => {
          if (item.is_fixed_price) {
            const engineerPortion = item.engineer_amount / totalEngineerAmountClaimed;
            item.amount = engineerPortion * total_amount;
          }
        });
      }
    }

    // Subcontracted work: paid vendor POs on this project bill the same share of the contract
    const vendorPayments = isFixedPrice ? vendorBilling.getUnbilledVendorPayments(db, project_id, period_start, period_end) : [];
    const vendorLineItems = vendorBilling.buildVendorLineItems(vendorPayments, project.total_cost);
    for (const item of vendorLineItems) {
      lineItems.push(item);
      total_amount += item.amount;
    }
    const printNotes = vendorBilling.combinePrintNotes(req.body.print_notes, vendorBilling.collectInvoiceNotes(vendorPayments));

    // PO lines without an engineer are billed by the quantities entered on the invoice screen
    let billedLineItems = [];
    if (isPieceRate) {
      try {
        billedLineItems = poLineBilling.buildBilledLineItems(db, project_id, req.body.po_line_quantities);
      } catch (err) {
        return sendPoLineError(res, err);
      }
      total_amount = Math.round((total_amount + billedLineItems.reduce((s, i) => s + i.amount, 0)) * 100) / 100;
      lineItems.splice(0, lineItems.length, ...poLineBilling.mergePoLineItems([...lineItems, ...billedLineItems]));
    }

    // Consolidate line items into a single line if project is configured for it
    if (project.invoice_consolidate && lineItems.length > 1) {
      const totalHours = lineItems.reduce((sum, item) => sum + (item.hours || 0), 0);
      const totalAmt = lineItems.reduce((sum, item) => sum + (item.amount || 0), 0);
      const consolidated = {
        hours: totalHours || undefined,
        rate: totalHours > 0 ? totalAmt / totalHours : undefined,
        amount: totalAmt,
        engineer: 'Engineering Services',
        is_consolidated: true,
      };
      if (isPieceRate) {
        consolidated.is_piece_rate = true;
      } else if (isFixedPrice) {
        consolidated.is_fixed_price = true;
      } else if (isFixedMonthly) {
        consolidated.is_fixed_monthly = true;
      }
      lineItems.length = 0;
      lineItems.push(consolidated);
    }

    // Check for billable data before creating invoice
    if (lineItems.length === 0 || total_amount <= 0) {
      return res.status(400).json({
        error: 'No billable time or services found for this date range. All timesheets in this period may have already been invoiced.'
      });
    }

    // Note: multiple invoices for the same period are allowed since entries are tracked
    // individually via invoice_id. A day entered on two timesheets still needs a yes.
    const duplicates = isFixedPrice || isPieceRate ? [] : describeBillableDuplicates(db, project_id, period_start, period_end);
    if (duplicates.length > 0 && !req.body.force) {
      return res.status(409).json({
        error: `This invoice would bill a day that is on two timesheets:\n${duplicates.join('\n')}`,
        requires_force: true,
      });
    }

    // Budget check: ensure invoice amount doesn't exceed remaining PO balance
    const projectBudget = isFixedPrice ? (project.total_cost || 0) : (project.po_amount || 0);
    if (projectBudget > 0 && total_amount > 0) {
      const billedSoFar = db.prepare(`
        SELECT COALESCE(SUM(total_amount), 0) as total_billed
        FROM invoices
        WHERE project_id = ? AND voided_date IS NULL
      `).get(project_id);
      const remaining = projectBudget - (billedSoFar.total_billed || 0);
      if (total_amount > remaining + 0.01) {
        return res.status(400).json({
          error: `Invoice amount ${formatMoney(total_amount)} exceeds remaining budget of ${formatMoney(remaining)} (Budget: ${formatMoney(projectBudget)}, already billed: ${formatMoney(billedSoFar.total_billed || 0)}).`
        });
      }
    }

    // Get next invoice number from settings and increment
    const nextNumRow = db.prepare("SELECT value FROM settings WHERE key = 'next_invoice_number'").get();
    const nextNum = parseInt(nextNumRow?.value || '1000');
    const invoice_number = String(nextNum);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('next_invoice_number', ?)").run(String(nextNum + 1));

    const result = db.prepare('INSERT INTO invoices (project_id, invoice_number, period_start, period_end, total_hours, total_amount, notes, print_notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(project_id, invoice_number, period_start, period_end, total_hours, total_amount, notes, printNotes);
    const invoiceId = result.lastInsertRowid;
    vendorBilling.stampVendorPayments(db, vendorPayments, invoiceId);
    poLineBilling.saveBilledLineItems(db, invoiceId, billedLineItems);

    // Stamp timesheet entries and timesheets as invoiced to prevent double-billing
    if (isFixedPrice || isPieceRate) {
      // Fixed price / piece rate: stamp the timesheets themselves
      const stampTimesheet = db.prepare('UPDATE timesheets SET invoice_id = ? WHERE id = ?');
      for (const td of timesheetDetails) {
        stampTimesheet.run(invoiceId, td.id);
      }
    } else {
      // Hourly / Fixed monthly: stamp individual timesheet entries
      const stampEntries = db.prepare('UPDATE timesheet_entries SET invoice_id = ? WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ? AND invoice_id IS NULL');
      for (const td of timesheetDetails) {
        stampEntries.run(invoiceId, td.id, period_start, period_end);
      }
    }

    // Get company settings
    const settingsRows = db.prepare('SELECT key, value FROM settings').all();
    const settings = {};
    for (const row of settingsRows) {
      settings[row.key] = row.value;
    }

    res.json({ id: invoiceId, invoice_number, print_notes: printNotes, show_invoice_period: project.show_invoice_period, project, settings: getCompanyDetails(settings), total_hours, total_amount, lineItems, timesheetDetails, period_start, period_end, is_fixed_price: isFixedPrice, is_fixed_monthly: isFixedMonthly, is_piece_rate: isPieceRate, include_timesheets: project.include_timesheets, project_name: project.name, customer_name: project.customer_name, customer_address: project.customer_address, supplier_number: project.supplier_number, payment_terms: project.payment_terms, contact_name: project.contact_name, po_number: project.po_number, location: project.location, project_type: project.project_type });
  } catch (err) {
    console.error('Invoice generation error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Manual invoice (no timesheets required)
app.post('/api/invoices/manual', auth, adminOnly, (req, res) => {
  try {
    const { project_id, period_start, period_end, total_amount, description, notes } = req.body;
    const db = getDb();

    if (!project_id || !total_amount) {
      return res.status(400).json({ error: 'Project and amount are required' });
    }

    const project = db.prepare(`
      SELECT p.*, c.name as customer_name, c.address as customer_address,
             c.supplier_number, c.payment_terms, c.currency_symbol, c.invoice_layout, cc.name as contact_name
      FROM projects p
      JOIN customers c ON c.id = p.customer_id
      LEFT JOIN customer_contacts cc ON p.contact_id = cc.id
      WHERE p.id = ?
    `).get(project_id);

    if (!project) return res.status(404).json({ error: 'Project not found' });

    const projectBudget = project.po_amount || 0;
    if (projectBudget > 0) {
      const billedSoFar = db.prepare('SELECT COALESCE(SUM(total_amount), 0) as total_billed FROM invoices WHERE project_id = ? AND voided_date IS NULL').get(project_id);
      const remaining = projectBudget - (billedSoFar.total_billed || 0);
      if (total_amount > remaining + 0.01) {
        return res.status(400).json({
          error: `Invoice amount $${total_amount.toFixed(2)} exceeds remaining budget of $${remaining.toFixed(2)}`
        });
      }
    }

    const nextNumRow = db.prepare("SELECT value FROM settings WHERE key = 'next_invoice_number'").get();
    const nextNum = parseInt(nextNumRow?.value || '1000');
    const invoice_number = String(nextNum);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('next_invoice_number', ?)").run(String(nextNum + 1));

    const invoiceNotes = [description, notes].filter(Boolean).join('\n');
    const printNotes = (req.body.print_notes || '').trim() || null;
    const result = db.prepare('INSERT INTO invoices (project_id, invoice_number, period_start, period_end, total_hours, total_amount, notes, print_notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      project_id, invoice_number, period_start || null, period_end || null, 0, parseFloat(total_amount), invoiceNotes || null, printNotes
    );

    const invoice = db.prepare(`
      SELECT i.*, p.name as project_name, p.po_number, p.description as project_description,
             c.name as customer_name, c.address as customer_address, c.supplier_number,
             c.payment_terms, c.currency_symbol, c.invoice_layout, cc.name as contact_name
      FROM invoices i
      JOIN projects p ON p.id = i.project_id
      JOIN customers c ON c.id = p.customer_id
      LEFT JOIN customer_contacts cc ON p.contact_id = cc.id
      WHERE i.id = ?
    `).get(result.lastInsertRowid);

    invoice.items = [{ description: description || 'Manual invoice', hours: 0, rate: 0, amount: parseFloat(total_amount) }];

    res.json(invoice);
  } catch (err) {
    console.error('Manual invoice error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── PAYMENTS & BALANCES ─────────────────────────────────────────────────────

// Record a payment on an invoice
app.post('/api/invoices/:id/payments', auth, adminOnly, lockClosedYear.paymentDate, (req, res) => {
  const { amount, payment_date, payment_method, reference_number, notes } = req.body;
  const db = getDb();

  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  if (invoice.status === 'voided') return res.status(400).json({ error: 'Cannot add payment to voided invoice' });

  // Add the payment
  db.prepare('INSERT INTO payments (invoice_id, amount, payment_date, payment_method, reference_number, notes) VALUES (?, ?, ?, ?, ?, ?)')
    .run(req.params.id, amount, payment_date, payment_method || null, reference_number || null, notes || null);

  // Update invoice amount_paid and status
  const newAmountPaid = (invoice.amount_paid || 0) + amount;
  let newStatus = 'partial';
  let paidDate = null;

  if (newAmountPaid >= invoice.total_amount) {
    newStatus = 'paid';
    paidDate = payment_date;
  } else if (newAmountPaid <= 0) {
    newStatus = 'unpaid';
  }

  db.prepare('UPDATE invoices SET amount_paid = ?, status = ?, paid_date = ? WHERE id = ?')
    .run(newAmountPaid, newStatus, paidDate, req.params.id);

  res.json({ success: true, amount_paid: newAmountPaid, status: newStatus });
});

// Get payments for an invoice
app.get('/api/invoices/:id/payments', auth, adminOnly, (req, res) => {
  const db = getDb();
  const payments = db.prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY payment_date DESC').all(req.params.id);
  res.json(payments);
});

// Delete a payment
app.delete('/api/payments/:id', auth, adminOnly, lockClosedYear.customerPayment, (req, res) => {
  const db = getDb();
  const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!payment) return res.status(404).json({ error: 'Payment not found' });

  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(payment.invoice_id);

  // Delete the payment
  db.prepare('DELETE FROM payments WHERE id = ?').run(req.params.id);

  // Recalculate invoice amount_paid
  const totalPayments = db.prepare('SELECT COALESCE(SUM(amount), 0) as total FROM payments WHERE invoice_id = ?').get(payment.invoice_id);
  const newAmountPaid = totalPayments.total;

  let newStatus = 'unpaid';
  let paidDate = null;
  if (newAmountPaid >= invoice.total_amount) {
    newStatus = 'paid';
    // Get the latest payment date
    const lastPayment = db.prepare('SELECT payment_date FROM payments WHERE invoice_id = ? ORDER BY payment_date DESC LIMIT 1').get(payment.invoice_id);
    paidDate = lastPayment?.payment_date || null;
  } else if (newAmountPaid > 0) {
    newStatus = 'partial';
  }

  db.prepare('UPDATE invoices SET amount_paid = ?, status = ?, paid_date = ? WHERE id = ?')
    .run(newAmountPaid, newStatus, paidDate, payment.invoice_id);

  res.json({ success: true });
});

// Batch payment - record payment on multiple invoices at once
app.post('/api/invoices/batch-payment', auth, adminOnly, lockClosedYear.paymentDate, (req, res) => {
  const { invoice_ids, payment_date, payment_method, reference_number, notes, payment_amounts } = req.body;
  if (!invoice_ids || !Array.isArray(invoice_ids) || invoice_ids.length === 0) {
    return res.status(400).json({ error: 'No invoices selected' });
  }

  const db = getDb();
  const results = [];
  const errors = [];

  const batchRun = db.transaction(() => {
    for (const invoiceId of invoice_ids) {
      const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
      if (!invoice) {
        errors.push({ id: invoiceId, error: 'Invoice not found' });
        continue;
      }
      if (invoice.status === 'voided') {
        errors.push({ id: invoiceId, invoice_number: invoice.invoice_number, error: 'Invoice is voided' });
        continue;
      }

      const balance = (invoice.total_amount || 0) - (invoice.amount_paid || 0);
      if (balance <= 0) {
        errors.push({ id: invoiceId, invoice_number: invoice.invoice_number, error: 'Already paid in full' });
        continue;
      }

      const paymentAmount = (payment_amounts && payment_amounts[invoiceId] != null)
        ? Math.min(payment_amounts[invoiceId], balance)
        : balance;

      db.prepare('INSERT INTO payments (invoice_id, amount, payment_date, payment_method, reference_number, notes) VALUES (?, ?, ?, ?, ?, ?)')
        .run(invoiceId, paymentAmount, payment_date, payment_method || null, reference_number || null, notes || null);

      const newAmountPaid = (invoice.amount_paid || 0) + paymentAmount;
      const fullyPaid = newAmountPaid >= invoice.total_amount - 0.01;
      db.prepare('UPDATE invoices SET amount_paid = ?, status = ?, paid_date = ? WHERE id = ?')
        .run(newAmountPaid, fullyPaid ? 'paid' : 'partial', payment_date, invoiceId);

      results.push({
        id: invoiceId,
        invoice_number: invoice.invoice_number,
        amount: paymentAmount,
        status: fullyPaid ? 'paid' : 'partial',
      });
    }
  });

  batchRun();

  res.json({ success: true, paid: results, errors });
});

// Import payment advice (xlsx) - parse and match invoices
const adviceUpload = multer({ dest: require('os').tmpdir(), limits: { fileSize: 10 * 1024 * 1024 } });
app.post('/api/invoices/import-payment-advice', auth, adminOnly, adviceUpload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  try {
    const workbook = XLSX.readFile(req.file.path);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 });

    const isStellantis = rows.length > 0 && String(rows[0][0] || '').includes('Vendor Payment Details');

    const db = getDb();
    let matches = [];
    let unmatched = [];
    let paymentInfo = {};

    if (isStellantis) {
      ({ matches, unmatched, paymentInfo } = parseStellantisPaymentAdvice(rows, db));
    } else {
      ({ matches, unmatched } = parseMercedesPaymentAdvice(rows, db));
    }

    require('fs').unlinkSync(req.file.path);
    res.json({ matches, unmatched, paymentInfo, source: isStellantis ? 'stellantis' : 'mercedes' });
  } catch (err) {
    console.error('Error parsing payment advice:', err);
    res.status(500).json({ error: 'Failed to parse file: ' + err.message });
  }
});

function parseMercedesPaymentAdvice(rows, db) {
  let headerIdx = -1;
  for (let i = 0; i < Math.min(5, rows.length); i++) {
    if (rows[i] && rows[i].some(cell => String(cell || '').toLowerCase().includes('document'))) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) throw new Error('Could not find header row in file');

  const headers = rows[headerIdx].map(h => String(h || '').toLowerCase().trim());
  const invoiceNumCol = headers.findIndex(h => h.includes('your document'));
  const amountCol = headers.findIndex(h => h === 'amount');
  const dateCol = headers.findIndex(h => h.includes('document date'));
  const refCol = headers.findIndex(h => h.includes('our document'));

  if (invoiceNumCol === -1 || amountCol === -1) {
    throw new Error('Could not find required columns (Your Document No., Amount)');
  }

  const grouped = {};
  const docTypeCol = headers.findIndex(h => h.includes('document type'));
  const deductionCol = headers.findIndex(h => h.includes('deduction'));

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || !row[invoiceNumCol]) continue;

    const invoiceNum = String(row[invoiceNumCol]).trim();
    if (!invoiceNum || invoiceNum.toLowerCase() === 'total amount') continue;

    let amount = row[amountCol];
    if (typeof amount === 'string') {
      amount = amount.replace(/\./g, '').replace(',', '.').replace(/[^\d.\-]/g, '');
      amount = parseFloat(amount);
    }
    amount = amount || 0;

    let deduction = 0;
    if (deductionCol !== -1 && row[deductionCol]) {
      let ded = row[deductionCol];
      if (typeof ded === 'string') {
        ded = ded.replace(/\./g, '').replace(',', '.').replace(/[^\d.\-]/g, '');
        ded = parseFloat(ded);
      }
      deduction = ded || 0;
    }

    let paymentDate = null;
    if (dateCol !== -1 && row[dateCol]) {
      const d = row[dateCol];
      if (d instanceof Date) {
        paymentDate = d.toISOString().split('T')[0];
      } else if (typeof d === 'number') {
        const excelDate = XLSX.SSF.parse_date_code(d);
        paymentDate = `${excelDate.y}-${String(excelDate.m).padStart(2, '0')}-${String(excelDate.d).padStart(2, '0')}`;
      } else {
        const parsed = new Date(String(d));
        if (!isNaN(parsed)) paymentDate = parsed.toISOString().split('T')[0];
      }
    }

    const reference = refCol !== -1 && row[refCol] ? String(row[refCol]).trim() : null;
    const docType = docTypeCol !== -1 && row[docTypeCol] ? String(row[docTypeCol]).trim() : null;

    if (!grouped[invoiceNum]) {
      grouped[invoiceNum] = { netAmount: 0, paymentDate, references: [], deductions: [], docTypes: [] };
    }
    grouped[invoiceNum].netAmount += amount;
    if (deduction !== 0) grouped[invoiceNum].netAmount += deduction;
    if (reference) grouped[invoiceNum].references.push(reference);
    if (docType && docType !== '31') grouped[invoiceNum].deductions.push({ docType, amount, deduction, reference });
    if (docType) grouped[invoiceNum].docTypes.push(docType);
    if (paymentDate) grouped[invoiceNum].paymentDate = paymentDate;
  }

  const matches = [];
  const unmatched = [];

  for (const [invoiceNum, group] of Object.entries(grouped)) {
    const adviceAmount = Math.abs(group.netAmount);

    const invoice = db.prepare("SELECT i.*, p.name as project_name, c.name as customer_name FROM invoices i JOIN projects p ON p.id = i.project_id JOIN customers c ON c.id = p.customer_id WHERE i.invoice_number = ?").get(invoiceNum);

    if (invoice) {
      const balance = (invoice.total_amount || 0) - (invoice.amount_paid || 0);
      const isPartial = adviceAmount > 0 && adviceAmount < balance - 0.01;
      const hasDeductions = group.deductions.length > 0;
      matches.push({
        invoice_id: invoice.id,
        invoice_number: invoice.invoice_number,
        project_name: invoice.project_name,
        customer_name: invoice.customer_name,
        invoice_amount: invoice.total_amount,
        amount_paid_already: invoice.amount_paid || 0,
        balance_due: balance,
        advice_amount: adviceAmount,
        payment_date: group.paymentDate,
        reference: group.references.join(', ') || null,
        status: invoice.status,
        already_paid: invoice.status === 'paid',
        is_partial: isPartial,
        has_deductions: hasDeductions,
        deduction_details: hasDeductions ? group.deductions : undefined,
      });
    } else {
      unmatched.push({ invoice_number: invoiceNum, amount: adviceAmount, payment_date: group.paymentDate, reference: group.references.join(', ') || null });
    }
  }

  return { matches, unmatched };
}

function parseStellantisPaymentAdvice(rows, db) {
  let paymentDocNumber = '';
  let totalAmountPaid = 0;
  let valueDateStr = null;

  for (let i = 0; i < Math.min(7, rows.length); i++) {
    const label = String(rows[i][0] || '').trim();
    const val = rows[i][1];
    if (label.includes('Payment Doc')) paymentDocNumber = String(val || '');
    if (label.includes('Amount Paid')) totalAmountPaid = parseFloat(val) || 0;
    if (label.includes('Value Date')) {
      if (typeof val === 'number') {
        const d = XLSX.SSF.parse_date_code(val);
        valueDateStr = `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
      } else if (val) {
        const parsed = new Date(String(val));
        if (!isNaN(parsed)) valueDateStr = parsed.toISOString().split('T')[0];
      }
    }
  }

  let headerIdx = -1;
  for (let i = 0; i < Math.min(10, rows.length); i++) {
    if (rows[i] && rows[i][0] && String(rows[i][0]).toUpperCase() === 'REFERENCE') {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) throw new Error('Could not find REFERENCE header row in Stellantis file');

  const headers = rows[headerIdx].map(h => String(h || '').toUpperCase().trim());
  const refCol = headers.indexOf('REFERENCE');
  const netAmtCol = headers.indexOf('NETAMT');
  const poCol = headers.indexOf('PO');
  const plantCol = headers.indexOf('PLANT');

  if (refCol === -1 || netAmtCol === -1) {
    throw new Error('Could not find required columns (REFERENCE, NETAMT)');
  }

  const invoiceGroups = {};
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row || row[refCol] == null) continue;

    const invoiceNum = String(row[refCol]).trim();
    if (!invoiceNum) continue;

    const netAmt = Math.abs(parseFloat(row[netAmtCol]) || 0);
    const po = poCol !== -1 && row[poCol] ? String(row[poCol]).trim() : '';
    const plant = plantCol !== -1 && row[plantCol] ? String(row[plantCol]).trim() : '';

    if (!invoiceGroups[invoiceNum]) {
      invoiceGroups[invoiceNum] = { totalAmount: netAmt, pos: new Set(), plants: new Set() };
    }
    if (po) invoiceGroups[invoiceNum].pos.add(po);
    if (plant) invoiceGroups[invoiceNum].plants.add(plant);
  }

  const matches = [];
  const unmatched = [];

  for (const [invoiceNum, group] of Object.entries(invoiceGroups)) {
    const invoice = db.prepare("SELECT i.*, p.name as project_name, c.name as customer_name FROM invoices i JOIN projects p ON p.id = i.project_id JOIN customers c ON c.id = p.customer_id WHERE i.invoice_number = ?").get(invoiceNum);

    if (invoice) {
      const balance = (invoice.total_amount || 0) - (invoice.amount_paid || 0);
      matches.push({
        invoice_id: invoice.id,
        invoice_number: invoice.invoice_number,
        project_name: invoice.project_name,
        customer_name: invoice.customer_name,
        invoice_amount: invoice.total_amount,
        amount_paid_already: invoice.amount_paid || 0,
        balance_due: balance,
        advice_amount: group.totalAmount,
        payment_date: valueDateStr,
        reference: paymentDocNumber,
        po_numbers: [...group.pos].join(', '),
        plant_codes: [...group.plants].join(', '),
        status: invoice.status,
        already_paid: invoice.status === 'paid',
      });
    } else {
      unmatched.push({
        invoice_number: invoiceNum,
        amount: group.totalAmount,
        payment_date: valueDateStr,
        reference: paymentDocNumber,
        po_numbers: [...group.pos].join(', '),
        plant_codes: [...group.plants].join(', '),
      });
    }
  }

  return {
    matches,
    unmatched,
    paymentInfo: {
      document_number: paymentDocNumber,
      total_amount: totalAmountPaid,
      value_date: valueDateStr,
      source: 'Stellantis/FCA',
    },
  };
}

// Void an invoice
app.put('/api/invoices/:id/void', auth, adminOnly, lockClosedYear.invoice, (req, res) => {
  const db = getDb();
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  const today = new Date().toISOString().split('T')[0];
  const voidReason = (req.body && req.body.reason) ? req.body.reason.trim() : null;
  db.prepare('UPDATE invoices SET status = ?, voided_date = ?, void_reason = ? WHERE id = ?').run('voided', today, voidReason, req.params.id);

  // Un-stamp timesheet entries, timesheets and vendor PO payments so they can be re-invoiced
  db.prepare('UPDATE timesheet_entries SET invoice_id = NULL WHERE invoice_id = ?').run(req.params.id);
  db.prepare('UPDATE timesheets SET invoice_id = NULL WHERE invoice_id = ?').run(req.params.id);
  vendorBilling.releaseVendorPayments(db, req.params.id);

  res.json({ success: true });
});

// Unvoid an invoice (restore to previous state)
app.put('/api/invoices/:id/unvoid', auth, adminOnly, lockClosedYear.invoice, (req, res) => {
  const db = getDb();
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  if (invoice.status !== 'voided') return res.status(400).json({ error: 'Invoice is not voided' });

  try {
    poLineBilling.assertInvoiceRestorable(db, invoice.id);
  } catch (err) {
    return sendPoLineError(res, err);
  }

  // Determine status based on payments
  let newStatus = 'unpaid';
  if (invoice.amount_paid >= invoice.total_amount) {
    newStatus = 'paid';
  } else if (invoice.amount_paid > 0) {
    newStatus = 'partial';
  }

  db.prepare('UPDATE invoices SET status = ?, voided_date = NULL, void_reason = NULL WHERE id = ?').run(newStatus, req.params.id);
  res.json({ success: true });
});

// Mark invoice as received (customer acknowledged receipt)
app.put('/api/invoices/:id/received', auth, adminOnly, (req, res) => {
  const db = getDb();
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  db.prepare('UPDATE invoices SET received_at = CURRENT_TIMESTAMP WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// Clear received status from invoice
app.put('/api/invoices/:id/unreceived', auth, adminOnly, (req, res) => {
  const db = getDb();
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  db.prepare('UPDATE invoices SET received_at = NULL WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// Lookup invoice by number — used by email filing script
app.get('/api/invoices/by-number/:invoiceNumber', auth, adminOnly, (req, res) => {
  const db = getDb();
  const invoice = db.prepare(`
    SELECT i.id, i.invoice_number, i.received_at, i.project_id,
           p.name as project_name, p.customer_id,
           c.name as customer_name,
           c.outlook_invoice_sent_folder,
           c.outlook_invoice_received_folder
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE i.invoice_number = ?
  `).get(req.params.invoiceNumber);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  res.json(invoice);
});

// Edit invoice details (amount, hours, notes)
app.put('/api/invoices/:id', auth, adminOnly, lockClosedYear.invoiceAmounts, (req, res) => {
  const db = getDb();
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  const { total_amount, total_hours, notes, print_notes } = req.body;
  const updates = [];
  const params = [];

  if (total_amount !== undefined) { updates.push('total_amount = ?'); params.push(total_amount); }
  if (total_hours !== undefined) { updates.push('total_hours = ?'); params.push(total_hours); }
  if (notes !== undefined) { updates.push('notes = ?'); params.push(notes); }
  if (print_notes !== undefined) { updates.push('print_notes = ?'); params.push(String(print_notes).trim() || null); }

  if (updates.length === 0) return res.status(400).json({ error: 'Nothing to update' });

  params.push(req.params.id);
  db.prepare(`UPDATE invoices SET ${updates.join(', ')} WHERE id = ?`).run(...params);

  if (total_amount !== undefined && invoice.status === 'paid' && total_amount !== invoice.total_amount) {
    db.prepare('UPDATE invoices SET amount_paid = ? WHERE id = ?').run(total_amount, req.params.id);
  }

  res.json({ success: true });
});

// Email an invoice with PDF attachment
// Who the Email button will send this invoice to, shown before sending
app.get('/api/invoices/:id/email-recipients', auth, adminOnly, (req, res) => {
  const db = getDb();
  const invoice = invoicePdf.getInvoiceForEmail(db, req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  try {
    const { to, cc, missingApEmail, projectCc } = invoiceRecipients.buildInvoiceRecipients(invoice, loadSettings(db));
    res.json({ to, cc, missing_ap_email: missingApEmail, project_cc: projectCc });
  } catch (error) {
    if (error instanceof invoiceRecipients.InvoiceRecipientsError) return res.status(400).json({ error: error.message });
    throw error;
  }
});

app.post('/api/invoices/:id/email', auth, adminOnly, async (req, res) => {
  const db = getDb();

  // Get invoice with all related info
  const invoice = invoicePdf.getInvoiceForEmail(db, req.params.id);

  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  // Get email settings
  const settings = {};
  const rows = db.prepare("SELECT key, value FROM settings").all();
  for (const row of rows) {
    settings[row.key] = row.value;
  }

  if (!settings.smtp_email || !settings.smtp_password) {
    return res.status(400).json({ error: 'Email not configured. Set up SMTP in Settings.' });
  }

  let recipients;
  try {
    recipients = invoiceRecipients.buildInvoiceRecipients(invoice, settings, (req.body || {}).extra_cc);
  } catch (error) {
    if (error instanceof invoiceRecipients.InvoiceRecipientsError) return res.status(400).json({ error: error.message });
    throw error;
  }
  const { to: recipientEmail, cc: ccList, missingApEmail } = recipients;

  const { html: pdfHtml, dueDateStr, formatCurrency, filename: pdfFilename } = invoicePdf.buildInvoicePdf(db, invoice, settings);

  try {
    const browser = await invoicePdf.launchPdfBrowser();
    let pdfBuffer;
    try {
      pdfBuffer = await invoicePdf.renderPdf(browser, pdfHtml);
    } finally {
      await browser.close();
    }

    // Send email with PDF attachment
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: settings.smtp_email, pass: settings.smtp_password },
    });

    const emailBody = `
      <div style="font-family: Arial, sans-serif; max-width: 600px;">
        <p>Please find attached Invoice #${invoice.invoice_number} for ${invoice.project_name}.</p>
        <p><strong>Invoice Summary:</strong></p>
        <ul>
          <li>Invoice #: ${invoice.invoice_number}</li>
          <li>Amount: ${formatCurrency(invoice.total_amount)}</li>
          <li>Due Date: ${dueDateStr}</li>
          <li>Payment Terms: ${invoice.payment_terms || 'Net 30'}</li>
        </ul>
        <p>If you have any questions, please contact us at ${settings.company_email || settings.smtp_email}.</p>
        <p>Thank you for your business!</p>
        <p style="color: #666; font-size: 12px;">${settings.company_name || 'UTech TimeTracker'}</p>
      </div>
    `;

    await transporter.sendMail({
      from: settings.smtp_email,
      to: recipientEmail,
      cc: ccList.length > 0 ? ccList.join(', ') : undefined,
      subject: `Invoice #${invoice.invoice_number} from ${settings.company_name || 'UTech TimeTracker'} - ${invoice.project_name}`,
      html: emailBody,
      attachments: [{
        filename: pdfFilename,
        content: pdfBuffer,
        contentType: 'application/pdf'
      }]
    });

    // Record that the invoice was emailed
    db.prepare('UPDATE invoices SET emailed_at = ? WHERE id = ?').run(new Date().toISOString(), req.params.id);

    const warning = missingApEmail ? ' (WARNING: No AP email — sent to contact instead)' : '';
    res.json({ success: true, message: `Invoice emailed to ${recipientEmail}` + (ccList.length > 0 ? ` (CC: ${ccList.join(', ')})` : '') + warning });
  } catch (err) {
    console.error('Failed to send invoice email:', err);
    res.status(500).json({ error: 'Failed to send email: ' + err.message });
  }
});

// Email a courtesy copy of an invoice to whoever the admin names. Leaves the
// invoice's official "Emailed" status alone and never copies the customer.
app.post('/api/invoices/:id/email-copy', auth, adminOnly, async (req, res) => {
  const db = getDb();
  const invoice = invoicePdf.getInvoiceForEmail(db, req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  const settings = loadSettings(db);
  if (!settings.smtp_email || !settings.smtp_password) {
    return res.status(400).json({ error: 'Email not configured. Set up SMTP in Settings.' });
  }

  let recipients;
  try {
    recipients = remittanceEmail.validateRecipients(req.body || {});
  } catch (error) {
    if (error instanceof remittanceEmail.RemittanceEmailError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
  const { toList, ccList, note } = recipients;

  try {
    const { html: pdfHtml, dueDateStr, formatCurrency, filename } = invoicePdf.buildInvoicePdf(db, invoice, settings);
    const browser = await invoicePdf.launchPdfBrowser();
    let pdf;
    try {
      pdf = await invoicePdf.renderPdf(browser, pdfHtml);
    } finally {
      await browser.close();
    }
    const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user: settings.smtp_email, pass: settings.smtp_password } });
    await transporter.sendMail({
      from: settings.smtp_email,
      to: toList.join(', '),
      cc: ccList.length > 0 ? ccList.join(', ') : undefined,
      subject: invoiceCopyEmail.buildCopySubject({ invoice, settings }),
      html: invoiceCopyEmail.buildCopyEmailHtml({ invoice, settings, note, dueDateStr, formatCurrency }),
      attachments: [{ filename, content: pdf, contentType: 'application/pdf' }],
    });
    invoiceCopyEmail.recordCopySent(db, invoice.id, toList.join(', '));
    const copied = ccList.length ? ` (CC: ${ccList.join(', ')})` : '';
    res.json({ success: true, message: `Copy of Invoice #${invoice.invoice_number} emailed to ${toList.join(', ')}${copied}` });
  } catch (err) {
    console.error('Failed to email invoice copy:', err);
    res.status(500).json({ error: 'Failed to send email: ' + err.message });
  }
});

// Get outstanding balances summary
app.get('/api/balances', auth, adminOnly, (req, res) => {
  const db = getDb();

  // Total outstanding
  const totalOutstanding = db.prepare(`
    SELECT COALESCE(SUM(total_amount - amount_paid), 0) as total
    FROM invoices WHERE status IN ('unpaid', 'partial')
  `).get();

  // By customer
  const byCustomer = db.prepare(`
    SELECT c.id, c.name,
           COUNT(i.id) as invoice_count,
           COALESCE(SUM(i.total_amount), 0) as total_invoiced,
           COALESCE(SUM(i.amount_paid), 0) as total_paid,
           COALESCE(SUM(i.total_amount - i.amount_paid), 0) as outstanding
    FROM customers c
    LEFT JOIN projects p ON p.customer_id = c.id
    LEFT JOIN invoices i ON i.project_id = p.id AND i.status IN ('unpaid', 'partial')
    GROUP BY c.id
    HAVING outstanding > 0
    ORDER BY outstanding DESC
  `).all();

  // By project
  const byProject = db.prepare(`
    SELECT p.id, p.name as project_name, c.name as customer_name,
           COUNT(i.id) as invoice_count,
           COALESCE(SUM(i.total_amount), 0) as total_invoiced,
           COALESCE(SUM(i.amount_paid), 0) as total_paid,
           COALESCE(SUM(i.total_amount - i.amount_paid), 0) as outstanding
    FROM projects p
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN invoices i ON i.project_id = p.id AND i.status IN ('unpaid', 'partial')
    GROUP BY p.id
    HAVING outstanding > 0
    ORDER BY outstanding DESC
  `).all();

  res.json({
    total_outstanding: totalOutstanding.total,
    by_customer: byCustomer,
    by_project: byProject
  });
});

// ─── EDI 810 GENERATOR ────────────────────────────────────────────────────────

app.get('/api/invoices/:id/edi-810', auth, adminOnly, (req, res) => {
  try {
    const db = getDb();
    const invoice = db.prepare(`
      SELECT i.*, p.name as project_name, p.po_number, p.location, p.project_type,
             p.total_cost, p.edi_uom, p.edi_plant_code, p.edi_po_quantity, p.edi_unit_price, p.unit_price,
             c.name as customer_name, c.supplier_number
      FROM invoices i
      JOIN projects p ON p.id = i.project_id
      JOIN customers c ON c.id = p.customer_id
      WHERE i.id = ?
    `).get(req.params.id);

    if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
    if (!invoice.supplier_number) {
      return res.status(400).json({ error: 'Customer has no supplier number configured. Set it in Customer settings.' });
    }
    if (!invoice.po_number) {
      return res.status(400).json({ error: 'Project has no PO number. Set it in Project settings.' });
    }

    const settings = {};
    const rows = db.prepare("SELECT key, value FROM settings").all();
    for (const row of rows) settings[row.key] = row.value;

    const isFixedPrice = invoice.project_type === 'fixed_price';
    const isFixedMonthly = invoice.project_type === 'fixed_monthly';

    // Get line items from stamped timesheet entries
    const timesheets = db.prepare(`
      SELECT DISTINCT ts.*, u.name as engineer_name, ep.bill_rate, ep.monthly_bill, ep.total_payment
      FROM timesheets ts
      JOIN users u ON u.id = ts.user_id
      LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
      LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
      WHERE ts.project_id = ?
      AND (
        (te.invoice_id = ?)
        OR (ts.invoice_id = ?)
      )
      ORDER BY u.name, ts.week_ending
    `).all(invoice.project_id, req.params.id, req.params.id);

    // Build line items
    const lineItems = [];
    let totalEngineerPayments = 0;
    let totalEngineerAmountClaimed = 0;

    if (isFixedPrice) {
      const engineerTotals = db.prepare('SELECT SUM(total_payment) as total FROM engineer_projects WHERE project_id = ?').get(invoice.project_id);
      totalEngineerPayments = engineerTotals?.total || 0;
    }

    for (const ts of timesheets) {
      if (isFixedPrice) {
        let engineerAmt = ts.amount || 0;
        if ((engineerAmt === 0 || engineerAmt === null) && ts.percentage && ts.total_payment) {
          engineerAmt = (ts.percentage / 100) * ts.total_payment;
        }
        totalEngineerAmountClaimed += engineerAmt;
        if (engineerAmt > 0 || ts.percentage > 0) {
          lineItems.push({ engineer: ts.engineer_name, user_id: ts.user_id, amount: engineerAmt, is_fixed_price: true });
        }
      } else if (isFixedMonthly) {
        const entries = db.prepare('SELECT * FROM timesheet_entries WHERE timesheet_id = ? AND invoice_id = ?')
          .all(ts.id, req.params.id);
        const hrs = entries.reduce((s, e) => s + (e.hours || 0), 0);
        if (hrs > 0) {
          const existing = lineItems.find(li => li.engineer === ts.engineer_name);
          if (existing) {
            existing.hours += hrs;
          } else {
            lineItems.push({ engineer: ts.engineer_name, user_id: ts.user_id, hours: hrs, rate: ts.monthly_bill || 0, amount: ts.monthly_bill || 0 });
          }
        }
      } else {
        const entries = db.prepare('SELECT * FROM timesheet_entries WHERE timesheet_id = ? AND invoice_id = ?')
          .all(ts.id, req.params.id);
        const hrs = entries.reduce((s, e) => s + (e.hours || 0), 0);
        if (hrs > 0) {
          lineItems.push({ engineer: ts.engineer_name, user_id: ts.user_id, hours: hrs, rate: ts.bill_rate, amount: hrs * (ts.bill_rate || 0) });
        }
      }
    }

    // For fixed price, recalculate amounts based on project total cost
    if (isFixedPrice && totalEngineerPayments > 0) {
      const percentageClaimed = totalEngineerAmountClaimed / totalEngineerPayments;
      const customerTotal = percentageClaimed * (invoice.total_cost || 0);
      lineItems.forEach(item => {
        if (item.is_fixed_price) {
          const portion = item.amount / totalEngineerAmountClaimed;
          item.amount = portion * customerTotal;
        }
      });
    }

    if (isFixedPrice) {
      const vendorItems = vendorBilling.buildVendorLineItems(
        vendorBilling.getInvoiceVendorPayments(db, req.params.id), invoice.total_cost
      );
      lineItems.push(...vendorItems.map(item => ({ engineer: '', amount: item.amount, is_fixed_price: true })));
    }

    // Piece rate has no timesheet entries; its units (per PO line when the PO has lines) come from the invoice
    if (invoice.project_type === 'piece_rate') {
      lineItems.push(...poLineBilling.getPieceRateInvoiceItems(db, req.params.id, invoice.unit_price).items);
    }

    const adjustments = db.prepare('SELECT * FROM invoice_adjustments WHERE invoice_id = ? ORDER BY id').all(req.params.id);
    adjustments.forEach(adj => {
      lineItems.push({ description: adj.description, hours: adj.hours || 0, rate: adj.rate || 0, amount: adj.amount, is_adjustment: true });
    });

    // Check for multi-line PO: enrich line items with per-line EDI overrides
    const poLines = db.prepare(
      'SELECT * FROM customer_po_lines WHERE project_id = ? ORDER BY line_number'
    ).all(invoice.project_id);

    if (poLines.length > 0) {
      for (const item of lineItems) {
        if (item.is_adjustment || item.is_po_line) continue;
        const matchedLine = item.user_id
          ? poLines.find(pl => pl.engineer_id === item.user_id)
          : poLines.find(pl => {
              if (!pl.engineer_id) return false;
              const eng = db.prepare('SELECT name FROM users WHERE id = ?').get(pl.engineer_id);
              return eng && eng.name === item.engineer;
            });
        if (matchedLine) {
          item.edi_uom = matchedLine.edi_uom;
          item.edi_po_quantity = matchedLine.edi_po_quantity;
          item.edi_unit_price = matchedLine.edi_unit_price;
          item.po_line_number = matchedLine.line_number;
        }
      }
    }

    // Generate the EDI 810 content
    const ediContent = generateEdi810({
      invoice,
      lineItems,
      supplierCode: invoice.supplier_number,
      plantCode: invoice.edi_plant_code || '',
      poNumber: invoice.po_number,
      companyName: settings.company_name || 'U-Tech Consulting',
      ediUom: invoice.edi_uom || '',
      poQuantity: invoice.edi_po_quantity || 0,
      poUnitPrice: invoice.edi_unit_price || 0,
    });

    // Set filename per EMTS requirements (no spaces, no dashes, unique)
    const dateStamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const filename = `810_${invoice.supplier_number}_${invoice.invoice_number}_${dateStamp}.edi`;

    res.setHeader('Content-Type', 'application/edi-x12');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(ediContent);
  } catch (err) {
    console.error('EDI 810 generation error:', err);
    res.status(500).json({ error: err.message });
  }
});

const STELLANTIS_PLANT_NAMES = {
  '4001': 'CG CHRYSLER MANUFACTURING',
  '4012': 'JEFFERSON NORTH ASSEMBLY',
  '4025': 'STERLING HEIGHTS ASSEMBLY',
  '2452': 'WARREN TRUCK ASSEMBLY',
  '2459': 'TOLEDO SUPPLIER PARK',
  '2462': 'TOLEDO ASSEMBLY NORTH',
  '2470': 'MACK DETROIT ASSEMBLY',
  '9103': 'WINDSOR ASSEMBLY',
  '8409': 'Stellantis Adv Mfg - Mexico',
};

function generateEdi810({ invoice, lineItems, supplierCode, plantCode, poNumber, companyName, ediUom, poQuantity, poUnitPrice }) {
  const SEG_TERM = '\x1C';
  const ELEM_SEP = '~';
  poNumber = poNumber.replace(/^PO\s*/i, '').trim();

  const invoiceDateRaw = invoice.created_at
    ? invoice.created_at.slice(0, 10).replace(/-/g, '')
    : new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const invoiceDate = invoiceDateRaw.slice(2);
  const invoiceNumber = invoice.invoice_number.slice(0, 15);
  const controlNumber = String(invoice.id).padStart(9, '0');
  const gsControlNumber = String(invoice.id).padStart(4, '0');

  const segments = [];

  // ISA - Interchange Control Header
  const isaSenderId = supplierCode.padEnd(15, ' ');
  const isaReceiverId = '04012'.padEnd(15, ' ');
  const now = new Date();
  const isaDate = `${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const isaTime = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
  segments.push(`ISA${ELEM_SEP}00${ELEM_SEP}          ${ELEM_SEP}00${ELEM_SEP}          ${ELEM_SEP}ZZ${ELEM_SEP}${isaSenderId}${ELEM_SEP}ZZ${ELEM_SEP}${isaReceiverId}${ELEM_SEP}${isaDate}${ELEM_SEP}${isaTime}${ELEM_SEP}U${ELEM_SEP}00204${ELEM_SEP}${controlNumber}${ELEM_SEP}0${ELEM_SEP}P${ELEM_SEP}<${SEG_TERM}`);

  // GS - Functional Group Header
  segments.push(`GS${ELEM_SEP}IN${ELEM_SEP}${supplierCode}${ELEM_SEP}04012${ELEM_SEP}${invoiceDate}${ELEM_SEP}${isaTime}${ELEM_SEP}${gsControlNumber}${ELEM_SEP}X${ELEM_SEP}002040${SEG_TERM}`);

  // ST - Transaction Set Header
  segments.push(`ST${ELEM_SEP}810${ELEM_SEP}0001${SEG_TERM}`);

  // BIG - Beginning Segment for Invoice
  segments.push(`BIG${ELEM_SEP}${invoiceDate}${ELEM_SEP}${invoiceNumber}${ELEM_SEP}${ELEM_SEP}${ELEM_SEP}${ELEM_SEP}${ELEM_SEP}DI${SEG_TERM}`);

  // CUR - Currency
  segments.push(`CUR${ELEM_SEP}SE${ELEM_SEP}USD${SEG_TERM}`);

  // N1 - Supplier Name (SU)
  segments.push(`N1${ELEM_SEP}SU${ELEM_SEP}${companyName.slice(0, 35)}${ELEM_SEP}92${ELEM_SEP}${supplierCode}${SEG_TERM}`);

  // N1 - Ship To (ST) - Plant
  if (plantCode) {
    const paddedPlantCode = plantCode.padStart(5, '0');
    const plantName = STELLANTIS_PLANT_NAMES[plantCode] || STELLANTIS_PLANT_NAMES[paddedPlantCode] || '';
    segments.push(`N1${ELEM_SEP}ST${ELEM_SEP}${plantName}${ELEM_SEP}92${ELEM_SEP}${paddedPlantCode}${SEG_TERM}`);
  }

  // DTM - Date/Time Reference (invoice period)
  if (invoice.period_start) {
    const dtmStart = invoice.period_start.replace(/-/g, '').slice(2);
    segments.push(`DTM${ELEM_SEP}092${ELEM_SEP}${dtmStart}${SEG_TERM}`);
  }
  if (invoice.period_end) {
    const dtmEnd = invoice.period_end.replace(/-/g, '').slice(2);
    segments.push(`DTM${ELEM_SEP}093${ELEM_SEP}${dtmEnd}${SEG_TERM}`);
  }

  // For LO (Lot) and PCE (Piece) UOM, consolidate all line items into a single line so a 1-unit PO
  // isn't claimed once per engineer/timesheet. Skip when items have per-line EDI overrides (multi-line PO)
  const hasPerLineEdi = lineItems.some(li => li.edi_uom);
  const consolidatesToOneLine = ediUom === 'LO' || ediUom === 'PCE';
  const consolidatedItems = (!hasPerLineEdi && consolidatesToOneLine) && lineItems.length > 1
    ? [{
        engineer: lineItems[0].engineer,
        hours: lineItems.reduce((s, li) => s + (li.hours || 0), 0),
        rate: lineItems[0].rate,
        amount: lineItems.reduce((s, li) => s + (li.amount || 0), 0)
      }]
    : lineItems;

  // IT1 - Line Items
  let lineCount = 0;
  let totalCents = 0;

  for (const item of consolidatedItems) {
    lineCount++;
    const amount = Math.round((item.amount || 0) * 100);
    totalCents += amount;

    let quantity, unitPrice, uom;

    const itemEdiUom = item.edi_uom || ediUom;
    const itemPoQuantity = item.edi_po_quantity || poQuantity;
    const itemPoUnitPrice = item.edi_unit_price || poUnitPrice;

    if (item.is_po_line) {
      // Billed against a specific PO line: units at the PO line's unit price
      uom = itemEdiUom === 'MON' ? 'MO' : (itemEdiUom || 'EA');
      quantity = Number.isInteger(item.units) ? String(item.units) : (item.units || 0).toFixed(3);
      unitPrice = (item.unit_price || 0).toFixed(2);
    } else if (itemEdiUom) {
      const normalizedUom = itemEdiUom === 'MON' ? 'MO' : itemEdiUom;
      uom = normalizedUom;
      switch (itemEdiUom) {
        case 'MON':
        case 'MO':
          quantity = '1';
          unitPrice = item.amount ? item.amount.toFixed(2) : '0.00';
          break;
        case 'HR':
          quantity = item.hours ? item.hours.toFixed(2) : '1';
          unitPrice = item.rate ? item.rate.toFixed(2) : '0.00';
          break;
        case 'EA':
          if (itemPoQuantity && itemPoUnitPrice) {
            const perUnit = Number(itemPoUnitPrice);
            unitPrice = perUnit.toFixed(2);
            const invoiceAmount = item.amount || 0;
            quantity = perUnit > 0 ? String(Math.round(invoiceAmount / perUnit)) : '1';
          } else {
            quantity = item.hours ? item.hours.toFixed(2) : '1';
            unitPrice = item.rate ? item.rate.toFixed(2) : item.amount ? item.amount.toFixed(2) : '0.00';
          }
          break;
        case 'LO':
        case 'PCE':
          quantity = '1';
          unitPrice = item.amount ? item.amount.toFixed(2) : '0.00';
          break;
        default:
          quantity = item.hours ? item.hours.toFixed(2) : '1';
          unitPrice = item.rate ? item.rate.toFixed(2) : item.amount ? item.amount.toFixed(2) : '0.00';
      }
    } else {
      uom = item.hours ? 'HR' : 'EA';
      quantity = item.hours ? item.hours.toFixed(2) : '1';
      unitPrice = item.rate ? item.rate.toFixed(2) : item.amount ? item.amount.toFixed(2) : '0.00';
    }

    const lineId = item.is_po_line ? item.po_line_number : lineCount;
    segments.push(`IT1${ELEM_SEP}${lineId}${ELEM_SEP}${quantity}${ELEM_SEP}${uom}${ELEM_SEP}${unitPrice}${ELEM_SEP}${ELEM_SEP}${ELEM_SEP}${ELEM_SEP}PO${ELEM_SEP}${poNumber}${SEG_TERM}`);

    segments.push(`REF${ELEM_SEP}PK${ELEM_SEP}${poNumber.slice(0, 16)}${SEG_TERM}`);
  }

  // TDS - Total Monetary Value Summary (in cents)
  segments.push(`TDS${ELEM_SEP}${totalCents}${SEG_TERM}`);

  // CTT - Transaction Totals
  segments.push(`CTT${ELEM_SEP}${lineCount}${SEG_TERM}`);

  // SE - Transaction Set Trailer
  const segCount = segments.length - 2 + 1; // count from ST to SE inclusive
  segments.push(`SE${ELEM_SEP}${segCount}${ELEM_SEP}0001${SEG_TERM}`);

  // GE - Functional Group Trailer
  segments.push(`GE${ELEM_SEP}1${ELEM_SEP}${gsControlNumber}${SEG_TERM}`);

  // IEA - Interchange Control Trailer
  segments.push(`IEA${ELEM_SEP}1${ELEM_SEP}${controlNumber}${SEG_TERM}`);

  return segments.join('');
}

// ─── EDI RESPONSE UPLOAD ────────────────────────────────────────────────────

const ediUpload = multer({ dest: require('os').tmpdir(), limits: { fileSize: 5 * 1024 * 1024 } });

function parseEdiResponse(content) {
  // ISA is always 106 chars with fixed positions:
  // Position 3: element separator, Position 104: sub-element separator, Position 105: segment terminator
  let ELEM = '~';
  let SEG_TERM = '\n';
  if (content.startsWith('ISA') && content.length >= 106) {
    ELEM = content[3];
    SEG_TERM = content[105];
  }
  const rawSegments = content.split(SEG_TERM).map(s => s.trim()).filter(Boolean);
  const segments = rawSegments.map(s => s.split(ELEM));

  const results = [];
  let fileType = null;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];

    if (seg[0] === 'ST') {
      fileType = seg[1];
    }

    // 997 Functional Acknowledgment
    if (fileType === '997' && seg[0] === 'AK5') {
      const status = seg[1];
      let invoiceNumber = null;
      let gsControlNumber = null;
      for (let j = i - 1; j >= 0; j--) {
        if (segments[j][0] === 'AK1') {
          gsControlNumber = segments[j][2] || null;
          break;
        }
        if (segments[j][0] === 'ST') break;
      }
      const errorCode = status === 'R' ? (seg[2] || '') : '';
      results.push({
        type: '997',
        status: status === 'A' ? 'accepted' : 'rejected',
        invoiceNumber,
        gsControlNumber,
        errorCode,
        errorMessage: status === 'R' ? `997 Rejected: error code ${errorCode}` : ''
      });
    }

    // 824 Application Advice
    if (fileType === '824' && seg[0] === 'OTI') {
      const otiStatus = seg[1]; // AF=accepted, IR=rejected
      const invoiceNumber = seg[3] || null;
      let errorDetails = '';

      if (otiStatus === 'IR') {
        for (let j = i + 1; j < segments.length; j++) {
          if (segments[j][0] === 'OTI' || segments[j][0] === 'SE') break;
          if (segments[j][0] === 'TED') {
            errorDetails += (segments[j][1] || '') + ' ';
          }
          if (segments[j][0] === 'NTE') {
            errorDetails += (segments[j][2] || segments[j][1] || '') + '; ';
          }
        }
      }

      results.push({
        type: '824',
        status: otiStatus === 'AF' ? 'accepted' : 'rejected',
        invoiceNumber,
        errorCode: '',
        errorMessage: errorDetails.trim()
      });
    }
  }

  return results;
}

app.post('/api/invoices/upload-edi-response', auth, adminOnly, ediUpload.array('files', 20), (req, res) => {
  try {
    const db = getDb();
    const files = req.files;
    if (!files || files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }

    const allResults = [];
    const updateStmt = db.prepare(`
      UPDATE invoices SET edi_status = ?, edi_response_date = datetime('now'), edi_error_details = ?
      WHERE invoice_number = ?
    `);
    // An accepted EDI response means the customer received the invoice
    const markReceivedStmt = db.prepare(
      'UPDATE invoices SET received_at = COALESCE(received_at, CURRENT_TIMESTAMP) WHERE invoice_number = ?'
    );

    for (const file of files) {
      const content = require('fs').readFileSync(file.path, 'utf-8');
      const parsed = parseEdiResponse(content);

      for (const result of parsed) {
        let matched = false;
        if (!result.invoiceNumber && result.gsControlNumber) {
          const invoiceId = parseInt(result.gsControlNumber, 10);
          if (invoiceId) {
            const inv = db.prepare('SELECT invoice_number FROM invoices WHERE id = ?').get(invoiceId);
            if (inv) result.invoiceNumber = inv.invoice_number;
          }
        }
        if (result.invoiceNumber) {
          const invoice = db.prepare('SELECT id, invoice_number FROM invoices WHERE invoice_number = ?').get(result.invoiceNumber);
          if (invoice) {
            updateStmt.run(result.status, result.errorMessage || null, result.invoiceNumber);
            if (result.status === 'accepted') markReceivedStmt.run(result.invoiceNumber);
            matched = true;
          }
        }
        allResults.push({
          ...result,
          fileName: file.originalname,
          matched
        });
      }

      // Clean up temp file
      try { require('fs').unlinkSync(file.path); } catch (e) { /* ignore */ }
    }

    res.json({
      results: allResults,
      summary: {
        total: allResults.length,
        accepted: allResults.filter(r => r.status === 'accepted').length,
        rejected: allResults.filter(r => r.status === 'rejected').length,
        matched: allResults.filter(r => r.matched).length,
        unmatched: allResults.filter(r => !r.matched).length
      }
    });
  } catch (error) {
    console.error('EDI response upload error:', error);
    res.status(500).json({ error: 'Failed to process EDI response files' });
  }
});

// ─── REPORTS ─────────────────────────────────────────────────────────────────

app.get('/api/reports/payroll', auth, adminOnly, (req, res) => {
  const { period_start, period_end } = req.query;
  const db = getDb();

  // Helper: get full month range shifted back by N months
  // e.g. if period is April 1-30 and months=1, returns { start: '2026-03-01', end: '2026-03-31' }
  function getShiftedMonthRange(periodStart, months) {
    const d = new Date(periodStart + 'T00:00:00');
    d.setMonth(d.getMonth() - months);
    const year = d.getFullYear();
    const month = d.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0); // day 0 of next month = last day of this month
    return {
      start: firstDay.toISOString().slice(0, 10),
      end: lastDay.toISOString().slice(0, 10)
    };
  }

  // Get delayed engineers so we can query their shifted date range
  const delayedUsers = db.prepare('SELECT id, pay_delay_months FROM users WHERE pay_delay_months > 0').all();
  const delayMap = {};
  for (const u of delayedUsers) delayMap[u.id] = u.pay_delay_months;
  const delayedUserIds = delayedUsers.map(u => u.id);

  // Build queries: normal engineers use period as-is, delayed engineers use full previous month
  function getPayrollData(queryFn, normalStart, normalEnd) {
    // Get data for non-delayed engineers
    const normalData = queryFn(normalStart, normalEnd, delayedUserIds, true);
    // Get data for each delay group
    const delayGroups = {};
    for (const u of delayedUsers) {
      if (!delayGroups[u.pay_delay_months]) delayGroups[u.pay_delay_months] = [];
      delayGroups[u.pay_delay_months].push(u.id);
    }
    let delayedData = [];
    for (const [months, userIds] of Object.entries(delayGroups)) {
      const { start, end } = getShiftedMonthRange(normalStart, parseInt(months));
      delayedData = delayedData.concat(queryFn(start, end, userIds, false));
    }
    return [...normalData, ...delayedData];
  }

  // Timesheets approved after this period's payroll was recorded for that engineer: owed as
  // a second payment, so they are kept out of the regular rows (see payroll-additional-pay.js)
  const additionalTimesheets = additionalPay.findAdditionalTimesheets(db, period_start, period_end);
  const additionalIds = additionalTimesheets.map(ts => ts.timesheet_id);

  function getTimesheetFilter(includePaid, onlyTimesheetIds) {
    if (onlyTimesheetIds) {
      return `AND ts.id IN (${onlyTimesheetIds.map(id => parseInt(id, 10)).filter(Number.isInteger).join(',') || 'NULL'})`;
    }
    return !includePaid && additionalIds.length > 0 ? `AND ts.id NOT IN (${additionalIds.join(',')})` : '';
  }

  // Hourly query function — handles overtime splitting per timesheet
  function hourlyQuery(start, end, userIds, excludeIds, includePaid, onlyTimesheetIds = null) {
    const idFilter = userIds.length > 0
      ? (excludeIds ? `AND u.id NOT IN (${userIds.join(',')})` : `AND u.id IN (${userIds.join(',')})`)
      : '';
    const paidFilter = includePaid ? 'AND ts.paid_date IS NOT NULL' : 'AND ts.paid_date IS NULL';
    const timesheetFilter = getTimesheetFilter(includePaid, onlyTimesheetIds);
    const rows = db.prepare(`
      SELECT ts.id as ts_id, ts.ot_hours as ts_ot_hours,
             u.id as user_id, u.name as engineer_name, u.engineer_id,
             u.holiday_pay_eligible, u.holiday_pay_rate, u.pay_delay_months,
             ep.pay_rate, ep.bill_rate, ep.ot_pay_rate, ep.ot_bill_rate,
             p.id as project_id, p.name as project_name, p.po_number,
             p.overtime_type, p.requires_daily_logs
      FROM timesheets ts
      JOIN users u ON u.id = ts.user_id
      JOIN projects p ON p.id = ts.project_id
      LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
      WHERE ts.status = 'approved' ${paidFilter} AND p.project_type = 'hourly'
        AND ts.id IN (
          SELECT DISTINCT te2.timesheet_id FROM timesheet_entries te2
          WHERE te2.entry_date BETWEEN ? AND ? AND te2.hours > 0
        )
        ${idFilter} ${timesheetFilter}
      ORDER BY u.name, p.name
    `).all(start, end);

    const grouped = {};
    for (const ts of rows) {
      const entries = db.prepare(
        'SELECT hours FROM timesheet_entries WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ? AND hours > 0'
      ).all(ts.ts_id, start, end);
      const totalHrs = entries.reduce((s, e) => s + (e.hours || 0), 0);
      if (totalHrs <= 0) continue;

      const otType = ts.overtime_type;
      const payRate = ts.pay_rate || 0;
      const otPayRate = ts.ot_pay_rate || 0;
      const billRate = ts.bill_rate || 0;
      const otBillRate = ts.ot_bill_rate || 0;
      const isMonthlyTs = ts.requires_daily_logs === 0;
      let regularHrs = totalHrs, otHrs = 0;

      if (isMonthlyTs) {
        if (ts.ts_ot_hours > 0 && otPayRate > 0) {
          otHrs = ts.ts_ot_hours;
          regularHrs = totalHrs - otHrs;
        }
      } else if (otType === 'weekly_40' && totalHrs > 40 && otPayRate > 0) {
        regularHrs = 40;
        otHrs = totalHrs - 40;
      } else if (otType === 'daily_8' && otPayRate > 0) {
        regularHrs = 0; otHrs = 0;
        for (const e of entries) {
          const h = e.hours || 0;
          regularHrs += Math.min(h, 8);
          otHrs += Math.max(0, h - 8);
        }
      }

      const key = `${ts.user_id}_${ts.project_id}`;
      if (!grouped[key]) {
        grouped[key] = {
          user_id: ts.user_id, engineer_name: ts.engineer_name, engineer_id: ts.engineer_id,
          holiday_pay_eligible: ts.holiday_pay_eligible, holiday_pay_rate: ts.holiday_pay_rate,
          pay_delay_months: ts.pay_delay_months,
          total_hours: 0, regular_hours: 0, ot_hours: 0,
          pay_rate: payRate, ot_pay_rate: otPayRate, total_pay: 0,
          bill_rate: billRate, ot_bill_rate: otBillRate, total_billed: 0,
          project_name: ts.project_name, po_number: ts.po_number,
          pay_type: 'hourly'
        };
      }
      grouped[key].total_hours += regularHrs + otHrs;
      grouped[key].regular_hours += regularHrs;
      grouped[key].ot_hours += otHrs;
      grouped[key].total_pay += (regularHrs * payRate) + (otHrs * otPayRate);
      grouped[key].total_billed += (regularHrs * billRate) + (otHrs * otBillRate);
    }
    return roundPayRows(Object.values(grouped));
  }

  // Fixed monthly query function
  function fixedMonthlyQuery(start, end, userIds, excludeIds, includePaid, onlyTimesheetIds = null) {
    const timesheetFilter = getTimesheetFilter(includePaid, onlyTimesheetIds);
    const idFilter = userIds.length > 0
      ? (excludeIds ? `AND u.id NOT IN (${userIds.join(',')})` : `AND u.id IN (${userIds.join(',')})`)
      : '';
    const paidFilter = includePaid ? 'AND ts.paid_date IS NOT NULL' : 'AND ts.paid_date IS NULL';
    return roundPayRows(db.prepare(`
      SELECT u.id as user_id, u.name as engineer_name, u.engineer_id,
             u.holiday_pay_eligible, u.holiday_pay_rate, u.pay_delay_months,
             SUM(te.hours) as total_hours,
             ep.monthly_pay as pay_rate,
             ep.monthly_pay as total_pay,
             ep.monthly_bill as bill_rate,
             ep.monthly_bill as total_billed,
             p.name as project_name, p.po_number,
             'fixed_monthly' as pay_type
      FROM timesheet_entries te
      JOIN timesheets ts ON ts.id = te.timesheet_id
      JOIN users u ON u.id = ts.user_id
      JOIN projects p ON p.id = ts.project_id
      LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
      WHERE ts.status = 'approved' ${paidFilter} AND p.project_type = 'fixed_monthly'
        AND te.entry_date BETWEEN ? AND ? ${idFilter} ${timesheetFilter}
      GROUP BY u.id, p.id
      ORDER BY u.name, p.name
    `).all(start, end));
  }

  // Fixed price query function
  function fixedPriceQuery(start, end, userIds, excludeIds, includePaid, onlyTimesheetIds = null) {
    const timesheetFilter = getTimesheetFilter(includePaid, onlyTimesheetIds);
    const idFilter = userIds.length > 0
      ? (excludeIds ? `AND u.id NOT IN (${userIds.join(',')})` : `AND u.id IN (${userIds.join(',')})`)
      : '';
    const paidFilter = includePaid ? 'AND ts.paid_date IS NOT NULL' : 'AND ts.paid_date IS NULL';
    return roundPayRows(db.prepare(`
      SELECT u.id as user_id, u.name as engineer_name, u.engineer_id,
             u.holiday_pay_eligible, u.holiday_pay_rate, u.pay_delay_months,
             0 as total_hours,
             0 as pay_rate,
             CASE
               WHEN ts.amount > 0 THEN ts.amount
               WHEN ts.percentage > 0 AND ep.total_payment > 0 THEN (ts.percentage / 100.0) * ep.total_payment
               ELSE 0
             END as total_pay,
             0 as bill_rate,
             CASE
               WHEN ts.amount > 0 THEN ts.amount
               WHEN ts.percentage > 0 AND ep.total_payment > 0 THEN (ts.percentage / 100.0) * ep.total_payment
               ELSE 0
             END as total_billed,
             p.name as project_name, p.po_number,
             'fixed_price' as pay_type,
             ts.percentage
      FROM timesheets ts
      JOIN users u ON u.id = ts.user_id
      JOIN projects p ON p.id = ts.project_id
      LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
      WHERE ts.status = 'approved' ${paidFilter} AND p.project_type = 'fixed_price'
        AND ts.week_ending BETWEEN ? AND ? ${idFilter} ${timesheetFilter}
      ORDER BY u.name, p.name
    `).all(start, end));
  }

  function pieceRateQuery(start, end, userIds, excludeIds, includePaid, onlyTimesheetIds = null) {
    const timesheetFilter = getTimesheetFilter(includePaid, onlyTimesheetIds);
    const idFilter = userIds.length > 0
      ? (excludeIds ? `AND u.id NOT IN (${userIds.join(',')})` : `AND u.id IN (${userIds.join(',')})`)
      : '';
    const paidFilter = includePaid ? 'AND ts.paid_date IS NOT NULL' : 'AND ts.paid_date IS NULL';
    return roundPayRows(db.prepare(`
      SELECT u.id as user_id, u.name as engineer_name, u.engineer_id,
             u.holiday_pay_eligible, u.holiday_pay_rate, u.pay_delay_months,
             0 as total_hours,
             ep.pay_rate as pay_rate,
             ts.amount as total_pay,
             0 as bill_rate,
             ts.amount as total_billed,
             p.name as project_name, p.po_number,
             'piece_rate' as pay_type,
             ts.units
      FROM timesheets ts
      JOIN users u ON u.id = ts.user_id
      JOIN projects p ON p.id = ts.project_id
      LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
      WHERE ts.status = 'approved' ${paidFilter} AND p.project_type = 'piece_rate'
        AND ts.week_ending BETWEEN ? AND ? ${idFilter} ${timesheetFilter}
      ORDER BY u.name, p.name
    `).all(start, end));
  }

  const hourlyData = getPayrollData(hourlyQuery, period_start, period_end);
  const fixedMonthlyData = getPayrollData(fixedMonthlyQuery, period_start, period_end);
  const fixedPriceData = getPayrollData(fixedPriceQuery, period_start, period_end);
  const pieceRateData = getPayrollData(pieceRateQuery, period_start, period_end);

  // Approved, unpaid hourly hours from before this period that no payroll has covered yet
  // (e.g. a new hire paid bi-weekly by advances). Timesheet hours only: holiday pay is
  // still based on the holidays inside the chosen period, so it is never carried.
  const carryForward = getCarryForwardRanges(db, period_start);
  const carryForwardData = carryForward.flatMap(range =>
    hourlyQuery(range.start, range.end, [range.user_id], false).map(row => ({
      ...row,
      is_carry_forward: true,
      carry_start: range.start,
      carry_end: range.end,
    }))
  );

  // Timesheets approved after the payroll covering their dates had already run (see
  // payroll-late-timesheets.js). Not added to the report: some were paid but never stamped,
  // so the admin decides on each one ("Add to this payroll" or "Already paid").
  const lateTimesheets = findLateTimesheets(db, period_start).flatMap(late =>
    hourlyQuery(late.start, late.end, [late.user_id], false, false, [late.timesheet_id]).map(row => ({
      ...row,
      is_carry_forward: true,
      carry_start: late.start,
      carry_end: late.end,
      late_timesheet_id: late.timesheet_id,
    }))
  );

  // One entry per engineer: { user_id, engineer_name, timesheet_ids, rows }
  const owedAfterPayment = [...new Set(additionalTimesheets.map(ts => ts.user_id))].map(userId => {
    const timesheets = additionalTimesheets.filter(ts => ts.user_id === userId);
    const idsOfType = (type) => timesheets.filter(ts => ts.project_type === type).map(ts => ts.timesheet_id);
    const [{ start, end }] = timesheets.filter(ts => ts.project_type !== 'hourly').concat({ start: period_start, end: period_end });
    const rows = [
      ...timesheets.filter(ts => ts.project_type === 'hourly')
        .flatMap(ts => hourlyQuery(ts.start, ts.end, [userId], false, false, [ts.timesheet_id])),
      ...fixedMonthlyQuery(start, end, [userId], false, false, idsOfType('fixed_monthly')),
      ...fixedPriceQuery(start, end, [userId], false, false, idsOfType('fixed_price')),
      ...pieceRateQuery(start, end, [userId], false, false, idsOfType('piece_rate')),
    ].map(row => ({ ...row, owed_after_payment: true }));
    return { user_id: userId, engineer_name: rows[0]?.engineer_name, timesheet_ids: timesheets.map(ts => ts.timesheet_id), rows };
  }).filter(owed => owed.rows.length > 0);

  const timesheetData = [...hourlyData, ...fixedMonthlyData, ...fixedPriceData, ...pieceRateData, ...carryForwardData];

  // Get holidays in the date range
  const holidays = db.prepare(`
    SELECT * FROM holidays WHERE date BETWEEN ? AND ? ORDER BY date
  `).all(period_start, period_end);

  // Build the response: include regular timesheet data plus holiday pay entries
  const data = [...timesheetData];

  // Add holiday pay for each eligible engineer (even with no timesheets), one entry per rate
  for (const eng of holidayPay.getEligibleUsers(db)) {
    for (const line of holidayPay.getPayLines(eng, holidays)) {
      data.push({
        user_id: eng.id,
        engineer_name: eng.name,
        engineer_id: eng.engineer_id,
        total_hours: line.hours,
        pay_rate: line.rate,
        total_pay: line.pay,
        bill_rate: 0,
        total_billed: 0,
        project_name: 'Holiday Pay',
        po_number: line.names.join(', '),
        is_holiday_pay: true
      });
    }
  }

  // Sort by engineer name, then project name
  data.sort((a, b) => {
    if (a.engineer_name !== b.engineer_name) {
      return a.engineer_name.localeCompare(b.engineer_name);
    }
    return a.project_name.localeCompare(b.project_name);
  });

  // Get uncleared advances for all engineers
  const unclearedAdvances = db.prepare(`
    SELECT ep.*, u.name as engineer_name
    FROM engineer_payments ep
    JOIN users u ON u.id = ep.user_id
    WHERE ep.payment_type = 'advance' AND ep.cleared = 0
    ORDER BY ep.payment_date
  `).all();

  // Check which engineers have already been paid for this period
  const paidForPeriod = db.prepare(`
    SELECT ep.id as payment_id, ep.user_id, ep.amount, ep.payment_date, ep.covered_timesheet_ids,
      u.name as engineer_name, u.engineer_id
    FROM engineer_payments ep
    JOIN users u ON u.id = ep.user_id
    WHERE ep.payment_type = 'payroll'
      AND ep.period_start = ? AND ep.period_end = ?
  `).all(period_start, period_end).map(({ covered_timesheet_ids: coveredIds, ...payment }) => {
    // Undoing a delayed engineer's payment needs the month it covered, not the pay month
    const workRange = delayMap[payment.user_id] ? additionalPay.getWorkRange(period_start, period_end, delayMap[payment.user_id]) : null;
    return {
      ...payment,
      timesheet_ids: additionalPay.parseCoveredIds({ covered_timesheet_ids: coveredIds }),
      pay_period_start: workRange ? workRange.start : null,
      pay_period_end: workRange ? workRange.end : null,
    };
  });

  // Add pay_period_label for delayed engineers
  for (const d of [...data, ...lateTimesheets, ...owedAfterPayment.flatMap(owed => owed.rows)]) {
    if (d.pay_delay_months > 0) {
      const { start, end } = getShiftedMonthRange(period_start, d.pay_delay_months);
      d.pay_period_start = start;
      d.pay_period_end = end;
      d.pay_period_label = `Delayed ${d.pay_delay_months}mo (work from ${start} to ${end})`;
    }
  }

  // Get bank split info for all engineers
  const allEngineers = db.prepare('SELECT id, bank_pct_1, bank_pct_2, bank_account, bank_account_2, bank_account_type, bank_account_type_2 FROM users WHERE role = ?').all('engineer');
  const bankSplits = {};
  for (const eng of allEngineers) {
    if (eng.bank_pct_2 > 0 && eng.bank_account_2) {
      bankSplits[eng.id] = {
        pct_1: eng.bank_pct_1 || 100,
        pct_2: eng.bank_pct_2,
        account_1_last4: eng.bank_account ? eng.bank_account.slice(-4) : null,
        account_2_last4: eng.bank_account_2 ? eng.bank_account_2.slice(-4) : null,
        account_1_type: eng.bank_account_type || 'checking',
        account_2_type: eng.bank_account_type_2 || 'checking'
      };
    }
  }

  // Get detail breakdown for already-paid engineers (for the popup)
  const paidUserIds = [...new Set(paidForPeriod.map(p => p.user_id))];
  let paidData = [];
  if (paidUserIds.length > 0) {
    const normalPaidIds = paidUserIds.filter(id => !delayMap[id]);
    if (normalPaidIds.length > 0) {
      paidData = [
        ...hourlyQuery(period_start, period_end, normalPaidIds, false, true),
        ...fixedMonthlyQuery(period_start, period_end, normalPaidIds, false, true),
        ...fixedPriceQuery(period_start, period_end, normalPaidIds, false, true),
        ...pieceRateQuery(period_start, period_end, normalPaidIds, false, true),
      ];
    }
    const paidDelayGroups = {};
    for (const id of paidUserIds) {
      if (delayMap[id]) {
        if (!paidDelayGroups[delayMap[id]]) paidDelayGroups[delayMap[id]] = [];
        paidDelayGroups[delayMap[id]].push(id);
      }
    }
    for (const [months, userIds] of Object.entries(paidDelayGroups)) {
      const { start, end } = getShiftedMonthRange(period_start, parseInt(months));
      paidData = paidData.concat(
        hourlyQuery(start, end, userIds, false, true),
        fixedMonthlyQuery(start, end, userIds, false, true),
        fixedPriceQuery(start, end, userIds, false, true),
        pieceRateQuery(start, end, userIds, false, true),
      );
    }
  }

  const pendingAdjustments = db.prepare(`
    SELECT pa.*, u.name as engineer_name
    FROM payment_adjustments pa
    JOIN users u ON u.id = pa.user_id
    WHERE pa.status = 'pending'
    ORDER BY pa.created_at
  `).all();

  // Engineers paid 12 times a calendar year: their December pay waits for the January payroll
  const held = decemberHold.applyDecemberHold(db, { periodStart: period_start, periodEnd: period_end, data, lateTimesheets });

  const additional = decemberHold.holdAdditionalPay(db, { periodStart: period_start, periodEnd: period_end, owedAfterPayment });

  res.json({
    data: held.data, paidData, holidays, unclearedAdvances, pendingAdjustments, paidForPeriod, bankSplits, carryForward,
    lateTimesheets: held.lateTimesheets, heldForJanuary: [...held.heldForJanuary, ...additional.heldForJanuary],
    owedAfterPayment: additional.owedAfterPayment,
  });
});

// ACH Export - Generate Chase CSV file for payroll (supports GET for backward compat and POST with overrides)
app.post('/api/payroll/ach-export', auth, adminOnly, (req, res) => {
  const { period_start, period_end, delivery_date, overrides } = req.body;
  req._achOverrides = overrides;
  req._achParams = { period_start, period_end, delivery_date };
  achExportHandler(req, res);
});
app.get('/api/payroll/ach-export', auth, adminOnly, (req, res) => {
  req._achParams = req.query;
  achExportHandler(req, res);
});
function achExportHandler(req, res) {
  const { period_start, period_end, delivery_date } = req._achParams;
  const overrides = req._achOverrides;
  const db = getDb();

  if (!delivery_date) {
    return res.status(400).json({ error: 'Delivery date is required' });
  }

  // Get Chase account from settings
  const chaseAccountSetting = db.prepare("SELECT value FROM settings WHERE key = 'chase_ach_account'").get();
  const chaseAccount = chaseAccountSetting?.value;
  if (!chaseAccount) {
    return res.status(400).json({ error: 'Chase ACH account not configured in settings' });
  }

  // Helper: get full month range shifted back by N months
  function getShiftedMonthRange(periodStart, months) {
    const d = new Date(periodStart + 'T00:00:00');
    d.setMonth(d.getMonth() - months);
    const year = d.getFullYear();
    const month = d.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    return {
      start: firstDay.toISOString().slice(0, 10),
      end: lastDay.toISOString().slice(0, 10)
    };
  }

  // Get delayed engineers
  const delayedUsers = db.prepare('SELECT id, pay_delay_months FROM users WHERE pay_delay_months > 0').all();
  const delayedUserIds = delayedUsers.map(u => u.id);
  const delayGroups = {};
  for (const u of delayedUsers) {
    if (!delayGroups[u.pay_delay_months]) delayGroups[u.pay_delay_months] = [];
    delayGroups[u.pay_delay_months].push(u.id);
  }

  function runWithDelay(queryFn) {
    const normalData = queryFn(period_start, period_end, delayedUserIds, true);
    let delayedData = [];
    for (const [months, userIds] of Object.entries(delayGroups)) {
      const { start, end } = getShiftedMonthRange(period_start, parseInt(months));
      delayedData = delayedData.concat(queryFn(start, end, userIds, false));
    }
    return [...normalData, ...delayedData];
  }

  // Get hourly payroll data grouped by engineer (with split deposit info)
  const hourlyPayroll = runWithDelay((start, end, userIds, excludeIds) => {
    const idFilter = userIds.length > 0
      ? (excludeIds ? `AND u.id NOT IN (${userIds.join(',')})` : `AND u.id IN (${userIds.join(',')})`)
      : '';
    return db.prepare(`
      SELECT u.id as user_id, u.name as engineer_name, u.engineer_id,
             u.bank_routing, u.bank_account, u.bank_account_type,
             u.bank_routing_2, u.bank_account_2, u.bank_account_type_2,
             u.bank_pct_1, u.bank_pct_2,
             SUM(te.hours * ep.pay_rate) as total_pay
      FROM timesheet_entries te
      JOIN timesheets ts ON ts.id = te.timesheet_id
      JOIN users u ON u.id = ts.user_id
      JOIN projects p ON p.id = ts.project_id
      LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
      WHERE ts.status = 'approved' AND p.project_type = 'hourly'
        AND te.entry_date BETWEEN ? AND ? ${idFilter}
      GROUP BY u.id
      ORDER BY u.name
    `).all(start, end);
  });

  // Get fixed monthly payroll data grouped by engineer
  const fixedMonthlyPayroll = runWithDelay((start, end, userIds, excludeIds) => {
    const idFilter = userIds.length > 0
      ? (excludeIds ? `AND u.id NOT IN (${userIds.join(',')})` : `AND u.id IN (${userIds.join(',')})`)
      : '';
    return db.prepare(`
      SELECT u.id as user_id, u.name as engineer_name, u.engineer_id,
             u.bank_routing, u.bank_account, u.bank_account_type,
             u.bank_routing_2, u.bank_account_2, u.bank_account_type_2,
             u.bank_pct_1, u.bank_pct_2,
             SUM(ep.monthly_pay) as total_pay
      FROM timesheet_entries te
      JOIN timesheets ts ON ts.id = te.timesheet_id
      JOIN users u ON u.id = ts.user_id
      JOIN projects p ON p.id = ts.project_id
      LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
      WHERE ts.status = 'approved' AND p.project_type = 'fixed_monthly'
        AND te.entry_date BETWEEN ? AND ? ${idFilter}
      GROUP BY u.id
      ORDER BY u.name
    `).all(start, end);
  });

  // Get fixed price payroll data grouped by engineer
  const fixedPricePayroll = runWithDelay((start, end, userIds, excludeIds) => {
    const idFilter = userIds.length > 0
      ? (excludeIds ? `AND u.id NOT IN (${userIds.join(',')})` : `AND u.id IN (${userIds.join(',')})`)
      : '';
    return db.prepare(`
      SELECT u.id as user_id, u.name as engineer_name, u.engineer_id,
             u.bank_routing, u.bank_account, u.bank_account_type,
             u.bank_routing_2, u.bank_account_2, u.bank_account_type_2,
             u.bank_pct_1, u.bank_pct_2,
             SUM(ts.amount) as total_pay
      FROM timesheets ts
      JOIN users u ON u.id = ts.user_id
      JOIN projects p ON p.id = ts.project_id
      WHERE ts.status = 'approved' AND p.project_type = 'fixed_price'
        AND ts.week_ending BETWEEN ? AND ? ${idFilter}
      GROUP BY u.id
    `).all(start, end);
  });

  // Merge fixed monthly and fixed price pay into hourly payroll
  const payrollData = [...hourlyPayroll];
  for (const fm of fixedMonthlyPayroll) {
    const existing = payrollData.find(p => p.user_id === fm.user_id);
    if (existing) {
      existing.total_pay = (existing.total_pay || 0) + (fm.total_pay || 0);
    } else {
      payrollData.push(fm);
    }
  }
  for (const fp of fixedPricePayroll) {
    const existing = payrollData.find(p => p.user_id === fp.user_id);
    if (existing) {
      existing.total_pay = (existing.total_pay || 0) + (fp.total_pay || 0);
    } else {
      payrollData.push(fp);
    }
  }

  // Add holiday pay for eligible engineers
  const holidays = db.prepare(`
    SELECT * FROM holidays WHERE date BETWEEN ? AND ? ORDER BY date
  `).all(period_start, period_end);

  if (holidays.length > 0) {
    for (const eng of holidayPay.getEligibleUsers(db)) {
      const holidayTotal = holidayPay.getPayLines(eng, holidays).reduce((sum, line) => sum + line.pay, 0);
      if (holidayTotal <= 0) continue;
      const existing = payrollData.find(p => p.user_id === eng.id);
      if (existing) {
        existing.total_pay = (existing.total_pay || 0) + holidayTotal;
      } else {
        payrollData.push({
          user_id: eng.id,
          engineer_name: eng.name,
          engineer_id: eng.engineer_id,
          bank_routing: eng.bank_routing,
          bank_account: eng.bank_account,
          bank_account_type: eng.bank_account_type,
          bank_routing_2: eng.bank_routing_2,
          bank_account_2: eng.bank_account_2,
          bank_account_type_2: eng.bank_account_type_2,
          bank_pct_1: eng.bank_pct_1,
          bank_pct_2: eng.bank_pct_2,
          total_pay: holidayTotal
        });
      }
    }
  }

  // Deduct uncleared advances from payroll
  const unclearedAdvances = db.prepare(`
    SELECT ep.id, ep.user_id, ep.amount
    FROM engineer_payments ep
    WHERE ep.payment_type = 'advance' AND ep.cleared = 0
  `).all();

  const advancesByUser = {};
  for (const adv of unclearedAdvances) {
    if (!advancesByUser[adv.user_id]) advancesByUser[adv.user_id] = { total: 0, ids: [] };
    advancesByUser[adv.user_id].total += adv.amount;
    advancesByUser[adv.user_id].ids.push(adv.id);
  }

  for (const payment of payrollData) {
    const advances = advancesByUser[payment.user_id];
    if (advances && advances.total > 0) {
      payment.advance_deduction = advances.total;
      payment.advance_ids = advances.ids;
      payment.gross_pay = payment.total_pay;
      payment.total_pay = Math.max(0, payment.total_pay - advances.total);
    }
  }

  // Apply overrides if provided (from POST with engineer selection/custom amounts)
  if (overrides && typeof overrides === 'object') {
    // Filter to only selected engineers and apply custom amounts
    const overrideNames = Object.keys(overrides);
    // Someone owed only hours carried forward from before this period has no row yet
    const missingNames = overrideNames.filter(name => !payrollData.some(p => p.engineer_name === name));
    for (const name of missingNames) {
      const engineer = db.prepare(`
        SELECT id AS user_id, name AS engineer_name, engineer_id,
               bank_routing, bank_account, bank_account_type,
               bank_routing_2, bank_account_2, bank_account_type_2, bank_pct_1, bank_pct_2
        FROM users WHERE name = ?
      `).get(name);
      if (engineer) payrollData.push({ ...engineer, total_pay: 0 });
    }
    for (const payment of payrollData) {
      if (overrideNames.includes(payment.engineer_name)) {
        payment.total_pay = parseFloat(overrides[payment.engineer_name]) || 0;
      } else {
        payment.total_pay = 0; // Exclude unselected engineers
      }
    }
  }

  // Filter to only engineers with primary banking info and non-zero pay
  const validPayments = payrollData.filter(p =>
    p.bank_routing && p.bank_account && p.total_pay > 0
  );

  if (validPayments.length === 0) {
    return res.status(400).json({ error: 'No valid payments to export. Ensure engineers have banking info and approved timesheets.' });
  }

  // Build transaction list (handling split deposits)
  const transactions = [];
  for (const payment of validPayments) {
    const pct1 = payment.bank_pct_1 ?? 100;
    const pct2 = payment.bank_pct_2 ?? 0;
    const hasSplit = pct2 > 0 && payment.bank_routing_2 && payment.bank_account_2;

    // Primary account transaction
    const amount1 = hasSplit ? (payment.total_pay * pct1 / 100) : payment.total_pay;
    transactions.push({
      user_id: payment.user_id,
      engineer_name: payment.engineer_name,
      engineer_id: payment.engineer_id,
      bank_routing: payment.bank_routing,
      bank_account: payment.bank_account,
      bank_account_type: payment.bank_account_type || 'checking',
      amount: amount1,
      is_split: hasSplit,
      account_num: 1
    });

    // Secondary account transaction (if split)
    if (hasSplit) {
      const amount2 = payment.total_pay * pct2 / 100;
      transactions.push({
        user_id: payment.user_id,
        engineer_name: payment.engineer_name,
        engineer_id: payment.engineer_id,
        bank_routing: payment.bank_routing_2,
        bank_account: payment.bank_account_2,
        bank_account_type: payment.bank_account_type_2 || 'checking',
        amount: amount2,
        is_split: true,
        account_num: 2
      });
    }
  }

  // Format dates for Chase CSV (YYMMDD) - use Eastern timezone
  const now = new Date();
  // Convert to Eastern time (handles DST automatically)
  const eastern = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const year = eastern.getFullYear().toString().slice(2); // YY
  const month = (eastern.getMonth() + 1).toString().padStart(2, '0'); // MM
  const day = eastern.getDate().toString().padStart(2, '0'); // DD
  const hours = eastern.getHours().toString().padStart(2, '0'); // HH
  const minutes = eastern.getMinutes().toString().padStart(2, '0'); // MM
  const fileDate = `${year}${month}${day}`; // YYMMDD Eastern time
  const fileTime = `${hours}${minutes}`; // HHMM Eastern time

  // File ID modifier - single digit 0-9 (cycles based on minute)
  const fileIdModifier = (eastern.getMinutes() % 10).toString();

  // Delivery date - 2 days from file creation (at least 24 hours ahead), skip weekends
  const deliveryDate = new Date(eastern);
  deliveryDate.setDate(deliveryDate.getDate() + 2); // Add 2 days
  // If Saturday, move to Monday
  if (deliveryDate.getDay() === 6) {
    deliveryDate.setDate(deliveryDate.getDate() + 2);
  }
  // If Sunday, move to Monday
  if (deliveryDate.getDay() === 0) {
    deliveryDate.setDate(deliveryDate.getDate() + 1);
  }
  const delYear = deliveryDate.getFullYear().toString().slice(2);
  const delMonth = (deliveryDate.getMonth() + 1).toString().padStart(2, '0');
  const delDay = deliveryDate.getDate().toString().padStart(2, '0');
  const deliveryYYMMDD = `${delYear}${delMonth}${delDay}`;

  // Get month/year for addenda (based on period end date)
  const periodEndDate = new Date(period_end + 'T00:00:00');
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
                      'July', 'August', 'September', 'October', 'November', 'December'];
  const addendaText = `${monthNames[periodEndDate.getMonth()]} ${periodEndDate.getFullYear()} Invoice`;

  // Calculate totals
  const totalAmount = transactions.reduce((sum, t) => sum + Math.round(t.amount * 100), 0);
  const transactionCount = transactions.length;

  // Build CSV rows
  const rows = [];

  // Row 1: File Header
  rows.push([
    '1',                              // Indicator
    fileIdModifier,                   // File ID modifier (single digit 0-9)
    fileDate,                         // File creation date (YYMMDD)
    fileTime,                         // File creation time (HHMM)
    transactionCount.toString(),      // Total transactions
    totalAmount.toString(),           // Total credit amount (in cents)
    '0',                              // Total debit amount
    '1'                               // Batch count
  ].join(','));

  // Row 5: Batch Header
  rows.push([
    '5',                              // Indicator
    '220',                            // Service class code (220 = credits)
    chaseAccount,                     // Chase account number
    'PPD',                            // SEC code (PPD for payroll)
    'PAYROLL',                        // Entry description
    deliveryYYMMDD,                   // Delivery date (YYMMDD)
    totalAmount.toString(),           // Batch credit amount
    '0',                              // Batch debit amount
    '100',                            // Batch number
    transactionCount.toString()       // Transactions in batch
  ].join(','));

  // Row 6: Transaction details
  transactions.forEach((trxn, index) => {
    const trxnCode = trxn.bank_account_type === 'savings' ? '32' : '22';
    const amountCents = Math.round(trxn.amount * 100);
    const payeeName = trxn.engineer_name.slice(0, 22).replace(/,/g, ''); // Max 22 chars, no commas
    // ID Number: use engineer_id without hyphen (ENG001 format), alphanumeric only
    const idNumber = (trxn.engineer_id || `EMP${trxn.user_id}`).replace(/[^a-zA-Z0-9]/g, '').slice(0, 15);
    const traceId = (100 * 1000 + index + 1).toString(); // 100001, 100002, etc.

    rows.push([
      '6',                            // Indicator
      trxnCode,                       // Transaction code (22=checking, 32=savings)
      trxn.bank_routing,              // Routing number
      trxn.bank_account,              // Account number
      amountCents.toString(),         // Amount in cents
      idNumber,                       // ID number (engineer name, alphanumeric)
      payeeName,                      // Payee name
      traceId,                        // Trace ID
      addendaText                     // Addenda (Month Year Invoice)
    ].join(','));
  });

  // Return CSV
  const csv = rows.join('\n');
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="ACH_Payroll_${fileDate}.csv"`);
  res.send(csv);
}

// Invoiced report by date range
app.get('/api/reports/invoiced', auth, adminOnly, (req, res) => {
  const { period_start, period_end } = req.query;
  const db = getDb();
  const data = db.prepare(`
    SELECT i.id, i.invoice_number, i.created_at, i.period_start, i.period_end,
           i.total_hours, i.total_amount, i.amount_paid, i.status,
           i.project_id,
           p.name as project_name, p.po_number, p.project_type,
           c.id as customer_id, c.name as customer_name
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE DATE(i.created_at) BETWEEN ? AND ?
    ORDER BY i.created_at DESC
  `).all(period_start, period_end);

  const enriched = data.map(inv => {
    let engineerCost = 0;
    let engineers = [];

    if (inv.project_type === 'hourly') {
      const rows = db.prepare(`
        SELECT u.id as user_id, u.name as engineer_name, ep.pay_rate,
               SUM(te.hours) as hours
        FROM timesheet_entries te
        JOIN timesheets ts ON ts.id = te.timesheet_id
        JOIN users u ON u.id = ts.user_id
        LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
        WHERE ts.project_id = ? AND ts.status = 'approved'
          AND te.entry_date BETWEEN ? AND ?
        GROUP BY u.id
      `).all(inv.project_id, inv.period_start, inv.period_end);
      engineers = rows.map(r => ({ name: r.engineer_name, cost: (r.hours || 0) * (r.pay_rate || 0) }));
      engineerCost = engineers.reduce((s, e) => s + e.cost, 0);
    } else if (inv.project_type === 'fixed_monthly') {
      const rows = db.prepare(`
        SELECT u.id as user_id, u.name as engineer_name, ep.monthly_pay
        FROM engineer_projects ep
        JOIN users u ON u.id = ep.user_id
        WHERE ep.project_id = ?
      `).all(inv.project_id);
      engineers = rows.map(r => ({ name: r.engineer_name, cost: r.monthly_pay || 0 }));
      engineerCost = engineers.reduce((s, e) => s + e.cost, 0);
    } else if (inv.project_type === 'fixed_price') {
      const rows = db.prepare(`
        SELECT u.id as user_id, u.name as engineer_name, ep.total_payment
        FROM engineer_projects ep
        JOIN users u ON u.id = ep.user_id
        WHERE ep.project_id = ?
      `).all(inv.project_id);
      engineers = rows.map(r => ({ name: r.engineer_name, cost: r.total_payment || 0 }));
      engineerCost = engineers.reduce((s, e) => s + e.cost, 0);
    } else if (inv.project_type === 'piece_rate') {
      const rows = db.prepare(`
        SELECT u.name as engineer_name, SUM(ts.amount) as cost
        FROM timesheets ts
        JOIN users u ON u.id = ts.user_id
        WHERE ts.project_id = ? AND ts.status = 'approved'
          AND ts.week_ending BETWEEN ? AND ?
        GROUP BY u.id
      `).all(inv.project_id, inv.period_start, inv.period_end);
      engineers = rows.map(r => ({ name: r.engineer_name, cost: r.cost || 0 }));
      engineerCost = engineers.reduce((s, e) => s + e.cost, 0);
    }

    return { ...inv, engineer_cost: engineerCost, engineers };
  });

  res.json(enriched);
});

// Customer revenue roll-up: invoiced by invoice date, received by payment date.
// Historically imported invoices carry the import date in created_at, so their period_end stands in.
app.get('/api/reports/customer-revenue', auth, adminOnly, (req, res) => {
  const { period_start, period_end, customer_id } = req.query;
  const datePattern = /^\d{4}-\d{2}-\d{2}$/;
  if (!datePattern.test(period_start || '') || !datePattern.test(period_end || '')) {
    return res.status(400).json({ error: 'period_start and period_end are required (YYYY-MM-DD)' });
  }
  const customerFilter = customer_id ? parseInt(customer_id, 10) : null;
  if (customer_id && !Number.isInteger(customerFilter)) {
    return res.status(400).json({ error: 'customer_id must be a number' });
  }

  const db = getDb();
  const customerClause = customerFilter ? 'AND c.id = ?' : '';
  const rangeParams = customerFilter ? [period_start, period_end, customerFilter] : [period_start, period_end];

  const invoicedRows = db.prepare(`
    SELECT i.id as invoice_id, i.total_amount,
           c.id as customer_id, c.name as customer_name,
           p.id as project_id, p.name as project_name, p.po_number
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE i.voided_date IS NULL AND i.status != 'voided'
      AND (CASE WHEN i.notes LIKE 'Historical import%' THEN i.period_end ELSE DATE(i.created_at) END)
          BETWEEN ? AND ? ${customerClause}
  `).all(...rangeParams);
  const getInvoiceCost = createInvoiceCostCalculator(db);

  const recordedPayments = db.prepare(`
    SELECT c.id as customer_id, c.name as customer_name,
           p.id as project_id, p.name as project_name, p.po_number,
           SUM(pay.amount) as received
    FROM payments pay
    JOIN invoices i ON i.id = pay.invoice_id
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE i.voided_date IS NULL AND i.status != 'voided'
      AND DATE(pay.payment_date) BETWEEN ? AND ? ${customerClause}
    GROUP BY p.id
  `).all(...rangeParams);

  // Paid amounts with no payment record (e.g. historical imports) fall back to the invoice paid_date
  const unrecordedSql = `
    SELECT c.id as customer_id, c.name as customer_name,
           p.id as project_id, p.name as project_name, p.po_number,
           i.paid_date,
           i.amount_paid - COALESCE((SELECT SUM(amount) FROM payments WHERE invoice_id = i.id), 0) as unrecorded
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE i.voided_date IS NULL AND i.status != 'voided' AND i.amount_paid > 0 ${customerClause}
  `;
  const unrecordedRows = db.prepare(unrecordedSql)
    .all(...(customerFilter ? [customerFilter] : []))
    .filter(row => row.unrecorded > 0.01);

  const customers = new Map();
  const getProject = (row) => {
    if (!customers.has(row.customer_id)) {
      customers.set(row.customer_id, { customer_id: row.customer_id, customer_name: row.customer_name, projects: new Map() });
    }
    const projects = customers.get(row.customer_id).projects;
    if (!projects.has(row.project_id)) {
      projects.set(row.project_id, {
        project_id: row.project_id, project_name: row.project_name, po_number: row.po_number,
        invoice_count: 0, invoiced: 0, received: 0, engineer_cost: 0, uncosted_invoice_count: 0,
      });
    }
    return projects.get(row.project_id);
  };

  for (const row of invoicedRows) {
    const project = getProject(row);
    project.invoice_count += 1;
    project.invoiced += row.total_amount || 0;
    const cost = getInvoiceCost(row.invoice_id);
    if (cost === null) project.uncosted_invoice_count += 1;
    else project.engineer_cost += cost;
  }
  for (const row of recordedPayments) {
    getProject(row).received += row.received || 0;
  }
  let undatedReceived = 0;
  let undatedInvoiceCount = 0;
  for (const row of unrecordedRows) {
    const paidDate = (row.paid_date || '').slice(0, 10);
    if (!paidDate) {
      undatedReceived += row.unrecorded;
      undatedInvoiceCount += 1;
    } else if (paidDate >= period_start && paidDate <= period_end) {
      getProject(row).received += row.unrecorded;
    }
  }

  const round = (value) => Math.round(value * 100) / 100;
  const sumOf = (items, key) => items.reduce((s, item) => s + item[key], 0);
  const withMargin = (item) => ({ ...item, margin: round(item.invoiced - item.engineer_cost) });
  const customerList = [...customers.values()].map(customer => {
    const projects = [...customer.projects.values()]
      .map(p => withMargin({ ...p, invoiced: round(p.invoiced), received: round(p.received), engineer_cost: round(p.engineer_cost) }))
      .sort((a, b) => b.invoiced - a.invoiced || b.received - a.received);
    return withMargin({
      customer_id: customer.customer_id,
      customer_name: customer.customer_name,
      invoice_count: sumOf(projects, 'invoice_count'),
      invoiced: round(sumOf(projects, 'invoiced')),
      received: round(sumOf(projects, 'received')),
      engineer_cost: round(sumOf(projects, 'engineer_cost')),
      uncosted_invoice_count: sumOf(projects, 'uncosted_invoice_count'),
      projects,
    });
  }).sort((a, b) => a.customer_name.localeCompare(b.customer_name));

  const totals = withMargin({
    invoice_count: sumOf(customerList, 'invoice_count'),
    invoiced: round(sumOf(customerList, 'invoiced')),
    received: round(sumOf(customerList, 'received')),
    engineer_cost: round(sumOf(customerList, 'engineer_cost')),
    uncosted_invoice_count: sumOf(customerList, 'uncosted_invoice_count'),
  });

  // Engineer payments aren't tied to customers, so cash earned is only meaningful across all customers
  let cash = null;
  if (!customerFilter) {
    const paid = getEngineerPaymentsInPeriod(db, period_start, period_end);
    cash = {
      engineer_payments: round(paid.business),
      vendor_payments: round(paid.vendor),
      owner_payments_excluded: round(paid.owner),
      cash_earned: round(totals.received - paid.business - paid.vendor),
    };
  }

  res.json({
    period_start,
    period_end,
    customers: customerList,
    totals,
    cash,
    undated_received: round(undatedReceived),
    undated_invoice_count: undatedInvoiceCount,
  });
});

// Engineer payment reconciliation report
app.get('/api/reports/engineer-reconciliation', auth, adminOnly, (req, res) => {
  const { user_id, period_start, period_end } = req.query;
  if (!user_id || !period_start || !period_end) {
    return res.status(400).json({ error: 'user_id, period_start, and period_end are required' });
  }
  const db = getDb();

  const engineer = db.prepare('SELECT id, name, engineer_id FROM users WHERE id = ?').get(user_id);
  if (!engineer) return res.status(404).json({ error: 'Engineer not found' });

  // Get hourly/fixed_monthly work from timesheet_entries
  const hourlyWork = db.prepare(`
    SELECT p.id as project_id, p.name as project_name, p.project_type,
           ep.pay_rate, ep.monthly_pay, ep.total_payment,
           SUM(CASE WHEN ts.status = 'approved' THEN te.hours ELSE 0 END) as approved_hours,
           SUM(te.hours) as submitted_hours
    FROM timesheet_entries te
    JOIN timesheets ts ON ts.id = te.timesheet_id
    JOIN projects p ON p.id = ts.project_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.user_id = ? AND ts.status IN ('approved', 'submitted')
      AND te.entry_date BETWEEN ? AND ?
    GROUP BY p.id
    ORDER BY p.name
  `).all(user_id, period_start, period_end);

  // Get fixed_price submissions (these have no timesheet_entries, just an amount on the timesheet)
  const fixedPriceWork = db.prepare(`
    SELECT p.id as project_id, p.name as project_name, p.project_type,
           ts.status, ts.amount,
           ep.pay_rate, ep.total_payment
    FROM timesheets ts
    JOIN projects p ON p.id = ts.project_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.user_id = ? AND ts.status IN ('approved', 'submitted')
      AND p.project_type IN ('fixed_price', 'piece_rate')
      AND ts.week_ending BETWEEN ? AND ?
    ORDER BY p.name, ts.week_ending
  `).all(user_id, period_start, period_end);

  // Count distinct months for fixed_monthly calculation
  const startDate = new Date(period_start + 'T00:00:00');
  const endDate = new Date(period_end + 'T00:00:00');
  const monthsInPeriod = (endDate.getFullYear() - startDate.getFullYear()) * 12 + (endDate.getMonth() - startDate.getMonth()) + 1;

  const workLines = [];

  // Add hourly/fixed_monthly work
  for (const row of hourlyWork) {
    let amountOwed = 0;
    let submittedAmountOwed = 0;
    let fixedAmount = 0;
    if (row.project_type === 'hourly') {
      amountOwed = (row.approved_hours || 0) * (row.pay_rate || 0);
      submittedAmountOwed = (row.submitted_hours || 0) * (row.pay_rate || 0);
    } else if (row.project_type === 'fixed_monthly') {
      fixedAmount = (row.monthly_pay || 0) * monthsInPeriod;
      amountOwed = fixedAmount;
      submittedAmountOwed = fixedAmount;
    }
    workLines.push({
      project_name: row.project_name,
      project_type: row.project_type,
      approved_hours: row.approved_hours || 0,
      submitted_hours: row.submitted_hours || 0,
      pay_rate: row.pay_rate || 0,
      monthly_pay: row.monthly_pay || 0,
      fixed_amount: fixedAmount,
      amount_owed: amountOwed,
      submitted_amount_owed: submittedAmountOwed,
    });
  }

  // Add fixed_price submissions (grouped by project, summing amounts)
  const fixedByProject = {};
  for (const row of fixedPriceWork) {
    if (!fixedByProject[row.project_id]) {
      fixedByProject[row.project_id] = { ...row, total_submitted: 0, total_approved: 0 };
    }
    fixedByProject[row.project_id].total_submitted += (row.amount || 0);
    if (row.status === 'approved') {
      fixedByProject[row.project_id].total_approved += (row.amount || 0);
    }
  }

  // Don't duplicate if already captured via timesheet_entries
  const hourlyProjectIds = new Set(hourlyWork.map(r => r.project_id));
  for (const fp of Object.values(fixedByProject)) {
    if (hourlyProjectIds.has(fp.project_id)) continue;
    workLines.push({
      project_name: fp.project_name,
      project_type: 'fixed_price',
      approved_hours: 0,
      submitted_hours: 0,
      pay_rate: 0,
      monthly_pay: 0,
      fixed_amount: fp.total_submitted,
      amount_owed: fp.total_approved,
      submitted_amount_owed: fp.total_submitted,
    });
  }

  // Get all payments made to this engineer in the period
  const payments = db.prepare(`
    SELECT id, amount, payment_date, payment_type, payment_method, reference_number, notes, period_start, period_end
    FROM engineer_payments
    WHERE user_id = ?
      AND (
        (period_start IS NOT NULL AND period_start BETWEEN ? AND ?)
        OR (period_start IS NULL AND payment_date BETWEEN ? AND ?)
      )
    ORDER BY payment_date
  `).all(user_id, period_start, period_end, period_start, period_end);

  const totalOwed = workLines.reduce((s, w) => s + w.amount_owed, 0);
  const totalSubmittedOwed = workLines.reduce((s, w) => s + w.submitted_amount_owed, 0);
  const totalPaid = payments.reduce((s, p) => s + p.amount, 0);
  const historicalPaid = payments.filter(p => p.notes && p.notes.includes('Historical import')).reduce((s, p) => s + p.amount, 0);
  const activePaid = totalPaid - historicalPaid;

  res.json({
    engineer,
    period_start,
    period_end,
    work: workLines,
    payments,
    total_owed: totalOwed,
    total_submitted_owed: totalSubmittedOwed,
    total_paid: totalPaid,
    historical_paid: historicalPaid,
    active_paid: activePaid,
    balance: totalSubmittedOwed - activePaid,
  });
});

// Overpayment summary — mirrors reconciliation logic for full-year balance
app.get('/api/reports/overpayments', auth, adminOnly, (req, res) => {
  const db = getDb();
  const year = req.query.year || new Date().getFullYear();
  const periodStart = `${year}-01-01`;
  const periodEnd = `${year}-12-31`;

  const allEngineers = db.prepare("SELECT id, name, engineer_id, holiday_pay_eligible, holiday_pay_rate, holiday_pay_rates, holiday_pay_end_date FROM users WHERE role = 'engineer'").all();
  const holidays = db.prepare('SELECT name, date, hours FROM holidays WHERE date BETWEEN ? AND ?').all(periodStart, periodEnd);
  const overpayments = [];

  for (const engineer of allEngineers) {
    // Per-timesheet hourly work with OT support
    const hourlyTimesheets = db.prepare(`
      SELECT ts.id as ts_id, ts.ot_hours as ts_ot_hours,
             p.id as project_id, p.project_type, p.overtime_type, p.requires_daily_logs,
             ep.pay_rate, ep.ot_pay_rate, ep.monthly_pay
      FROM timesheets ts
      JOIN projects p ON p.id = ts.project_id
      LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
      WHERE ts.user_id = ? AND ts.status IN ('approved', 'submitted')
        AND p.project_type IN ('hourly', 'fixed_monthly')
        AND ts.id IN (
          SELECT DISTINCT te2.timesheet_id FROM timesheet_entries te2
          WHERE te2.entry_date BETWEEN ? AND ? AND te2.hours > 0
        )
    `).all(engineer.id, periodStart, periodEnd);

    const fixedPriceWork = db.prepare(`
      SELECT p.id as project_id, ts.amount
      FROM timesheets ts
      JOIN projects p ON p.id = ts.project_id
      WHERE ts.user_id = ? AND ts.status IN ('approved', 'submitted')
        AND p.project_type IN ('fixed_price', 'piece_rate')
        AND ts.week_ending BETWEEN ? AND ?
    `).all(engineer.id, periodStart, periodEnd);

    const startDate = new Date(periodStart + 'T00:00:00');
    const endDate = new Date(periodEnd + 'T00:00:00');
    const monthsInPeriod = (endDate.getFullYear() - startDate.getFullYear()) * 12 + (endDate.getMonth() - startDate.getMonth()) + 1;

    let totalOwed = 0;
    const hourlyProjectIds = new Set();
    const monthlyProjectsCounted = new Set();
    const hourlyPayByLine = new Map();
    for (const ts of hourlyTimesheets) {
      hourlyProjectIds.add(ts.project_id);
      if (ts.project_type === 'fixed_monthly') {
        if (!monthlyProjectsCounted.has(ts.project_id)) {
          totalOwed += (ts.monthly_pay || 0) * monthsInPeriod;
          monthlyProjectsCounted.add(ts.project_id);
        }
        continue;
      }
      // Hourly — calculate with OT, month by month like the payroll report
      const entries = db.prepare(
        'SELECT entry_date, hours FROM timesheet_entries WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ? AND hours > 0'
      ).all(ts.ts_id, periodStart, periodEnd);
      const entriesByMonth = entries.reduce((byMonth, entry) => {
        const month = entry.entry_date.slice(0, 7);
        return byMonth.set(month, [...(byMonth.get(month) || []), entry]);
      }, new Map());

      const payRate = ts.pay_rate || 0;
      const otPayRate = ts.ot_pay_rate || 0;
      const otType = ts.overtime_type;
      const isMonthlyTs = ts.requires_daily_logs === 0;

      for (const [month, monthEntries] of entriesByMonth) {
        const totalHrs = monthEntries.reduce((s, e) => s + (e.hours || 0), 0);
        if (totalHrs <= 0) continue;
        let regularHrs = totalHrs, otHrs = 0;

        if (isMonthlyTs) {
          if (ts.ts_ot_hours > 0 && otPayRate > 0) {
            otHrs = ts.ts_ot_hours;
            regularHrs = totalHrs - otHrs;
          }
        } else if (otType === 'weekly_40' && totalHrs > 40 && otPayRate > 0) {
          regularHrs = 40;
          otHrs = totalHrs - 40;
        } else if (otType === 'daily_8' && otPayRate > 0) {
          regularHrs = 0; otHrs = 0;
          for (const e of monthEntries) {
            const h = e.hours || 0;
            regularHrs += Math.min(h, 8);
            otHrs += Math.max(0, h - 8);
          }
        }
        const lineKey = `${ts.project_id}|${month}`;
        hourlyPayByLine.set(lineKey, (hourlyPayByLine.get(lineKey) || 0) + (regularHrs * payRate) + (otHrs * otPayRate));
      }
    }
    // Payroll rounds each project's pay per month, half cents up to the engineer (pay-rounding.js)
    for (const linePay of hourlyPayByLine.values()) {
      totalOwed += roundPayToCents(linePay);
    }
    for (const fp of fixedPriceWork) {
      if (hourlyProjectIds.has(fp.project_id)) continue;
      totalOwed += (fp.amount || 0);
    }

    for (const line of holidayPay.getPayLines(engineer, holidays)) {
      totalOwed += line.pay;
    }

    const today = new Date().toISOString().split('T')[0];
    const totalPaid = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total
      FROM engineer_payments
      WHERE user_id = ?
        AND (
          (period_start IS NOT NULL AND period_start BETWEEN ? AND ? AND period_end <= ?)
          OR (period_start IS NULL AND payment_date BETWEEN ? AND ?)
        )
        AND (notes IS NULL OR notes NOT LIKE '%Historical import%')
    `).get(engineer.id, periodStart, periodEnd, today, periodStart, periodEnd).total;

    const writeoffTotal = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total
      FROM overpayment_writeoffs
      WHERE user_id = ? AND year = ?
    `).get(engineer.id, year).total;

    const balance = totalOwed - totalPaid + writeoffTotal;
    if (balance < -0.01) {
      overpayments.push({
        engineer_id: engineer.id,
        engineer_name: engineer.name,
        engineer_code: engineer.engineer_id,
        total_owed: totalOwed,
        total_paid: totalPaid,
        total_overpaid: Math.abs(balance),
        writeoff_total: writeoffTotal,
      });
    }
  }

  res.json(overpayments);
});

app.post('/api/reports/overpayment-writeoff', auth, adminOnly, lockClosedYear.writeoff, (req, res) => {
  const db = getDb();
  const { user_id, amount, reason, year } = req.body;
  if (!user_id || !amount || !reason) {
    return res.status(400).json({ error: 'user_id, amount, and reason are required' });
  }
  const writeoffYear = year || new Date().getFullYear();
  db.prepare('INSERT INTO overpayment_writeoffs (user_id, amount, reason, year) VALUES (?, ?, ?, ?)').run(user_id, amount, reason, writeoffYear);
  res.json({ success: true });
});

// Engineer earnings report (accessible by engineers for their own data)
app.get('/api/reports/my-earnings', auth, (req, res) => {
  const db = getDb();
  const { year, start_date, end_date } = req.query;

  let dateStart, dateEnd;
  if (start_date && end_date) {
    dateStart = start_date;
    dateEnd = end_date;
  } else {
    const targetYear = year || new Date().getFullYear();
    dateStart = `${targetYear}-01-01`;
    dateEnd = `${targetYear}-12-31`;
  }

  // Get all timesheets for this engineer in the date range
  // Support both hourly (week_ending) and fixed price/piece rate (period_end) timesheets
  const rawTimesheets = db.prepare(`
    SELECT ts.id, ts.week_ending, ts.status, ts.period_start, ts.period_end, ts.percentage, ts.amount as fixed_amount,
           ts.ot_hours as ts_ot_hours, ts.units, p.requires_daily_logs,
           p.id as project_id, p.name as project_name, p.project_type, p.overtime_type, c.name as customer_name,
           COALESCE(SUM(CASE WHEN te.entry_date BETWEEN ? AND ? THEN te.hours ELSE 0 END), 0) as total_hours,
           ep.pay_rate, ep.ot_pay_rate, ep.total_payment, ep.monthly_pay, ep.monthly_bill
    FROM timesheets ts
    JOIN projects p ON p.id = ts.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.user_id = ?
    AND (
      (p.project_type NOT IN ('fixed_price', 'piece_rate') AND EXISTS (
        SELECT 1 FROM timesheet_entries te2 WHERE te2.timesheet_id = ts.id AND te2.entry_date BETWEEN ? AND ?
      ))
      OR (p.project_type IN ('fixed_price', 'piece_rate') AND (
        ts.week_ending BETWEEN ? AND ?
        OR (ts.period_end IS NOT NULL AND ts.period_end BETWEEN ? AND ?)
      ))
    )
    GROUP BY ts.id
    ORDER BY p.name, ts.week_ending, ts.period_end
  `).all(dateStart, dateEnd, req.user.id, dateStart, dateEnd, dateStart, dateEnd, dateStart, dateEnd);

  const timesheets = rawTimesheets.map(ts => {
    let amount;
    let regularHrs = ts.total_hours || 0, otHrs = 0;
    if (ts.project_type === 'piece_rate') {
      amount = ts.fixed_amount || 0;
    } else if (ts.project_type === 'fixed_price') {
      amount = ts.fixed_amount || 0;
    } else if (ts.project_type === 'fixed_monthly') {
      amount = ts.monthly_pay || 0;
    } else {
      const payRate = ts.pay_rate || 0;
      const otPayRate = ts.ot_pay_rate || 0;
      const otType = ts.overtime_type;
      const isMonthlyTs = ts.project_type !== 'fixed_price' && ts.requires_daily_logs === 0;
      regularHrs = ts.total_hours; otHrs = 0;

      if (isMonthlyTs) {
        if (ts.ts_ot_hours > 0 && otPayRate > 0) {
          otHrs = ts.ts_ot_hours;
          regularHrs = ts.total_hours - otHrs;
        }
      } else if (otType === 'weekly_40' && ts.total_hours > 40 && otPayRate > 0) {
        regularHrs = 40;
        otHrs = ts.total_hours - 40;
      } else if (otType === 'daily_8' && otPayRate > 0) {
        const entries = db.prepare('SELECT hours FROM timesheet_entries WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ?').all(ts.id, dateStart, dateEnd);
        regularHrs = 0; otHrs = 0;
        for (const e of entries) {
          const h = e.hours || 0;
          regularHrs += Math.min(h, 8);
          otHrs += Math.max(0, h - 8);
        }
      }
      amount = regularHrs * payRate + otHrs * otPayRate;
    }
    return { ...ts, amount, regular_hours: regularHrs, ot_hours: otHrs };
  });

  // Calculate totals
  const approvedSheets = timesheets.filter(t => t.status === 'approved');
  const totalHours = approvedSheets.reduce((s, t) => s + (t.total_hours || 0), 0);
  const totalEarnings = approvedSheets.reduce((s, t) => s + (t.amount || 0), 0);
  const pendingHours = timesheets.filter(t => t.status !== 'approved').reduce((s, t) => s + (t.total_hours || 0), 0);
  const pendingAmount = timesheets.filter(t => t.status !== 'approved').reduce((s, t) => s + (t.amount || 0), 0);

  // Group by project for the report view
  const byProject = {};
  for (const ts of timesheets) {
    if (!byProject[ts.project_id]) {
      byProject[ts.project_id] = {
        project_name: ts.project_name,
        customer_name: ts.customer_name,
        project_type: ts.project_type,
        timesheets: [],
        total_hours: 0,
        total_amount: 0
      };
    }
    byProject[ts.project_id].timesheets.push(ts);
    if (ts.status === 'approved') {
      byProject[ts.project_id].total_hours += ts.total_hours || 0;
      byProject[ts.project_id].total_amount += ts.amount || 0;
    }
  }

  const safeTimesheets = timesheets.map(({ monthly_bill, total_payment, fixed_amount, ts_ot_hours, requires_daily_logs, overtime_type, ...safe }) => safe);

  const paid = getEarningsPayments(db, req.user.id, dateStart, dateEnd);

  res.json({
    start_date: dateStart,
    end_date: dateEnd,
    timesheets: safeTimesheets,
    byProject: Object.values(byProject),
    payments: paid.payments,
    payments_basis: paid.basis,
    summary: {
      total_paid: paid.total_paid,
      total_hours: totalHours,
      total_earnings: totalEarnings,
      pending_hours: pendingHours,
      pending_amount: pendingAmount
    }
  });
});

// Hours Summary: hours per engineer per project for a date range (uses individual entry dates)
app.get('/api/reports/hours-summary', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { period_start, period_end } = req.query;
  if (!period_start || !period_end) {
    return res.status(400).json({ error: 'period_start and period_end are required' });
  }
  const rows = db.prepare(`
    SELECT u.id as user_id, u.name as engineer_name,
           p.id as project_id, p.name as project_name,
           c.id as customer_id, c.name as customer_name,
           p.project_type,
           COALESCE(SUM(te.hours), 0) as total_hours,
           COUNT(DISTINCT ts.id) as timesheet_count,
           COALESCE(SUM(CASE WHEN ts.status IN ('submitted', 'approved') THEN te.hours ELSE 0 END), 0) as submitted_hours,
           COUNT(DISTINCT CASE WHEN ts.status IN ('submitted', 'approved') THEN ts.id END) as submitted_count,
           COALESCE(SUM(CASE WHEN ts.status = 'draft' THEN te.hours ELSE 0 END), 0) as draft_hours,
           COUNT(DISTINCT CASE WHEN ts.status = 'draft' THEN ts.id END) as draft_count
    FROM timesheet_entries te
    JOIN timesheets ts ON ts.id = te.timesheet_id
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE te.entry_date >= ? AND te.entry_date <= ?
      AND te.hours > 0
      AND ts.status IN ('draft', 'submitted', 'approved')
    GROUP BY u.id, p.id
    ORDER BY u.name, p.name
  `).all(period_start, period_end);
  res.json(rows);
});

app.get('/api/reports/project-budget', auth, adminOnly, (req, res) => {
  const db = getDb();
  const data = db.prepare(`
    SELECT p.id, p.name as project_name, p.po_number, p.project_type, p.status,
           CASE WHEN p.project_type = 'fixed_price' THEN p.total_cost ELSE p.po_amount END as po_amount,
           c.name as customer_name,
           cc.name as contact_name,
           COALESCE(SUM(te.hours), 0) as total_hours,
           COALESCE((SELECT SUM(i.total_amount) FROM invoices i
             WHERE i.project_id = p.id AND i.voided_date IS NULL), 0) as amount_billed,
           CASE WHEN p.project_type = 'fixed_price' THEN p.total_cost ELSE p.po_amount END
             - COALESCE((SELECT SUM(i.total_amount) FROM invoices i
             WHERE i.project_id = p.id AND i.voided_date IS NULL), 0) as remaining,
           (SELECT GROUP_CONCAT(DISTINCT u.name) FROM engineer_projects ep2
             JOIN users u ON u.id = ep2.user_id WHERE ep2.project_id = p.id) as engineers,
           (SELECT ep3.bill_rate FROM engineer_projects ep3 WHERE ep3.project_id = p.id LIMIT 1) as bill_rate
    FROM projects p
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN customer_contacts cc ON p.contact_id = cc.id
    LEFT JOIN timesheets ts ON ts.project_id = p.id AND ts.status = 'approved'
    LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
    GROUP BY p.id
    ORDER BY c.name, p.name
  `).all();

  const result = data.map(row => {
    let hours_remaining = null;
    if (row.project_type !== 'fixed_price' && row.bill_rate && row.bill_rate > 0 && row.po_amount > 0) {
      const totalHoursBudget = row.po_amount / row.bill_rate;
      hours_remaining = totalHoursBudget - (row.total_hours || 0);
    }
    return { ...row, hours_remaining };
  });

  res.json(result);
});

// Email project budget report
app.post('/api/reports/project-budget/email', auth, adminOnly, async (req, res) => {
  const db = getDb();
  const { to, rows, totals, filters } = req.body;
  if (!to) return res.status(400).json({ error: 'Recipient email is required' });

  const settings = {};
  db.prepare("SELECT key, value FROM settings").all().forEach(s => { settings[s.key] = s.value; });
  if (!settings.smtp_email || !settings.smtp_password) {
    return res.status(400).json({ error: 'Email not configured. Set up SMTP in Settings.' });
  }

  const formatCurrency = (amt) => `$${(amt || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  const filterDesc = [filters.customer, filters.contact, filters.engineer].filter(Boolean).join(' / ') || 'All Projects';

  const tableRows = rows.map(row => {
    const pct = row.po_amount > 0 ? ((row.amount_billed / row.po_amount) * 100).toFixed(0) : '0';
    return `<tr>
      <td style="padding:6px 8px;border:1px solid #ddd;">${row.project_name}</td>
      <td style="padding:6px 8px;border:1px solid #ddd;">${row.customer_name}</td>
      <td style="padding:6px 8px;border:1px solid #ddd;">${row.contact_name || '—'}</td>
      <td style="padding:6px 8px;border:1px solid #ddd;">${row.po_number || '—'}</td>
      <td style="padding:6px 8px;border:1px solid #ddd;text-align:right;">${formatCurrency(row.po_amount)}</td>
      <td style="padding:6px 8px;border:1px solid #ddd;text-align:right;">${(row.total_hours || 0).toFixed(2)}</td>
      <td style="padding:6px 8px;border:1px solid #ddd;text-align:right;">${row.hours_remaining !== null ? row.hours_remaining.toFixed(2) : '—'}</td>
      <td style="padding:6px 8px;border:1px solid #ddd;text-align:right;">${formatCurrency(row.amount_billed)}</td>
      <td style="padding:6px 8px;border:1px solid #ddd;text-align:right;${row.remaining < 0 ? 'color:#dc2626;' : ''}">${formatCurrency(row.remaining)}</td>
      <td style="padding:6px 8px;border:1px solid #ddd;text-align:center;">${pct}%</td>
    </tr>`;
  }).join('');

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:900px;margin:0 auto;">
      <h2 style="color:#1e3a5f;">Project Budget Report</h2>
      <p style="color:#64748b;">Filter: ${filterDesc} | Generated: ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}</p>
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead>
          <tr style="background:#1e3a5f;color:white;">
            <th style="padding:8px;text-align:left;">Project</th>
            <th style="padding:8px;text-align:left;">Customer</th>
            <th style="padding:8px;text-align:left;">Contact</th>
            <th style="padding:8px;text-align:left;">PO #</th>
            <th style="padding:8px;text-align:right;">PO Amount</th>
            <th style="padding:8px;text-align:right;">Hours Used</th>
            <th style="padding:8px;text-align:right;">Hours Rem.</th>
            <th style="padding:8px;text-align:right;">Billed</th>
            <th style="padding:8px;text-align:right;">Remaining</th>
            <th style="padding:8px;text-align:center;">Usage</th>
          </tr>
        </thead>
        <tbody>${tableRows}</tbody>
        <tfoot>
          <tr style="background:#f0f0f0;font-weight:bold;">
            <td colspan="4" style="padding:8px;border:1px solid #ddd;">Totals (${rows.length} projects)</td>
            <td style="padding:8px;border:1px solid #ddd;text-align:right;">${formatCurrency(totals.po)}</td>
            <td style="padding:8px;border:1px solid #ddd;"></td>
            <td style="padding:8px;border:1px solid #ddd;"></td>
            <td style="padding:8px;border:1px solid #ddd;text-align:right;">${formatCurrency(totals.billed)}</td>
            <td style="padding:8px;border:1px solid #ddd;text-align:right;${totals.remaining < 0 ? 'color:#dc2626;' : ''}">${formatCurrency(totals.remaining)}</td>
            <td style="padding:8px;border:1px solid #ddd;"></td>
          </tr>
        </tfoot>
      </table>
      <p style="color:#94a3b8;font-size:12px;margin-top:20px;">Sent from ${settings.company_name || 'TimeTracker'}</p>
    </div>
  `;

  try {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: settings.smtp_email, pass: settings.smtp_password },
    });
    await transporter.sendMail({
      from: settings.smtp_email,
      to,
      subject: `Project Budget Report — ${filterDesc} — ${new Date().toLocaleDateString('en-US')}`,
      html,
    });
    res.json({ success: true, message: `Report emailed to ${to}` });
  } catch (err) {
    res.status(500).json({ error: 'Failed to send email: ' + err.message });
  }
});

// Contract hours report - shows remaining hours (single engineer) or dollars (multiple)
app.get('/api/reports/contract-hours', auth, adminOnly, (req, res) => {
  const db = getDb();

  // Get all active hourly projects with their budget info
  const projects = db.prepare(`
    SELECT p.id, p.name as project_name, p.po_number, p.po_amount, p.project_type,
           c.name as customer_name,
           COALESCE((SELECT SUM(te.hours) FROM timesheet_entries te
                     JOIN timesheets ts ON ts.id = te.timesheet_id
                     WHERE ts.project_id = p.id AND ts.status = 'approved'), 0) as hours_billed,
           COALESCE((SELECT SUM(i.total_amount) FROM invoices i
                     WHERE i.project_id = p.id AND i.voided_date IS NULL), 0) as amount_billed
    FROM projects p
    JOIN customers c ON c.id = p.customer_id
    WHERE p.status = 'active' AND p.project_type = 'hourly'
    ORDER BY c.name, p.name
  `).all();

  // For each project, get assigned engineers
  const result = projects.map(p => {
    const engineers = db.prepare(`
      SELECT ep.user_id, u.name as engineer_name, ep.bill_rate
      FROM engineer_projects ep
      JOIN users u ON u.id = ep.user_id
      WHERE ep.project_id = ?
    `).all(p.id);

    const engineerCount = engineers.length;
    const remaining_dollars = p.po_amount - p.amount_billed;

    let remaining_hours = null;
    let single_engineer = null;
    let bill_rate = null;

    if (engineerCount === 1 && engineers[0].bill_rate > 0) {
      bill_rate = engineers[0].bill_rate;
      remaining_hours = remaining_dollars / bill_rate;
      single_engineer = engineers[0].engineer_name;
    }

    return {
      ...p,
      engineer_count: engineerCount,
      engineers: engineers.map(e => e.engineer_name).join(', '),
      single_engineer,
      bill_rate,
      remaining_dollars,
      remaining_hours
    };
  });

  res.json(result);
});

app.get('/api/reports/overdue-invoices', auth, adminOnly, (req, res) => {
  const db = getDb();
  res.json(pastDueStatement.getOpenInvoicesWithAging(db));
});

// ─── PAST-DUE STATEMENTS ──────────────────────────────────────────────────────

function getSettingsMap(db) {
  const settings = {};
  db.prepare('SELECT key, value FROM settings').all().forEach(row => { settings[row.key] = row.value; });
  return settings;
}

function loadPastDueStatement(db, customerId) {
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) return null;
  const settings = getSettingsMap(db);
  const invoices = pastDueStatement.getPastDueInvoices(db, customer.id);
  return { customer, invoices, settings };
}

app.get('/api/past-due-statements/last-sent', auth, adminOnly, (req, res) => {
  res.json(pastDueStatement.getLastStatementSends(getDb()));
});

app.get('/api/customers/:id/past-due-statement', auth, adminOnly, (req, res) => {
  const db = getDb();
  const statement = loadPastDueStatement(db, Number(req.params.id));
  if (!statement) return res.status(404).json({ error: 'Customer not found' });
  const { customer, invoices, settings } = statement;
  const recipients = pastDueStatement.getDefaultRecipients(db, customer, invoices, settings);
  res.json({
    customer: { id: customer.id, name: customer.name, currency_symbol: customer.currency_symbol || '$' },
    invoices: invoices.map(({ id, invoice_number, project_name, due_date, days_overdue, balance }) => ({ id, invoice_number, project_name, due_date, days_overdue, balance })),
    total_past_due: invoices.reduce((sum, invoice) => sum + invoice.balance, 0),
    recipients,
    html: pastDueStatement.buildStatementHtml({ customer, invoices, settings, note: req.query.note || '' }),
  });
});

app.post('/api/customers/:id/past-due-statement/send', auth, adminOnly, async (req, res) => {
  const db = getDb();
  const statement = loadPastDueStatement(db, Number(req.params.id));
  if (!statement) return res.status(404).json({ error: 'Customer not found' });
  const { customer, invoices, settings } = statement;

  if (!settings.smtp_email || !settings.smtp_password) {
    return res.status(400).json({ error: 'Email not configured. Set up SMTP in Settings.' });
  }
  if (invoices.length === 0) {
    return res.status(400).json({ error: `${customer.name} has no past due invoices.` });
  }

  const toList = pastDueStatement.parseEmailList(req.body.to);
  const ccList = pastDueStatement.parseEmailList(req.body.cc);
  const invalid = pastDueStatement.findInvalidEmails([...toList, ...ccList]);
  if (toList.length === 0) return res.status(400).json({ error: 'Enter at least one recipient email.' });
  if (invalid.length > 0) return res.status(400).json({ error: `Not a valid email address: ${invalid.join(', ')}` });

  const note = String(req.body.note || '');
  if (note.length > pastDueStatement.MAX_NOTE_LENGTH) {
    return res.status(400).json({ error: `Note is too long (maximum ${pastDueStatement.MAX_NOTE_LENGTH} characters).` });
  }
  const attachInvoices = req.body.attach_invoices !== false;

  try {
    const attachments = [];
    const browser = await invoicePdf.launchPdfBrowser();
    try {
      const statementHtml = pastDueStatement.buildStatementHtml({ customer, invoices, settings, note });
      attachments.push({
        filename: pastDueStatement.buildStatementFilename(customer),
        content: await invoicePdf.renderPdf(browser, statementHtml, pastDueStatement.STATEMENT_PDF_OPTIONS),
        contentType: 'application/pdf',
      });
      if (attachInvoices) {
        for (const pastDue of invoices) {
          const invoice = invoicePdf.getInvoiceForEmail(db, pastDue.id);
          const { html, filename } = invoicePdf.buildInvoicePdf(db, invoice, settings);
          attachments.push({ filename, content: await invoicePdf.renderPdf(browser, html), contentType: 'application/pdf' });
        }
      }
    } finally {
      await browser.close();
    }

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: settings.smtp_email, pass: settings.smtp_password },
    });
    await transporter.sendMail({
      from: settings.smtp_email,
      to: toList.join(', '),
      cc: ccList.length > 0 ? ccList.join(', ') : undefined,
      subject: `Past Due Statement from ${settings.company_name || 'UTech TimeTracker'} - ${customer.name}`,
      html: pastDueStatement.buildStatementEmailHtml({ customer, invoices, settings, note }),
      attachments,
    });

    const totalPastDue = invoices.reduce((sum, invoice) => sum + invoice.balance, 0);
    pastDueStatement.recordStatementSend(db, { customerId: customer.id, recipient: toList.join(', '), cc: ccList, invoices, totalPastDue, note });

    const attachedCopies = attachInvoices ? ` with ${invoices.length} invoice cop${invoices.length === 1 ? 'y' : 'ies'}` : '';
    res.json({ success: true, message: `Statement emailed to ${toList.join(', ')}${ccList.length ? ` (CC: ${ccList.join(', ')})` : ''}${attachedCopies}` });
  } catch (err) {
    console.error('Failed to send past-due statement:', err);
    res.status(500).json({ error: 'Failed to send statement: ' + err.message });
  }
});

// ─── ENGINEER PROFITABILITY REPORT ────────────────────────────────────────────

// Projects with a PO, each with its assigned engineers so the report can filter by engineer
app.get('/api/reports/po-history/projects', auth, adminOnly, (req, res) => {
  const db = getDb();
  const projects = db.prepare(`
    SELECT p.id, p.name, p.po_number, p.status, c.name as customer_name
    FROM projects p
    JOIN customers c ON c.id = p.customer_id
    WHERE p.po_number IS NOT NULL AND p.po_number != ''
    ORDER BY c.name, p.name
  `).all();
  const assignments = db.prepare(`
    SELECT ep.project_id, u.id, u.name
    FROM engineer_projects ep
    JOIN users u ON u.id = ep.user_id
    ORDER BY u.name
  `).all();

  const engineersByProject = new Map();
  for (const { project_id: projectId, id, name } of assignments) {
    engineersByProject.set(projectId, [...(engineersByProject.get(projectId) || []), { id, name }]);
  }
  res.json(projects.map(project => ({ ...project, engineers: engineersByProject.get(project.id) || [] })));
});

app.get('/api/reports/po-history', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { project_id } = req.query;
  if (!project_id) {
    return res.status(400).json({ error: 'project_id is required' });
  }

  const project = db.prepare(`
    SELECT p.*, c.name as customer_name
    FROM projects p
    JOIN customers c ON c.id = p.customer_id
    WHERE p.id = ?
  `).get(project_id);
  if (!project) {
    return res.status(404).json({ error: 'Project not found' });
  }

  const invoices = db.prepare(`
    SELECT i.id, i.invoice_number, i.period_start, i.period_end, i.total_hours, i.total_amount,
           i.amount_paid, i.status, i.paid_date, i.voided_date, i.notes, i.created_at
    FROM invoices i
    WHERE i.project_id = ? AND i.voided_date IS NULL
    ORDER BY i.period_start, i.created_at
  `).all(project_id);

  const payments = db.prepare(`
    SELECT p.*, i.invoice_number
    FROM payments p
    JOIN invoices i ON i.id = p.invoice_id
    WHERE i.project_id = ? AND i.voided_date IS NULL
    ORDER BY p.payment_date
  `).all(project_id);

  const engineers = db.prepare(`
    SELECT ep.*, u.name as engineer_name
    FROM engineer_projects ep
    JOIN users u ON u.id = ep.user_id
    WHERE ep.project_id = ?
    ORDER BY u.name
  `).all(project_id);

  const totalInvoiced = invoices.reduce((s, i) => s + (i.total_amount || 0), 0);
  const totalPaid = payments.reduce((s, p) => s + (p.amount || 0), 0);
  const budget = project.project_type === 'fixed_price' ? (project.total_cost || 0) : (project.po_amount || 0);

  res.json({
    project: {
      id: project.id,
      name: project.name,
      po_number: project.po_number,
      customer_name: project.customer_name,
      project_type: project.project_type,
      status: project.status,
      budget,
      total_invoiced: totalInvoiced,
      total_paid: totalPaid,
      remaining: budget > 0 ? budget - totalInvoiced : null,
    },
    invoices,
    payments,
    engineers,
  });
});

// Every individual charge against one PO: days worked, or submissions for fixed-price / piece-rate
app.get('/api/reports/po-charges', auth, adminOnly, (req, res) => {
  try {
    res.json(poCharges.getPoCharges(getDb(), poCharges.readChargeFilters(req.query)));
  } catch (error) {
    if (error instanceof poCharges.PoChargesError) return res.status(400).json({ error: error.message });
    console.error('PO charges report failed:', error);
    res.status(500).json({ error: 'Could not load the PO charges.' });
  }
});

const STATEMENT_ERRORS = {
  project_not_found: [404, 'Project not found'],
  not_hourly: [400, 'The engineer statement covers hourly projects only.'],
  not_assigned: [400, 'That engineer is not assigned to this project.'],
};

app.get('/api/reports/engineer-statement/options', auth, adminOnly, (req, res) => {
  res.json(engineerStatement.listStatementOptions(getDb()));
});

function sendStatement(res, userId, projectId, view = (statement) => statement) {
  if (!Number.isInteger(userId) || !Number.isInteger(projectId)) {
    return res.status(400).json({ error: 'user_id and project_id are required' });
  }
  const statement = engineerStatement.getEngineerStatement(getDb(), userId, projectId);
  if (statement.error) {
    const [status, message] = STATEMENT_ERRORS[statement.error];
    return res.status(status).json({ error: message });
  }
  res.json(view(statement));
}

app.get('/api/reports/engineer-statement', auth, adminOnly, (req, res) => {
  sendStatement(res, Number(req.query.user_id), Number(req.query.project_id));
});

// The signed-in engineer's own statements, without bill rates or PO dollars
app.get('/api/my/engineer-statement/projects', auth, (req, res) => {
  const [mine] = engineerStatement.listStatementOptions(getDb(), req.user.id);
  res.json(mine ? mine.projects : []);
});

app.get('/api/my/engineer-statement', auth, (req, res) => {
  sendStatement(res, req.user.id, Number(req.query.project_id), engineerStatement.toEngineerView);
});

app.get('/api/reports/profitability', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { period_start, period_end } = req.query;
  if (!period_start || !period_end) {
    return res.status(400).json({ error: 'period_start and period_end are required' });
  }

  // Hourly: per-timesheet query to handle OT correctly
  const hourlyTsRows = db.prepare(`
    SELECT ts.id as ts_id, ts.ot_hours as ts_ot_hours,
           u.id as engineer_id, u.name as engineer_name, u.engineer_id as engineer_code,
           p.id as project_id, p.name as project_name, p.project_type,
           p.overtime_type, p.requires_daily_logs,
           c.id as customer_id, c.name as customer_name,
           ep.pay_rate, ep.bill_rate, ep.ot_pay_rate, ep.ot_bill_rate,
           ep.monthly_pay, ep.monthly_bill, ep.total_payment
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.status IN ('approved', 'submitted')
      AND p.project_type = 'hourly' AND p.internal = 0
      AND ts.id IN (
        SELECT DISTINCT te2.timesheet_id FROM timesheet_entries te2
        WHERE te2.entry_date BETWEEN ? AND ? AND te2.hours > 0
      )
  `).all(period_start, period_end);

  // Fixed_monthly: aggregate query (no OT splitting needed)
  const entryRows = db.prepare(`
    SELECT u.id as engineer_id, u.name as engineer_name, u.engineer_id as engineer_code,
           p.id as project_id, p.name as project_name, p.project_type,
           c.id as customer_id, c.name as customer_name,
           ep.pay_rate, ep.bill_rate, ep.monthly_pay, ep.monthly_bill, ep.total_payment,
           COALESCE(SUM(te.hours), 0) as total_hours
    FROM timesheet_entries te
    JOIN timesheets ts ON ts.id = te.timesheet_id
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.status IN ('approved', 'submitted')
      AND te.entry_date BETWEEN ? AND ?
      AND p.internal = 0 AND p.project_type != 'hourly'
    GROUP BY u.id, p.id
  `).all(period_start, period_end);

  // Fixed price: query through timesheets directly (no entries required)
  const fixedPriceRows = db.prepare(`
    SELECT u.id as engineer_id, u.name as engineer_name, u.engineer_id as engineer_code,
           p.id as project_id, p.name as project_name, p.project_type,
           c.id as customer_id, c.name as customer_name,
           ep.pay_rate, ep.bill_rate, ep.monthly_pay, ep.monthly_bill, ep.total_payment,
           0 as total_hours,
           COALESCE(SUM(ts.amount), 0) as claimed_amount,
           p.total_cost as project_total_cost
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.status IN ('approved', 'submitted')
      AND p.project_type = 'fixed_price'
      AND p.internal = 0
      AND (
        (ts.period_start IS NOT NULL AND ts.period_start >= ? AND ts.period_end <= ?)
        OR (ts.period_start IS NULL AND ts.week_ending BETWEEN ? AND ?)
      )
    GROUP BY u.id, p.id
  `).all(period_start, period_end, period_start, period_end);

  const startDate = new Date(period_start + 'T00:00:00');
  const endDate = new Date(period_end + 'T00:00:00');
  const monthsInPeriod = (endDate.getFullYear() - startDate.getFullYear()) * 12 + (endDate.getMonth() - startDate.getMonth()) + 1;

  const results = [];
  const seen = new Set();

  // Process hourly timesheets with per-timesheet OT splitting
  const hourlyGrouped = {};
  for (const ts of hourlyTsRows) {
    const entries = db.prepare(
      'SELECT hours FROM timesheet_entries WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ? AND hours > 0'
    ).all(ts.ts_id, period_start, period_end);
    const totalHrs = entries.reduce((s, e) => s + (e.hours || 0), 0);
    if (totalHrs <= 0) continue;

    const otType = ts.overtime_type;
    const payRate = ts.pay_rate || 0;
    const otPayRate = ts.ot_pay_rate || 0;
    const billRate = ts.bill_rate || 0;
    const otBillRate = ts.ot_bill_rate || 0;
    const isMonthlyTs = ts.requires_daily_logs === 0;
    let regularHrs = totalHrs, otHrs = 0;

    if (isMonthlyTs) {
      if (ts.ts_ot_hours > 0 && otPayRate > 0) {
        otHrs = ts.ts_ot_hours;
        regularHrs = totalHrs - otHrs;
      }
    } else if (otType === 'weekly_40' && totalHrs > 40 && otPayRate > 0) {
      regularHrs = 40;
      otHrs = totalHrs - 40;
    } else if (otType === 'daily_8' && otPayRate > 0) {
      regularHrs = 0; otHrs = 0;
      for (const e of entries) {
        const h = e.hours || 0;
        regularHrs += Math.min(h, 8);
        otHrs += Math.max(0, h - 8);
      }
    }

    const key = `${ts.engineer_id}-${ts.project_id}`;
    if (!hourlyGrouped[key]) {
      hourlyGrouped[key] = {
        engineer_id: ts.engineer_id, engineer_name: ts.engineer_name, engineer_code: ts.engineer_code,
        project_id: ts.project_id, project_name: ts.project_name, project_type: ts.project_type,
        customer_id: ts.customer_id, customer_name: ts.customer_name,
        total_hours: 0, billed: 0, cost: 0,
      };
    }
    hourlyGrouped[key].total_hours += regularHrs + otHrs;
    hourlyGrouped[key].billed += (regularHrs * billRate) + (otHrs * otBillRate);
    hourlyGrouped[key].cost += (regularHrs * payRate) + (otHrs * otPayRate);
  }
  for (const g of Object.values(hourlyGrouped)) {
    seen.add(`${g.engineer_id}-${g.project_id}`);
    results.push({
      ...g,
      profit: g.billed - g.cost, margin: g.billed > 0 ? ((g.billed - g.cost) / g.billed) * 100 : 0,
    });
  }

  // Process non-hourly entry rows (fixed_monthly, fixed_price)
  for (const row of entryRows) {
    const key = `${row.engineer_id}-${row.project_id}`;
    seen.add(key);
    let billed = 0;
    let cost = 0;

    if (row.project_type === 'fixed_monthly') {
      billed = (row.monthly_bill || 0) * monthsInPeriod;
      cost = (row.monthly_pay || 0) * monthsInPeriod;
    } else if (row.project_type === 'fixed_price') {
      billed = row.total_hours * (row.bill_rate || 0);
      cost = row.total_payment || 0;
    }

    results.push({
      engineer_id: row.engineer_id, engineer_name: row.engineer_name, engineer_code: row.engineer_code,
      project_id: row.project_id, project_name: row.project_name, project_type: row.project_type,
      customer_id: row.customer_id, customer_name: row.customer_name,
      total_hours: row.total_hours, billed, cost,
      profit: billed - cost, margin: billed > 0 ? ((billed - cost) / billed) * 100 : 0,
    });
  }

  for (const row of fixedPriceRows) {
    const key = `${row.engineer_id}-${row.project_id}`;
    if (seen.has(key)) continue;
    const engineerCost = row.total_payment || 0;
    const totalPayments = db.prepare('SELECT COALESCE(SUM(total_payment), 0) as total FROM engineer_projects WHERE project_id = ?').get(row.project_id).total;
    const billed = totalPayments > 0 ? (engineerCost / totalPayments) * (row.project_total_cost || 0) : row.claimed_amount;

    results.push({
      engineer_id: row.engineer_id, engineer_name: row.engineer_name, engineer_code: row.engineer_code,
      project_id: row.project_id, project_name: row.project_name, project_type: row.project_type,
      customer_id: row.customer_id, customer_name: row.customer_name,
      total_hours: 0, billed, cost: engineerCost,
      profit: billed - engineerCost, margin: billed > 0 ? ((billed - engineerCost) / billed) * 100 : 0,
    });
  }

  // Piece rate: query through timesheets directly
  const pieceRateRows = db.prepare(`
    SELECT u.id as engineer_id, u.name as engineer_name, u.engineer_id as engineer_code,
           p.id as project_id, p.name as project_name, p.project_type, p.unit_price,
           c.id as customer_id, c.name as customer_name,
           ep.pay_rate,
           COALESCE(SUM(ts.units), 0) as total_units,
           COALESCE(SUM(ts.units * COALESCE(ts.bill_unit_price, p.unit_price, 0)), 0) as billed_amount,
           COALESCE(SUM(ts.amount), 0) as engineer_cost
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.status IN ('approved', 'submitted')
      AND p.project_type = 'piece_rate'
      AND p.internal = 0
      AND (
        (ts.period_start IS NOT NULL AND ts.period_start >= ? AND ts.period_end <= ?)
        OR (ts.period_start IS NULL AND ts.week_ending BETWEEN ? AND ?)
      )
    GROUP BY u.id, p.id
  `).all(period_start, period_end, period_start, period_end);

  for (const row of pieceRateRows) {
    const key = `${row.engineer_id}-${row.project_id}`;
    if (seen.has(key)) continue;
    const billed = row.billed_amount || 0;
    const cost = row.engineer_cost || 0;
    results.push({
      engineer_id: row.engineer_id, engineer_name: row.engineer_name, engineer_code: row.engineer_code,
      project_id: row.project_id, project_name: row.project_name, project_type: row.project_type,
      customer_id: row.customer_id, customer_name: row.customer_name,
      total_hours: 0, billed, cost,
      profit: billed - cost, margin: billed > 0 ? ((billed - cost) / billed) * 100 : 0,
    });
  }

  const today = new Date().toISOString().split('T')[0];
  const engineerIds = [...new Set(results.map(r => r.engineer_id))];
  const actualPaid = {};
  for (const eid of engineerIds) {
    const row = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total
      FROM engineer_payments
      WHERE user_id = ?
        AND (
          (period_start IS NOT NULL AND period_start BETWEEN ? AND ? AND period_end <= ?)
          OR (period_start IS NULL AND payment_date BETWEEN ? AND ?)
        )
        AND (notes IS NULL OR notes NOT LIKE '%Historical import%')
    `).get(eid, period_start, period_end, today, period_start, period_end);
    actualPaid[eid] = row.total;
  }

  res.json({ rows: results, actualPaid });
});

// ─── YEAR-END REPORTS ─────────────────────────────────────────────────────────

app.get('/api/reports/year-end', auth, adminOnly, (req, res) => {
  const db = getDb();
  const year = parseInt(req.query.year) || new Date().getFullYear();
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;

  // 1. 1099 Contractor Summary
  const contractors1099 = db.prepare(`
    SELECT ep.user_id, u.name as engineer_name, u.engineer_id, u.company_name, u.tax_name_type, u.tax_id,
           SUM(ep.amount) as total_paid,
           COUNT(*) as payment_count,
           MIN(ep.payment_date) as first_payment,
           MAX(ep.payment_date) as last_payment
    FROM engineer_payments ep
    JOIN users u ON u.id = ep.user_id
    WHERE ep.payment_date >= ? AND ep.payment_date <= ?
    GROUP BY ep.user_id
    ORDER BY total_paid DESC
  `).all(yearStart, yearEnd).map(withTaxNames);

  // 2. Revenue by Customer
  const revenueByCustomer = db.prepare(`
    SELECT c.id as customer_id, c.name as customer_name,
           COUNT(i.id) as invoice_count,
           SUM(i.total_amount) as total_invoiced,
           SUM(i.amount_paid) as total_collected,
           SUM(i.total_amount - i.amount_paid) as outstanding
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE i.created_at >= ? AND i.created_at <= ? AND i.voided_date IS NULL
    GROUP BY c.id
    ORDER BY total_invoiced DESC
  `).all(yearStart, yearEnd + ' 23:59:59');

  // 3. Accounts Receivable (outstanding as of year-end)
  const accountsReceivable = db.prepare(`
    SELECT i.*, p.name as project_name, p.po_number,
           c.name as customer_name, c.payment_terms
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE i.status IN ('unpaid', 'partial') AND i.voided_date IS NULL
      AND i.created_at <= ?
    ORDER BY i.created_at
  `).all(yearEnd + ' 23:59:59');

  const arData = accountsReceivable.map(inv => {
    const balance = (inv.total_amount || 0) - (inv.amount_paid || 0);
    const terms = inv.payment_terms || 'Net 30';
    let days = 30;
    if (terms === 'Immediate') days = 0;
    else { const m = terms.match(/Net\s*(\d+)/i); if (m) days = parseInt(m[1], 10); }
    const created = new Date(inv.created_at.replace(' ', 'T'));
    const dueDate = new Date(created);
    dueDate.setDate(dueDate.getDate() + days);
    const refDate = new Date(yearEnd + 'T00:00:00');
    const daysOverdue = Math.floor((refDate - dueDate) / (1000 * 60 * 60 * 24));
    return {
      id: inv.id, invoice_number: inv.invoice_number, customer_name: inv.customer_name,
      project_name: inv.project_name, po_number: inv.po_number,
      created_at: inv.created_at, total_amount: inv.total_amount,
      amount_paid: inv.amount_paid, balance, due_date: dueDate.toISOString().split('T')[0],
      days_overdue: daysOverdue,
      aging: daysOverdue <= 0 ? 'current' : daysOverdue <= 30 ? '1-30' : daysOverdue <= 60 ? '31-60' : daysOverdue <= 90 ? '61-90' : '90+',
    };
  });

  // 4. Income by Quarter
  const incomeByQuarter = [1, 2, 3, 4].map(q => {
    const qStart = `${year}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`;
    const qEndMonth = q * 3;
    const qEndDay = new Date(year, qEndMonth, 0).getDate();
    const qEnd = `${year}-${String(qEndMonth).padStart(2, '0')}-${String(qEndDay).padStart(2, '0')}`;
    const row = db.prepare(`
      SELECT COUNT(id) as invoice_count,
             COALESCE(SUM(total_amount), 0) as total_invoiced,
             COALESCE(SUM(amount_paid), 0) as total_collected
      FROM invoices
      WHERE created_at >= ? AND created_at <= ? AND voided_date IS NULL
    `).get(qStart, qEnd + ' 23:59:59');
    const payments = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total_paid
      FROM engineer_payments
      WHERE payment_date >= ? AND payment_date <= ?
    `).get(qStart, qEnd);
    return { quarter: `Q${q}`, start: qStart, end: qEnd, ...row, total_paid: payments.total_paid, net_income: row.total_collected - payments.total_paid };
  });

  // 5. Project Profitability — compute hourly labor cost with OT in JS
  const hourlyLaborRows = db.prepare(`
    SELECT ts.id as ts_id, ts.ot_hours as ts_ot_hours,
           ts.project_id, p.overtime_type, p.requires_daily_logs,
           ep.pay_rate, ep.ot_pay_rate
    FROM timesheets ts
    JOIN projects p ON p.id = ts.project_id
    JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.week_ending >= ? AND ts.week_ending <= ? AND ep.pay_rate > 0
      AND p.project_type = 'hourly'
  `).all(yearStart, yearEnd);
  const hourlyLaborByProject = {};
  for (const ts of hourlyLaborRows) {
    const entries = db.prepare(
      'SELECT hours FROM timesheet_entries WHERE timesheet_id = ? AND hours > 0'
    ).all(ts.ts_id);
    const totalHrs = entries.reduce((s, e) => s + (e.hours || 0), 0);
    if (totalHrs <= 0) continue;
    const otType = ts.overtime_type;
    const payRate = ts.pay_rate || 0;
    const otPayRate = ts.ot_pay_rate || 0;
    const isMonthlyTs = ts.requires_daily_logs === 0;
    let regularHrs = totalHrs, otHrs = 0;
    if (isMonthlyTs) {
      if (ts.ts_ot_hours > 0 && otPayRate > 0) {
        otHrs = ts.ts_ot_hours;
        regularHrs = totalHrs - otHrs;
      }
    } else if (otType === 'weekly_40' && totalHrs > 40 && otPayRate > 0) {
      regularHrs = 40;
      otHrs = totalHrs - 40;
    } else if (otType === 'daily_8' && otPayRate > 0) {
      regularHrs = 0; otHrs = 0;
      for (const e of entries) {
        const h = e.hours || 0;
        regularHrs += Math.min(h, 8);
        otHrs += Math.max(0, h - 8);
      }
    }
    hourlyLaborByProject[ts.project_id] = (hourlyLaborByProject[ts.project_id] || 0)
      + (regularHrs * payRate) + (otHrs * otPayRate);
  }

  const projectProfitability = db.prepare(`
    SELECT p.id, p.name as project_name, p.project_type, p.po_number, p.po_amount,
           c.name as customer_name,
           COALESCE(inv.total_invoiced, 0) as total_invoiced,
           COALESCE(inv.total_collected, 0) as total_collected,
           COALESCE(labor_fixed.fixed_cost, 0) as fixed_labor_cost,
           COALESCE(labor_monthly.monthly_cost, 0) as monthly_labor_cost
    FROM projects p
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN (
      SELECT project_id, SUM(total_amount) as total_invoiced, SUM(amount_paid) as total_collected
      FROM invoices WHERE created_at >= ? AND created_at <= ? AND voided_date IS NULL
      GROUP BY project_id
    ) inv ON inv.project_id = p.id
    LEFT JOIN (
      SELECT ep.project_id, SUM(ep.total_payment) as fixed_cost
      FROM engineer_projects ep
      JOIN projects pr ON pr.id = ep.project_id
      WHERE pr.project_type = 'fixed_price' AND ep.total_payment > 0
      GROUP BY ep.project_id
    ) labor_fixed ON labor_fixed.project_id = p.id
    LEFT JOIN (
      SELECT ep.project_id,
             SUM(ep.monthly_pay * months.month_count) as monthly_cost
      FROM engineer_projects ep
      JOIN projects pr ON pr.id = ep.project_id
      LEFT JOIN (
        SELECT t2.project_id, t2.user_id, COUNT(DISTINCT substr(t2.week_ending, 1, 7)) as month_count
        FROM timesheets t2
        WHERE t2.week_ending >= ? AND t2.week_ending <= ?
        GROUP BY t2.project_id, t2.user_id
      ) months ON months.project_id = ep.project_id AND months.user_id = ep.user_id
      WHERE pr.project_type = 'fixed_monthly' AND ep.monthly_pay > 0
      GROUP BY ep.project_id
    ) labor_monthly ON labor_monthly.project_id = p.id
    WHERE COALESCE(inv.total_invoiced, 0) > 0
      OR COALESCE(labor_fixed.fixed_cost, 0) > 0 OR COALESCE(labor_monthly.monthly_cost, 0) > 0
    ORDER BY total_invoiced DESC
  `).all(yearStart, yearEnd + ' 23:59:59', yearStart, yearEnd);

  // Include projects that only have hourly labor cost (from JS calculation)
  const hourlyOnlyIds = Object.keys(hourlyLaborByProject).map(Number)
    .filter(pid => !projectProfitability.find(p => p.id === pid));
  for (const pid of hourlyOnlyIds) {
    const proj = db.prepare('SELECT p.id, p.name as project_name, p.project_type, p.po_number, p.po_amount, c.name as customer_name FROM projects p JOIN customers c ON c.id = p.customer_id WHERE p.id = ?').get(pid);
    if (proj) projectProfitability.push({ ...proj, total_invoiced: 0, total_collected: 0, fixed_labor_cost: 0, monthly_labor_cost: 0 });
  }

  const profitData = projectProfitability.map(p => {
    const labor_cost = (hourlyLaborByProject[p.id] || 0) + p.fixed_labor_cost + p.monthly_labor_cost;
    return {
      id: p.id, project_name: p.project_name, project_type: p.project_type,
      po_number: p.po_number, po_amount: p.po_amount, customer_name: p.customer_name,
      total_invoiced: p.total_invoiced, total_collected: p.total_collected,
      labor_cost,
      gross_profit: p.total_invoiced - labor_cost,
      margin_pct: p.total_invoiced > 0 ? ((p.total_invoiced - labor_cost) / p.total_invoiced * 100) : 0,
    };
  });

  // 6. Engineer Utilization
  const engineerUtilization = db.prepare(`
    SELECT u.id as user_id, u.name as engineer_name, u.engineer_id,
           COALESCE(SUM(te.hours), 0) as total_hours,
           COUNT(DISTINCT t.project_id) as project_count
    FROM users u
    LEFT JOIN timesheets t ON t.user_id = u.id AND t.week_ending >= ? AND t.week_ending <= ?
    LEFT JOIN timesheet_entries te ON te.timesheet_id = t.id
    WHERE u.role = 'engineer'
    GROUP BY u.id
    ORDER BY total_hours DESC
  `).all(yearStart, yearEnd);

  const engBudgeted = db.prepare(`
    SELECT ep.user_id, SUM(ep.max_hours) as total_budgeted
    FROM engineer_projects ep
    JOIN projects p ON p.id = ep.project_id
    WHERE p.status = 'active' AND ep.max_hours > 0
    GROUP BY ep.user_id
  `).all();
  const budgetMap = Object.fromEntries(engBudgeted.map(r => [r.user_id, r.total_budgeted]));

  const utilizationData = engineerUtilization.map(e => ({
    ...e,
    budgeted_hours: budgetMap[e.user_id] || null,
    utilization_pct: budgetMap[e.user_id] ? (e.total_hours / budgetMap[e.user_id] * 100) : null,
  }));

  // 7. Aged Receivables (same as AR but grouped into buckets)
  const agedBuckets = { current: 0, '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
  const agedCounts = { current: 0, '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
  arData.forEach(inv => {
    agedBuckets[inv.aging] += inv.balance;
    agedCounts[inv.aging]++;
  });

  // 8. Customer Concentration
  const totalRevenue = revenueByCustomer.reduce((s, c) => s + (c.total_invoiced || 0), 0);
  const customerConcentration = revenueByCustomer.map(c => ({
    ...c,
    pct_of_revenue: totalRevenue > 0 ? (c.total_invoiced / totalRevenue * 100) : 0,
  }));

  // 9. Monthly P&L Summary
  const monthlyPL = Array.from({ length: 12 }, (_, i) => {
    const month = i + 1;
    const mStart = `${year}-${String(month).padStart(2, '0')}-01`;
    const mEndDay = new Date(year, month, 0).getDate();
    const mEnd = `${year}-${String(month).padStart(2, '0')}-${String(mEndDay).padStart(2, '0')}`;
    const rev = db.prepare(`
      SELECT COALESCE(SUM(total_amount), 0) as invoiced, COALESCE(SUM(amount_paid), 0) as collected
      FROM invoices WHERE created_at >= ? AND created_at <= ? AND voided_date IS NULL
    `).get(mStart, mEnd + ' 23:59:59');
    const pay = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total_paid
      FROM engineer_payments WHERE payment_date >= ? AND payment_date <= ?
    `).get(mStart, mEnd);
    return {
      month: new Date(year, i).toLocaleDateString('en-US', { month: 'long' }),
      month_num: month,
      invoiced: rev.invoiced,
      collected: rev.collected,
      contractor_payments: pay.total_paid,
      net_income: rev.collected - pay.total_paid,
    };
  });

  // 10. Open Projects Carryover
  const openProjects = db.prepare(`
    SELECT p.id, p.name as project_name, p.project_type, p.po_number, p.po_amount, p.status,
           c.name as customer_name,
           COALESCE(inv.amount_billed, 0) as amount_billed,
           COALESCE(inv.amount_collected, 0) as amount_collected
    FROM projects p
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN (
      SELECT project_id, SUM(total_amount) as amount_billed, SUM(amount_paid) as amount_collected
      FROM invoices WHERE voided_date IS NULL
      GROUP BY project_id
    ) inv ON inv.project_id = p.id
    WHERE p.status = 'active'
    ORDER BY p.name
  `).all();

  const carryoverData = openProjects.map(p => ({
    ...p,
    remaining_budget: (p.po_amount || 0) - (p.amount_billed || 0),
    uncollected: (p.amount_billed || 0) - (p.amount_collected || 0),
  }));

  res.json({
    year,
    contractors1099,
    revenueByCustomer,
    accountsReceivable: arData,
    incomeByQuarter,
    projectProfitability: profitData,
    engineerUtilization: utilizationData,
    agedReceivables: { buckets: agedBuckets, counts: agedCounts, details: arData.filter(i => i.days_overdue > 0) },
    customerConcentration,
    monthlyPL,
    openProjects: carryoverData,
  });
});

// ─── HISTORICAL IMPORT ───────────────────────────────────────────────────────

app.post('/api/import/historical', auth, adminOnly, (req, res) => {
  const { payments, invoices, projects } = req.body;
  const db = getDb();
  const results = { payments_imported: 0, invoices_imported: 0, projects_created: 0, errors: [] };

  try {
    const txn = db.transaction(() => {
      // Create historical projects if provided
      const projectIdMap = {};
      if (projects && projects.length > 0) {
        const insertProject = db.prepare(
          "INSERT INTO projects (customer_id, name, po_number, po_amount, status, project_type, description) VALUES (?, ?, ?, ?, 'closed', 'hourly', ?)"
        );
        const insertEP = db.prepare(
          'INSERT INTO engineer_projects (user_id, project_id, pay_rate, bill_rate) VALUES (?, ?, ?, ?)'
        );
        for (const p of projects) {
          const r = insertProject.run(p.customer_id, p.name, p.po_number, p.po_amount || 0, p.description || 'Historical project');
          projectIdMap[p.po_number] = r.lastInsertRowid;
          if (p.user_id && p.pay_rate !== undefined) {
            insertEP.run(p.user_id, r.lastInsertRowid, p.pay_rate, p.bill_rate || 0);
          }
          results.projects_created++;
        }
      }

      // Import payments
      if (payments && payments.length > 0) {
        const insertPayment = db.prepare(
          'INSERT INTO engineer_payments (user_id, amount, payment_date, payment_type, period_start, period_end, payment_method, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        for (const p of payments) {
          insertPayment.run(p.user_id, p.amount, p.payment_date, p.payment_type || 'payroll', p.period_start, p.period_end, p.payment_method || 'ACH', p.notes);
          results.payments_imported++;
        }
      }

      // Import invoices
      if (invoices && invoices.length > 0) {
        const insertInvoice = db.prepare(
          "INSERT INTO invoices (project_id, invoice_number, period_start, period_end, total_hours, total_amount, amount_paid, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, 'paid', ?)"
        );
        // Get next HIST number
        const lastHist = db.prepare("SELECT invoice_number FROM invoices WHERE invoice_number LIKE 'HIST-%' ORDER BY id DESC LIMIT 1").get();
        let histNum = 1000;
        if (lastHist) {
          const n = parseInt(lastHist.invoice_number.replace('HIST-', ''));
          if (n >= histNum) histNum = n + 1;
        }

        for (const inv of invoices) {
          const projectId = inv.project_id === 'MAP' ? projectIdMap[inv.po_number] : inv.project_id;
          if (!projectId) {
            results.errors.push('No project for PO ' + inv.po_number);
            continue;
          }
          const invoiceNumber = 'HIST-' + histNum;
          histNum++;
          insertInvoice.run(projectId, invoiceNumber, inv.period_start, inv.period_end, inv.hours || 0, inv.amount, inv.amount, inv.notes);
          results.invoices_imported++;
        }
      }
    });
    txn();
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── IMPORT BANKING INFO ──────────────────────────────────────────────────────

// Import banking info from CSV data
app.post('/api/import/banking', auth, adminOnly, (req, res) => {
  const { csvData } = req.body;
  const db = getDb();

  if (!csvData || !csvData.trim()) {
    return res.status(400).json({ error: 'No CSV data provided' });
  }

  try {
    // Parse CSV
    const lines = csvData.trim().split('\n');
    if (lines.length < 2) {
      return res.status(400).json({ error: 'CSV must have header row and at least one data row' });
    }

    const headers = lines[0].split(',').map(h => h.trim());
    const vendors = [];
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      const values = lines[i].split(',');
      const row = {};
      headers.forEach((h, idx) => {
        row[h] = values[idx]?.trim() || '';
      });
      vendors.push(row);
    }

    // Get all engineers
    const engineers = db.prepare("SELECT id, name FROM users WHERE role = 'engineer'").all();

    // Build name lookup (normalized)
    function normalizeName(name) {
      return name.toLowerCase().replace(/[^a-z]/g, '');
    }
    const engineerMap = {};
    engineers.forEach(eng => {
      engineerMap[normalizeName(eng.name)] = eng;
    });

    // Identify split deposits vs single deposits
    const splitDeposits = {};
    const singleDeposits = [];

    vendors.forEach(v => {
      const name = v.VendorName || v.Name || '';
      const nickname = v.VendorNickname || v.Nickname || name;
      const accountType = (v.BankAccountType || v.AccountType || 'checking').toLowerCase();
      const routing = v.BankRoutingNumber || v.RoutingNumber || '';
      const account = v.BankAccountNumber || v.AccountNumber || '';

      // Check for percentage in name (split deposit indicator)
      const pctMatch = name.match(/(\d+)\s*percent/i) || name.match(/-\s*(\d+)%/);

      if (pctMatch) {
        const baseName = nickname.replace(/\s*(checking|savings|\d+\s*percent|-\s*\d+%)/gi, '').trim();
        const normalizedBase = normalizeName(baseName);

        if (!splitDeposits[normalizedBase]) {
          splitDeposits[normalizedBase] = { baseName, accounts: [] };
        }
        splitDeposits[normalizedBase].accounts.push({
          pct: parseInt(pctMatch[1]),
          type: accountType,
          routing,
          account
        });
      } else {
        singleDeposits.push({ name: nickname, type: accountType, routing, account });
      }
    });

    // Prepare update statements
    const updateSingle = db.prepare(`
      UPDATE users SET
        bank_routing = ?, bank_account = ?, bank_account_type = ?,
        bank_pct_1 = 100, bank_pct_2 = 0
      WHERE id = ?
    `);

    const updateSplit = db.prepare(`
      UPDATE users SET
        bank_routing = ?, bank_account = ?, bank_account_type = ?,
        bank_routing_2 = ?, bank_account_2 = ?, bank_account_type_2 = ?,
        bank_pct_1 = ?, bank_pct_2 = ?
      WHERE id = ?
    `);

    const results = { updated: [], notFound: [], splits: [] };

    // Process single deposits
    singleDeposits.forEach(v => {
      const normalized = normalizeName(v.name);
      const engineer = engineerMap[normalized];

      if (engineer && v.routing && v.account) {
        updateSingle.run(v.routing, v.account, v.type, engineer.id);
        results.updated.push({ name: engineer.name, account: '...' + v.account.slice(-4) });
      } else if (!engineer) {
        results.notFound.push(v.name);
      }
    });

    // Process split deposits
    Object.entries(splitDeposits).forEach(([normalizedBase, data]) => {
      const engineer = engineerMap[normalizedBase];

      if (engineer && data.accounts.length >= 2) {
        data.accounts.sort((a, b) => b.pct - a.pct);
        const primary = data.accounts[0];
        const secondary = data.accounts[1];

        updateSplit.run(
          primary.routing, primary.account, primary.type,
          secondary.routing, secondary.account, secondary.type,
          primary.pct, secondary.pct,
          engineer.id
        );
        results.updated.push({
          name: engineer.name,
          account: '...' + primary.account.slice(-4),
          split: `${primary.pct}%/${secondary.pct}%`
        });
        results.splits.push(engineer.name);
      } else if (!engineer) {
        results.notFound.push(data.baseName);
      }
    });

    res.json({
      success: true,
      message: `Updated ${results.updated.length} engineers`,
      updated: results.updated,
      notFound: results.notFound,
      splitDeposits: results.splits
    });

  } catch (err) {
    console.error('Import error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── DASHBOARD MESSAGES ──────────────────────────────────────────────────────

// Get messages for current user (global + targeted to them, excluding dismissed and expired)
app.get('/api/dashboard-messages', auth, (req, res) => {
  const db = getDb();
  const messages = db.prepare(`
    SELECT dm.*, u.name as created_by_name
    FROM dashboard_messages dm
    JOIN users u ON u.id = dm.created_by
    WHERE (dm.target_type = 'all' OR dm.target_user_id = ?)
      AND (dm.expires_at IS NULL OR dm.expires_at >= date('now'))
      AND dm.id NOT IN (SELECT message_id FROM dashboard_message_dismissals WHERE user_id = ?)
    ORDER BY dm.created_at DESC
  `).all(req.user.id, req.user.id);
  res.json(messages);
});

// Admin: list all messages
app.get('/api/dashboard-messages/all', auth, adminOnly, (req, res) => {
  const db = getDb();
  const messages = db.prepare(`
    SELECT dm.*, u.name as created_by_name,
           CASE WHEN dm.target_user_id IS NOT NULL THEN tu.name ELSE NULL END as target_user_name,
           (SELECT COUNT(*) FROM dashboard_message_dismissals WHERE message_id = dm.id) as dismiss_count
    FROM dashboard_messages dm
    JOIN users u ON u.id = dm.created_by
    LEFT JOIN users tu ON tu.id = dm.target_user_id
    ORDER BY dm.created_at DESC
  `).all();
  res.json(messages);
});

// Admin: create a message
app.post('/api/dashboard-messages', auth, adminOnly, (req, res) => {
  const { message, target_type, target_user_id, priority, expires_at } = req.body;
  if (!message || !message.trim()) return res.status(400).json({ error: 'Message is required' });
  const db = getDb();
  const result = db.prepare(
    'INSERT INTO dashboard_messages (message, target_type, target_user_id, priority, expires_at, created_by) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(message.trim(), target_type || 'all', target_user_id || null, priority || 'info', expires_at || null, req.user.id);
  res.json({ success: true, id: result.lastInsertRowid });
});

// Admin: delete a message
app.delete('/api/dashboard-messages/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM dashboard_messages WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// Get who dismissed a specific message (admin only)
app.get('/api/dashboard-messages/:id/dismissals', auth, adminOnly, (req, res) => {
  const db = getDb();
  const dismissals = db.prepare(`
    SELECT d.dismissed_at, u.name as engineer_name
    FROM dashboard_message_dismissals d
    JOIN users u ON u.id = d.user_id
    WHERE d.message_id = ?
    ORDER BY d.dismissed_at DESC
  `).all(req.params.id);
  res.json(dismissals);
});

// Dismiss a message (any user)
app.post('/api/dashboard-messages/:id/dismiss', auth, (req, res) => {
  const db = getDb();
  try {
    db.prepare('INSERT INTO dashboard_message_dismissals (message_id, user_id) VALUES (?, ?)').run(req.params.id, req.user.id);
  } catch (e) { /* already dismissed */ }
  res.json({ success: true });
});

// ─── ENGINEER PAYMENTS ────────────────────────────────────────────────────────

// List engineer payments with filters
app.get('/api/engineer-payments', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { user_id, period_start, period_end, payment_type } = req.query;
  let query = `
    SELECT ep.*, u.name as engineer_name, u.engineer_id
    FROM engineer_payments ep
    JOIN users u ON u.id = ep.user_id
    WHERE 1=1
  `;
  const params = [];
  if (user_id) { query += ' AND ep.user_id = ?'; params.push(user_id); }
  if (period_start && period_end) {
    query += ' AND (ep.payment_date BETWEEN ? AND ? OR (ep.period_start IS NOT NULL AND ep.period_end IS NOT NULL AND ep.period_start <= ? AND ep.period_end >= ?))';
    params.push(period_start, period_end, period_end, period_start);
  } else if (period_start) {
    query += ' AND (ep.payment_date >= ? OR ep.period_end >= ?)'; params.push(period_start, period_start);
  } else if (period_end) {
    query += ' AND (ep.payment_date <= ? OR ep.period_start <= ?)'; params.push(period_end, period_end);
  }
  if (payment_type) { query += ' AND ep.payment_type = ?'; params.push(payment_type); }
  query += ' ORDER BY ep.payment_date DESC, ep.created_at DESC';
  res.json(db.prepare(query).all(...params));
});

// Create an engineer payment
app.post('/api/engineer-payments', auth, adminOnly, lockClosedYear.engineerPayment, (req, res) => {
  const { user_id, amount, payment_date, payment_type, period_start, period_end, reference_number, payment_method, notes } = req.body;
  if (!user_id || !amount || !payment_date || !payment_type) {
    return res.status(400).json({ error: 'user_id, amount, payment_date, and payment_type are required' });
  }
  const db = getDb();
  // A second payment for a period already paid lists the timesheets it pays
  if (req.body.timesheet_ids !== undefined) {
    try {
      return res.json({ success: true, id: additionalPay.recordAdditionalPayment(db, req.body, req.body.timesheet_ids) });
    } catch (error) {
      if (error instanceof additionalPay.AdditionalPayError) return res.status(400).json({ error: error.message });
      throw error;
    }
  }
  const result = db.prepare(
    'INSERT INTO engineer_payments (user_id, amount, payment_date, payment_type, period_start, period_end, reference_number, payment_method, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(user_id, amount, payment_date, payment_type, period_start || null, period_end || null, reference_number || null, payment_method || null, notes || null);
  res.json({ success: true, id: result.lastInsertRowid });
});

// Toggle cleared status on an advance payment
app.put('/api/engineer-payments/:id/clear', auth, adminOnly, (req, res) => {
  const db = getDb();
  const payment = db.prepare('SELECT * FROM engineer_payments WHERE id = ?').get(req.params.id);
  if (!payment) return res.status(404).json({ error: 'Payment not found' });
  if (payment.payment_type !== 'advance') return res.status(400).json({ error: 'Only advance payments can be cleared' });

  const { cleared, cleared_payroll_period } = req.body;
  db.prepare('UPDATE engineer_payments SET cleared = ?, cleared_payroll_period = ? WHERE id = ?')
    .run(cleared ? 1 : 0, cleared ? (cleared_payroll_period || null) : null, req.params.id);
  res.json({ success: true });
});

// Mark timesheets as paid for a user in a given period
app.post('/api/timesheets/mark-paid', auth, adminOnly, lockClosedYear.markPaid, (req, res) => {
  const { user_id, period_start, period_end, paid_date } = req.body;
  if (!user_id || !period_start || !period_end) {
    return res.status(400).json({ error: 'user_id, period_start, and period_end are required' });
  }
  const db = getDb();
  const stamp = paid_date || new Date().toISOString().split('T')[0];

  // Late timesheets (approved after their dates' payroll ran) are paid by id
  if (req.body.timesheet_ids !== undefined) {
    const timesheetIds = Array.isArray(req.body.timesheet_ids)
      ? req.body.timesheet_ids.map(id => parseInt(id, 10)).filter(Number.isInteger)
      : [];
    if (timesheetIds.length === 0) return res.status(400).json({ error: 'timesheet_ids must be a list of timesheet ids' });
    const late = db.prepare(`
      UPDATE timesheets SET paid_date = ?
      WHERE user_id = ? AND status = 'approved' AND paid_date IS NULL
      AND id IN (${timesheetIds.map(() => '?').join(',')})
    `).run(stamp, user_id, ...timesheetIds);
    return res.json({ success: true, stamped: late.changes });
  }

  // Hours carried forward from before the pay period are hourly only, so stamp nothing else
  if (req.body.hourly_only) {
    const carried = db.prepare(`
      UPDATE timesheets SET paid_date = ?
      WHERE id IN (
        SELECT DISTINCT ts.id FROM timesheets ts
        JOIN timesheet_entries te ON te.timesheet_id = ts.id
        JOIN projects p ON p.id = ts.project_id
        WHERE ts.user_id = ? AND ts.status = 'approved' AND ts.paid_date IS NULL AND p.project_type = 'hourly'
        AND te.entry_date BETWEEN ? AND ? AND te.hours > 0
      )
    `).run(stamp, user_id, period_start, period_end);
    return res.json({ success: true, stamped: carried.changes });
  }

  // Stamp hourly/fixed_monthly timesheets (by entry_date overlap, only entries with actual hours)
  const r1 = db.prepare(`
    UPDATE timesheets SET paid_date = ?
    WHERE user_id = ? AND status = 'approved' AND paid_date IS NULL
    AND id IN (
      SELECT DISTINCT ts.id FROM timesheets ts
      JOIN timesheet_entries te ON te.timesheet_id = ts.id
      WHERE ts.user_id = ? AND ts.status = 'approved' AND ts.paid_date IS NULL
      AND te.entry_date BETWEEN ? AND ? AND te.hours > 0
    )
  `).run(stamp, user_id, user_id, period_start, period_end);

  // Stamp fixed_price timesheets (by week_ending in period)
  const r2 = db.prepare(`
    UPDATE timesheets SET paid_date = ?
    WHERE user_id = ? AND status = 'approved' AND paid_date IS NULL
    AND week_ending BETWEEN ? AND ?
    AND project_id IN (SELECT id FROM projects WHERE project_type IN ('fixed_price', 'piece_rate'))
  `).run(stamp, user_id, period_start, period_end);

  // Stamp fixed_monthly timesheets without entries (week_ending or period in range)
  const r3 = db.prepare(`
    UPDATE timesheets SET paid_date = ?
    WHERE user_id = ? AND status = 'approved' AND paid_date IS NULL
    AND project_id IN (SELECT id FROM projects WHERE project_type = 'fixed_monthly')
    AND (
      week_ending BETWEEN ? AND ?
      OR (period_start IS NOT NULL AND period_start >= ? AND period_end <= ?)
    )
  `).run(stamp, user_id, period_start, period_end, period_start, period_end);

  res.json({ success: true, stamped: r1.changes + r2.changes + r3.changes });
});

// Unmark timesheets as paid for a user in a given period
app.post('/api/timesheets/unmark-paid', auth, adminOnly, lockClosedYear.markPaid, (req, res) => {
  const { user_id, period_start, period_end } = req.body;
  if (!user_id || !period_start || !period_end) {
    return res.status(400).json({ error: 'user_id, period_start, and period_end are required' });
  }
  const db = getDb();
  // Timesheets paid by a separate additional payment stay paid
  const keepPaidIds = additionalPay.getCoveredTimesheetIds(db, user_id);
  const keepPaidFilter = keepPaidIds.length > 0 ? `AND id NOT IN (${keepPaidIds.join(',')})` : '';

  // Clear paid_date on hourly/fixed_monthly timesheets (by entry_date overlap)
  const r1 = db.prepare(`
    UPDATE timesheets SET paid_date = NULL
    WHERE user_id = ? AND paid_date IS NOT NULL ${keepPaidFilter}
    AND id IN (
      SELECT DISTINCT ts.id FROM timesheets ts
      JOIN timesheet_entries te ON te.timesheet_id = ts.id
      WHERE ts.user_id = ? AND ts.paid_date IS NOT NULL
      AND te.entry_date BETWEEN ? AND ? AND te.hours > 0
    )
  `).run(user_id, user_id, period_start, period_end);

  // Clear paid_date on fixed_price/piece_rate timesheets (by week_ending in period)
  const r2 = db.prepare(`
    UPDATE timesheets SET paid_date = NULL
    WHERE user_id = ? AND paid_date IS NOT NULL ${keepPaidFilter}
    AND week_ending BETWEEN ? AND ?
    AND project_id IN (SELECT id FROM projects WHERE project_type IN ('fixed_price', 'piece_rate'))
  `).run(user_id, period_start, period_end);

  // Clear paid_date on fixed_monthly timesheets without entries
  const r3 = db.prepare(`
    UPDATE timesheets SET paid_date = NULL
    WHERE user_id = ? AND paid_date IS NOT NULL ${keepPaidFilter}
    AND project_id IN (SELECT id FROM projects WHERE project_type = 'fixed_monthly')
    AND (
      week_ending BETWEEN ? AND ?
      OR (period_start IS NOT NULL AND period_start >= ? AND period_end <= ?)
    )
  `).run(user_id, period_start, period_end, period_start, period_end);

  // Undoing a payment that also paid carried-forward hours: with the payment already deleted,
  // the gap since the previous payroll is back, and anything stamped in it was stamped by
  // that payment. Unstamp it so the hours show as owed again.
  let carriedCleared = 0;
  if (req.body.include_carry_forward) {
    const gap = getCarryRangeForUser(db, user_id, req.body.report_period_start || period_start);
    if (gap) {
      carriedCleared = db.prepare(`
        UPDATE timesheets SET paid_date = NULL
        WHERE id IN (
          SELECT DISTINCT ts.id FROM timesheets ts
          JOIN timesheet_entries te ON te.timesheet_id = ts.id
          JOIN projects p ON p.id = ts.project_id
          WHERE ts.user_id = ? AND ts.paid_date IS NOT NULL AND p.project_type = 'hourly'
          AND te.entry_date BETWEEN ? AND ? AND te.hours > 0
        ) ${keepPaidFilter}
      `).run(user_id, gap.start, gap.end).changes;
    }
    // Late timesheets that payment stamped: still late by the other payrolls, paid on or after its date
    if (req.body.payment_date) {
      const lateIds = findLateTimesheets(db, req.body.report_period_start || period_start,
        { userId: user_id, paidSince: req.body.payment_date }).map(late => late.timesheet_id)
        .filter(id => !keepPaidIds.includes(id));
      if (lateIds.length > 0) {
        carriedCleared += db.prepare(`UPDATE timesheets SET paid_date = NULL WHERE id IN (${lateIds.map(() => '?').join(',')})`)
          .run(...lateIds).changes;
      }
    }
  }

  res.json({ success: true, cleared: r1.changes + r2.changes + r3.changes + carriedCleared });
});

// Reassign timesheets from one project to another
app.post('/api/projects/:id/reassign-timesheets', auth, adminOnly, (req, res) => {
  const { target_project_id, timesheet_ids, copy_assignments } = req.body;
  if (!target_project_id) return res.status(400).json({ error: 'target_project_id is required' });
  if (!Array.isArray(timesheet_ids) || timesheet_ids.length === 0) return res.status(400).json({ error: 'timesheet_ids array is required' });

  const db = getDb();
  const sourceProject = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!sourceProject) return res.status(404).json({ error: 'Source project not found' });
  const targetProject = db.prepare('SELECT * FROM projects WHERE id = ?').get(target_project_id);
  if (!targetProject) return res.status(404).json({ error: 'Target project not found' });

  const transaction = db.transaction(() => {
    const updateTs = db.prepare('UPDATE timesheets SET project_id = ? WHERE id = ? AND project_id = ?');
    let moved = 0;
    for (const tsId of timesheet_ids) {
      const result = updateTs.run(target_project_id, tsId, req.params.id);
      moved += result.changes;
    }

    // Copy engineer assignments if requested
    let assignmentsCopied = 0;
    if (copy_assignments !== false) {
      const sourceAssignments = db.prepare('SELECT * FROM engineer_projects WHERE project_id = ?').all(req.params.id);
      for (const sa of sourceAssignments) {
        const existing = db.prepare('SELECT id FROM engineer_projects WHERE project_id = ? AND user_id = ?').get(target_project_id, sa.user_id);
        if (!existing) {
          db.prepare('INSERT INTO engineer_projects (user_id, project_id, pay_rate, bill_rate, total_payment, monthly_pay, monthly_bill, max_hours, ot_pay_rate, ot_bill_rate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(sa.user_id, target_project_id, sa.pay_rate, sa.bill_rate, sa.total_payment, sa.monthly_pay, sa.monthly_bill, sa.max_hours, sa.ot_pay_rate, sa.ot_bill_rate);
          assignmentsCopied++;
        }
      }
    }

    return { moved, assignmentsCopied };
  });

  const result = transaction();
  res.json({ success: true, timesheets_moved: result.moved, assignments_copied: result.assignmentsCopied });
});

// Get timesheets for a project (admin summary for reassignment)
app.get('/api/projects/:id/timesheets-summary', auth, adminOnly, (req, res) => {
  const db = getDb();
  const timesheets = db.prepare(`
    SELECT ts.id, ts.user_id, ts.week_ending, ts.status, ts.paid_date, ts.invoice_id,
           u.name as engineer_name,
           (SELECT COALESCE(SUM(te.hours), 0) FROM timesheet_entries te WHERE te.timesheet_id = ts.id) as total_hours
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    WHERE ts.project_id = ?
    ORDER BY ts.week_ending DESC, u.name
  `).all(req.params.id);
  res.json(timesheets);
});

// Update an engineer payment
app.put('/api/engineer-payments/:id', auth, adminOnly, lockClosedYear.engineerPayment, (req, res) => {
  const db = getDb();
  const payment = db.prepare('SELECT * FROM engineer_payments WHERE id = ?').get(req.params.id);
  if (!payment) return res.status(404).json({ error: 'Payment not found' });
  const { amount, payment_date, payment_type, payment_method, reference_number, notes, period_start, period_end } = req.body;
  db.prepare(
    'UPDATE engineer_payments SET amount = ?, payment_date = ?, payment_type = ?, payment_method = ?, reference_number = ?, notes = ?, period_start = ?, period_end = ? WHERE id = ?'
  ).run(
    amount ?? payment.amount, payment_date ?? payment.payment_date, payment_type ?? payment.payment_type,
    payment_method ?? payment.payment_method, reference_number ?? payment.reference_number, notes ?? payment.notes,
    period_start ?? payment.period_start, period_end ?? payment.period_end, req.params.id
  );
  res.json({ success: true });
});

// Delete an engineer payment
app.delete('/api/engineer-payments/:id', auth, adminOnly, lockClosedYear.engineerPayment, (req, res) => {
  const db = getDb();
  const payment = db.prepare('SELECT * FROM engineer_payments WHERE id = ?').get(req.params.id);
  if (!payment) return res.status(404).json({ error: 'Payment not found' });
  additionalPay.deletePayment(db, payment);
  res.json({ success: true });
});

// Payment Adjustments CRUD
app.get('/api/payment-adjustments', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { user_id, status } = req.query;
  let sql = `
    SELECT pa.*, u.name as engineer_name, u.engineer_id
    FROM payment_adjustments pa
    JOIN users u ON pa.user_id = u.id
    WHERE 1=1
  `;
  const params = [];
  if (user_id) { sql += ' AND pa.user_id = ?'; params.push(user_id); }
  if (status) { sql += ' AND pa.status = ?'; params.push(status); }
  sql += ' ORDER BY pa.created_at DESC';
  res.json(db.prepare(sql).all(...params));
});

app.post('/api/payment-adjustments', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { user_id, amount, reason } = req.body;
  if (!user_id || !amount || !reason) return res.status(400).json({ error: 'user_id, amount, and reason are required' });
  const result = db.prepare(
    'INSERT INTO payment_adjustments (user_id, amount, reason) VALUES (?, ?, ?)'
  ).run(user_id, parseFloat(amount), reason);
  res.json({ id: result.lastInsertRowid });
});

app.put('/api/payment-adjustments/:id/apply', auth, adminOnly, (req, res) => {
  const db = getDb();
  const adj = db.prepare('SELECT * FROM payment_adjustments WHERE id = ?').get(req.params.id);
  if (!adj) return res.status(404).json({ error: 'Adjustment not found' });
  if (adj.status === 'applied') return res.status(400).json({ error: 'Already applied' });
  const { payment_id } = req.body;
  db.prepare(
    'UPDATE payment_adjustments SET status = ?, applied_at = datetime(?), applied_to_payment_id = ? WHERE id = ?'
  ).run('applied', new Date().toISOString(), payment_id || null, req.params.id);
  res.json({ success: true });
});

app.delete('/api/payment-adjustments/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  const adj = db.prepare('SELECT * FROM payment_adjustments WHERE id = ?').get(req.params.id);
  if (!adj) return res.status(404).json({ error: 'Adjustment not found' });
  if (adj.status === 'applied') return res.status(400).json({ error: 'Cannot delete an applied adjustment' });
  db.prepare('DELETE FROM payment_adjustments WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// 1099 rows: the name the 1099 is filed under, the other name, and the masked Tax ID (never the full one)
function withTaxNames(row) {
  const { tax_id: encryptedTaxId, ...rest } = row;
  const taxId = decryptTaxId(encryptedTaxId);
  return { ...rest, ...taxName.getTaxNames({ ...row, name: row.engineer_name }), tax_id_masked: taxId ? maskTaxId(taxId) : '', has_tax_id: Boolean(encryptedTaxId) };
}

// 1099 Summary - totals per engineer for a tax year
app.get('/api/engineer-payments/1099-summary', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { year } = req.query;
  const taxYear = year || new Date().getFullYear();
  const data = get1099Totals(db, taxYear);
  res.json(data.map(withTaxNames));
});

// 1099-NEC worksheet: each form's fields for one tax year, Tax IDs masked
app.get('/api/engineer-payments/1099-worksheet', auth, adminOnly, (req, res) => {
  const { year } = req.query;
  if (!/^20\d{2}$/.test(year || '')) return res.status(400).json({ error: 'Choose a tax year.' });
  try {
    const db = getDb();
    const settings = Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key LIKE 'company_%'").all().map(s => [s.key, s.value]));
    res.set('Cache-Control', 'no-store');
    res.json(build1099Worksheet(db, year, settings, decryptTaxId));
  } catch (error) {
    console.error('Failed to build the 1099 worksheet:', error.message);
    res.status(500).json({ error: 'Could not build the 1099 worksheet. Try again.' });
  }
});

// Payment verification letter data
app.get('/api/engineer-payments/verification/:userId', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { period_start, period_end } = req.query;
  const user = db.prepare('SELECT id, name, engineer_id, email, start_date, created_at FROM users WHERE id = ?').get(req.params.userId);
  if (!user) return res.status(404).json({ error: 'Engineer not found' });

  const startDate = period_start || `${new Date().getFullYear()}-01-01`;
  const endDate = period_end || new Date().toISOString().split('T')[0];

  const payments = getLetterPayments(db, user.id, startDate, endDate)
    .map(({ amount, payment_date, payment_type, period_start, period_end }) => ({ amount, payment_date, payment_type, period_start, period_end }));

  // Without a recorded start date, the earliest payment is the best evidence of when the engagement began
  const firstPayment = db.prepare('SELECT MIN(payment_date) AS first_date FROM engineer_payments WHERE user_id = ?').get(req.params.userId);
  const engagedSince = user.start_date || firstPayment?.first_date || (user.created_at || '').substring(0, 10) || null;

  const totalPaid = payments.reduce((sum, p) => sum + p.amount, 0);
  const coveredMonths = new Set(payments.map(p => (p.period_start || p.payment_date).substring(0, 7))).size || 1;
  const avgMonthly = totalPaid / coveredMonths;

  // Get company info from settings
  const settings = {};
  db.prepare("SELECT key, value FROM settings").all().forEach(s => { settings[s.key] = s.value; });

  res.json({
    engineer: { ...user, engaged_since: engagedSince },
    period: { start: startDate, end: endDate },
    total_paid: totalPaid,
    payment_count: payments.length,
    avg_monthly: avgMonthly,
    months_active: coveredMonths,
    payments,
    company: {
      name: settings.company_name || '',
      address: settings.company_address || '',
      phone: settings.company_phone || '',
      email: settings.company_email || '',
      authorized_signer_name: settings.authorized_signer_name || '',
      signature_image: settings.signature_image || '',
      logo: settings.company_logo || '',
    }
  });
});

// My payments - for logged-in engineer to see their own payment history
app.get('/api/my-payments', auth, (req, res) => {
  const db = getDb();
  const payments = db.prepare(`
    SELECT id, amount, payment_date, payment_type, period_start, period_end, payment_method, notes
    FROM engineer_payments
    WHERE user_id = ?
    ORDER BY payment_date DESC
    LIMIT 20
  `).all(req.user.id);
  res.json(payments);
});

app.get('/api/my-payments/:id/details', auth, (req, res) => {
  const db = getDb();
  const payment = db.prepare('SELECT * FROM engineer_payments WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!payment) return res.status(404).json({ error: 'Payment not found' });

  const { period_start, period_end } = payment;
  if (!period_start || !period_end) return res.json({ payment, details: [] });

  const userId = req.user.id;
  const userInfo = db.prepare('SELECT pay_delay_months FROM users WHERE id = ?').get(userId);
  const delayMonths = userInfo?.pay_delay_months || 0;

  let tsStart = period_start, tsEnd = period_end;
  if (delayMonths > 0) {
    const shifted = getShiftedMonthRange(period_start, delayMonths);
    tsStart = shifted.start;
    tsEnd = shifted.end;
  }

  const rawTimesheets = db.prepare(`
    SELECT ts.id, ts.week_ending, ts.status, ts.period_start, ts.period_end, ts.percentage, ts.amount as fixed_amount,
           ts.ot_hours as ts_ot_hours, p.requires_daily_logs,
           p.id as project_id, p.name as project_name, p.project_type, p.overtime_type, c.name as customer_name,
           COALESCE(SUM(CASE WHEN te.entry_date BETWEEN ? AND ? THEN te.hours ELSE 0 END), 0) as total_hours,
           ep.pay_rate, ep.ot_pay_rate, ep.total_payment, ep.monthly_pay
    FROM timesheets ts
    JOIN projects p ON p.id = ts.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    WHERE ts.user_id = ?
    AND ts.status = 'approved'
    AND (
      (p.project_type != 'fixed_price' AND EXISTS (
        SELECT 1 FROM timesheet_entries te2 WHERE te2.timesheet_id = ts.id AND te2.entry_date BETWEEN ? AND ?
      ))
      OR (p.project_type = 'fixed_price' AND (
        ts.week_ending BETWEEN ? AND ?
        OR (ts.period_end IS NOT NULL AND ts.period_end BETWEEN ? AND ?)
      ))
    )
    GROUP BY ts.id
    ORDER BY p.name, ts.week_ending, ts.period_end
  `).all(tsStart, tsEnd, userId, tsStart, tsEnd, tsStart, tsEnd, tsStart, tsEnd);

  const details = rawTimesheets.map(ts => {
    let amount, payType = 'hourly';
    let regularHrs = ts.total_hours || 0, otHrs = 0;
    if (ts.project_type === 'fixed_price') {
      amount = ts.fixed_amount || 0;
      payType = 'fixed_price';
    } else if (ts.project_type === 'fixed_monthly') {
      amount = ts.monthly_pay || 0;
      payType = 'fixed_monthly';
    } else {
      const payRate = ts.pay_rate || 0;
      const otPayRate = ts.ot_pay_rate || 0;
      const otType = ts.overtime_type;
      const isMonthlyTs = ts.project_type !== 'fixed_price' && ts.requires_daily_logs === 0;
      regularHrs = ts.total_hours; otHrs = 0;

      if (isMonthlyTs) {
        if (ts.ts_ot_hours > 0 && otPayRate > 0) {
          otHrs = ts.ts_ot_hours;
          regularHrs = ts.total_hours - otHrs;
        }
      } else if (otType === 'weekly_40' && ts.total_hours > 40 && otPayRate > 0) {
        regularHrs = 40;
        otHrs = ts.total_hours - 40;
      } else if (otType === 'daily_8' && otPayRate > 0) {
        const entries = db.prepare('SELECT hours FROM timesheet_entries WHERE timesheet_id = ? AND entry_date BETWEEN ? AND ?').all(ts.id, tsStart, tsEnd);
        regularHrs = 0; otHrs = 0;
        for (const e of entries) {
          const h = e.hours || 0;
          regularHrs += Math.min(h, 8);
          otHrs += Math.max(0, h - 8);
        }
      }
      amount = regularHrs * payRate + otHrs * otPayRate;
    }
    return {
      project_name: ts.project_name,
      customer_name: ts.customer_name,
      pay_type: payType,
      total_hours: ts.total_hours,
      regular_hours: regularHrs,
      ot_hours: otHrs,
      pay_rate: ts.pay_rate || 0,
      ot_pay_rate: ts.ot_pay_rate || 0,
      total_pay: amount,
    };
  });

  res.json({ payment, details });
});

// ─── PURCHASE ORDERS ──────────────────────────────────────────────────────────

// Vendors CRUD
app.get('/api/vendors', auth, adminOnly, (req, res) => {
  const db = getDb();
  const vendors = db.prepare('SELECT * FROM vendors ORDER BY name').all();
  res.json(vendors);
});

app.post('/api/vendors', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { name, contact_name, email, phone, address, city_state_zip, payment_terms, notes } = req.body;
  if (!name) return res.status(400).json({ error: 'Vendor name is required' });
  const result = db.prepare('INSERT INTO vendors (name, contact_name, email, phone, address, city_state_zip, payment_terms, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    name, contact_name || null, email || null, phone || null, address || null, city_state_zip || null, payment_terms || 'Net 30', notes || null
  );
  res.json({ id: result.lastInsertRowid, message: 'Vendor created' });
});

app.put('/api/vendors/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { name, contact_name, email, phone, address, city_state_zip, payment_terms, notes } = req.body;
  if (!name) return res.status(400).json({ error: 'Vendor name is required' });
  db.prepare('UPDATE vendors SET name=?, contact_name=?, email=?, phone=?, address=?, city_state_zip=?, payment_terms=?, notes=? WHERE id=?').run(
    name, contact_name || null, email || null, phone || null, address || null, city_state_zip || null, payment_terms || 'Net 30', notes || null, req.params.id
  );
  res.json({ message: 'Vendor updated' });
});

app.delete('/api/vendors/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  const pos = db.prepare('SELECT COUNT(*) as count FROM purchase_orders WHERE vendor_id = ?').get(req.params.id);
  if (pos.count > 0) return res.status(400).json({ error: 'Cannot delete vendor with existing purchase orders' });
  if (vendorBillPayments.countForVendor(db, req.params.id) > 0) {
    return res.status(400).json({ error: 'Cannot delete vendor with recorded bill payments' });
  }
  db.prepare('DELETE FROM vendors WHERE id = ?').run(req.params.id);
  res.json({ message: 'Vendor deleted' });
});

// ─── VENDOR BILL PAYMENTS ────────────────────────────────────────────────────
// Bills paid without a purchase order, each with a printable remittance advice

function sendBillPaymentError(res, error) {
  if (error instanceof vendorBillPayments.BillPaymentError) {
    return res.status(error.status).json({ error: error.message });
  }
  console.error('Vendor bill payment failed', error);
  return res.status(500).json({ error: 'Could not save the bill payment' });
}

app.get('/api/vendor-bill-payments', auth, adminOnly, (req, res) => {
  const vendorId = req.query.vendor_id ? Number(req.query.vendor_id) : null;
  res.json(vendorBillPayments.listPayments(getDb(), { vendorId }));
});

app.get('/api/vendor-bill-payments/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  const payment = vendorBillPayments.getPayment(db, req.params.id);
  if (!payment) return res.status(404).json({ error: 'Bill payment not found' });
  res.json({ payment, settings: remittanceEmail.publicSettings(loadSettings(db)) });
});

function loadSettings(db) {
  return Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));
}

// Emails the remittance advice as a PDF. Nothing is sent unless the admin presses Send.
app.post('/api/vendor-bill-payments/:id/email', auth, adminOnly, async (req, res) => {
  const db = getDb();
  const payment = vendorBillPayments.getPayment(db, req.params.id);
  if (!payment) return res.status(404).json({ error: 'Bill payment not found' });
  const settings = loadSettings(db);
  if (!settings.smtp_email || !settings.smtp_password) {
    return res.status(400).json({ error: 'Email not configured. Set up SMTP in Settings.' });
  }

  let recipients;
  try {
    recipients = remittanceEmail.validateRecipients(req.body || {});
  } catch (error) {
    if (error instanceof remittanceEmail.RemittanceEmailError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
  const { toList, ccList, note } = recipients;

  try {
    const browser = await invoicePdf.launchPdfBrowser();
    let pdf;
    try {
      pdf = await invoicePdf.renderPdf(browser, remittanceEmail.buildRemittanceHtml({ payment, settings }), remittanceEmail.REMITTANCE_PDF_OPTIONS);
    } finally {
      await browser.close();
    }
    const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user: settings.smtp_email, pass: settings.smtp_password } });
    await transporter.sendMail({
      from: settings.smtp_email,
      to: toList.join(', '),
      cc: ccList.length > 0 ? ccList.join(', ') : undefined,
      subject: remittanceEmail.buildRemittanceSubject({ payment, settings }),
      html: remittanceEmail.buildRemittanceEmailHtml({ payment, settings, note }),
      attachments: [{ filename: remittanceEmail.buildRemittanceFilename(payment), content: pdf, contentType: 'application/pdf' }],
    });
    vendorBillPayments.recordEmailed(db, payment.id, toList.join(', '));
    const copied = ccList.length ? ` (CC: ${ccList.join(', ')})` : '';
    res.json({ success: true, message: `Remittance emailed to ${toList.join(', ')}${copied}` });
  } catch (err) {
    console.error('Failed to email remittance:', err);
    res.status(500).json({ error: 'Failed to send email: ' + err.message });
  }
});

app.post('/api/vendor-bill-payments', auth, adminOnly, lockClosedYear.vendorBillPayment, (req, res) => {
  try {
    const id = vendorBillPayments.createPayment(getDb(), req.body || {});
    res.json({ success: true, id });
  } catch (error) {
    sendBillPaymentError(res, error);
  }
});

app.put('/api/vendor-bill-payments/:id', auth, adminOnly, lockClosedYear.vendorBillPayment, (req, res) => {
  try {
    vendorBillPayments.updatePayment(getDb(), Number(req.params.id), req.body || {});
    res.json({ success: true });
  } catch (error) {
    sendBillPaymentError(res, error);
  }
});

app.delete('/api/vendor-bill-payments/:id', auth, adminOnly, lockClosedYear.vendorBillPayment, (req, res) => {
  try {
    vendorBillPayments.deletePayment(getDb(), Number(req.params.id));
    res.json({ success: true });
  } catch (error) {
    sendBillPaymentError(res, error);
  }
});

// Purchase Orders CRUD
app.get('/api/purchase-orders', auth, adminOnly, (req, res) => {
  const db = getDb();
  const pos = db.prepare(`
    SELECT po.*, v.name as vendor_name, p.name as project_name, p.po_number as project_po_number,
           p.project_type, c.name as customer_name
    FROM purchase_orders po
    JOIN vendors v ON v.id = po.vendor_id
    LEFT JOIN projects p ON p.id = po.project_id
    LEFT JOIN customers c ON c.id = p.customer_id
    ORDER BY po.created_at DESC
  `).all();
  const lineItemStmt = db.prepare('SELECT * FROM po_line_items WHERE purchase_order_id = ? ORDER BY id');
  const paymentStmt = db.prepare('SELECT * FROM po_payments WHERE purchase_order_id = ? ORDER BY payment_date');
  const result = pos.map(po => ({
    ...po,
    line_items: lineItemStmt.all(po.id),
    payments: paymentStmt.all(po.id),
  }));
  res.json(result);
});

app.get('/api/purchase-orders/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  const po = db.prepare(`
    SELECT po.*, v.name as vendor_name, v.contact_name as vendor_contact, v.email as vendor_email,
           v.phone as vendor_phone, v.address as vendor_address, v.city_state_zip as vendor_city_state_zip,
           v.payment_terms as vendor_payment_terms,
           p.name as project_name, p.po_number as project_po_number, c.name as customer_name
    FROM purchase_orders po
    JOIN vendors v ON v.id = po.vendor_id
    LEFT JOIN projects p ON p.id = po.project_id
    LEFT JOIN customers c ON c.id = p.customer_id
    WHERE po.id = ?
  `).get(req.params.id);
  if (!po) return res.status(404).json({ error: 'Purchase order not found' });
  po.line_items = db.prepare('SELECT * FROM po_line_items WHERE purchase_order_id = ? ORDER BY id').all(po.id);
  po.payments = db.prepare('SELECT * FROM po_payments WHERE purchase_order_id = ? ORDER BY payment_date').all(po.id);
  const settings = {};
  db.prepare("SELECT key, value FROM settings").all().forEach(r => { settings[r.key] = r.value; });
  res.json({ po, settings: getCompanyDetails(settings) });
});

app.post('/api/purchase-orders/:id/email', auth, adminOnly, async (req, res) => {
  const db = getDb();
  const po = db.prepare(`
    SELECT po.*, v.name as vendor_name, v.contact_name as vendor_contact, v.email as vendor_email,
           v.phone as vendor_phone, v.address as vendor_address, v.city_state_zip as vendor_city_state_zip,
           v.payment_terms as vendor_payment_terms,
           p.name as project_name, p.po_number as project_po_number, c.name as customer_name
    FROM purchase_orders po
    JOIN vendors v ON v.id = po.vendor_id
    LEFT JOIN projects p ON p.id = po.project_id
    LEFT JOIN customers c ON c.id = p.customer_id
    WHERE po.id = ?
  `).get(req.params.id);
  if (!po) return res.status(404).json({ error: 'Purchase order not found' });

  po.line_items = db.prepare('SELECT * FROM po_line_items WHERE purchase_order_id = ? ORDER BY id').all(po.id);

  const settings = {};
  db.prepare("SELECT key, value FROM settings").all().forEach(r => { settings[r.key] = r.value; });

  if (!settings.smtp_email || !settings.smtp_password) {
    return res.status(400).json({ error: 'Email not configured. Set up SMTP in Settings.' });
  }

  const adminEmail = settings.admin_notification_email || settings.smtp_email;
  const formatMoney = (amt) => `$${(amt || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtDate = (d) => {
    if (!d) return '';
    const dt = new Date(String(d).includes('T') ? d : d + 'T00:00:00');
    return isNaN(dt.getTime()) ? d : dt.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' });
  };

  const lineItemRows = po.line_items.map((item, i) => `
    <tr>
      <td style="border:1px solid #ccc;padding:6px 8px;">${i + 1}</td>
      <td style="border:1px solid #ccc;padding:6px 8px;">${item.description}</td>
      <td style="border:1px solid #ccc;padding:6px 8px;text-align:right;">${item.quantity}</td>
      <td style="border:1px solid #ccc;padding:6px 8px;text-align:right;">${formatMoney(item.unit_price)}</td>
      <td style="border:1px solid #ccc;padding:6px 8px;text-align:right;">${formatMoney(item.amount)}</td>
    </tr>
  `).join('');

  const poContentHtml = `
    <div style="font-family:Arial,sans-serif;color:#000;max-width:700px;margin:0 auto;padding:20px;">
      <div style="display:flex;justify-content:space-between;margin-bottom:20px;">
        <div>
          ${settings.company_logo ? `<img src="${settings.company_logo}" style="max-width:120px;max-height:60px;margin-bottom:8px;" />` : ''}
          <div style="font-weight:bold;font-size:16px;">${settings.company_name || ''}</div>
          ${settings.company_address ? `<div style="font-size:12px;">${settings.company_address}</div>` : ''}
          ${settings.company_city_state_zip ? `<div style="font-size:12px;">${settings.company_city_state_zip}</div>` : ''}
          ${settings.company_phone ? `<div style="font-size:12px;">Phone: ${settings.company_phone}</div>` : ''}
          ${settings.company_fax ? `<div style="font-size:12px;">Fax: ${settings.company_fax}</div>` : ''}
          ${settings.company_email ? `<div style="font-size:12px;">${settings.company_email}</div>` : ''}
        </div>
        <div style="text-align:right;">
          <h2 style="color:#2563eb;margin:0 0 4px;font-size:22px;">PURCHASE ORDER</h2>
          <div style="font-size:14px;"><strong>${po.po_number}</strong></div>
          <div style="font-size:12px;">Date: ${fmtDate(po.issue_date)}</div>
          ${po.due_date ? `<div style="font-size:12px;">Due: ${fmtDate(po.due_date)}</div>` : ''}
          ${po.vendor_quote_number ? `<div style="font-size:12px;">Vendor Quote: ${po.vendor_quote_number}</div>` : ''}
        </div>
      </div>
      <div style="display:flex;gap:20px;margin-bottom:20px;">
        <div style="flex:1;padding:10px;background:#f5f5f5;border:1px solid #ddd;">
          <strong>Vendor:</strong><br/>${po.vendor_name}
          ${po.vendor_contact ? `<br/>${po.vendor_contact}` : ''}
          ${po.vendor_address ? `<br/>${po.vendor_address}` : ''}
          ${po.vendor_city_state_zip ? `<br/>${po.vendor_city_state_zip}` : ''}
        </div>
        ${po.ship_to ? `<div style="flex:1;padding:10px;background:#f5f5f5;border:1px solid #ddd;"><strong>Ship To:</strong><br/>${po.ship_to.replace(/\n/g, '<br/>')}</div>` : ''}
      </div>
      <table style="width:100%;border-collapse:collapse;margin-bottom:16px;font-size:13px;">
        <thead>
          <tr style="background:#333;color:#fff;">
            <th style="padding:6px 8px;text-align:left;">#</th>
            <th style="padding:6px 8px;text-align:left;">Description</th>
            <th style="padding:6px 8px;text-align:right;">Qty</th>
            <th style="padding:6px 8px;text-align:right;">Unit Price</th>
            <th style="padding:6px 8px;text-align:right;">Amount</th>
          </tr>
        </thead>
        <tbody>${lineItemRows}</tbody>
      </table>
      ${po.tax_amount > 0 ? `
      <div style="text-align:right;font-size:13px;margin-bottom:4px;">Subtotal: ${formatMoney(po.subtotal)}</div>
      <div style="text-align:right;font-size:13px;margin-bottom:4px;">Sales tax (${Number(po.tax_rate)}%): ${formatMoney(po.tax_amount)}</div>` : ''}
      <div style="text-align:right;font-size:16px;font-weight:bold;margin-bottom:16px;">
        Total: ${formatMoney(po.total_amount)}
      </div>
      ${po.terms || po.vendor_payment_terms ? `<div style="margin-bottom:12px;"><strong>Terms:</strong> ${po.terms || 'Payment Terms: ' + po.vendor_payment_terms}</div>` : ''}
      ${po.notes ? `<div style="margin-bottom:12px;"><strong>Notes:</strong> ${po.notes}</div>` : ''}
      <div style="margin-top:20px;padding:10px;background:#f0f7ff;border:1px solid #cce;text-align:center;font-size:13px;">
        Please confirm acceptance of this Purchase Order by replying to this email referencing PO # <strong>${po.po_number}</strong>.
      </div>
    </div>
  `;

  const pdfHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>@page { margin: 0.25in; size: letter; } body { margin: 0; padding: 0; }</style></head><body>${poContentHtml}</body></html>`;

  try {
    let browserOptions;
    const isLocal = process.platform === 'win32' || !process.env.RENDER;

    if (isLocal) {
      const fs = require('fs');
      const possiblePaths = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        process.env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        process.env.LOCALAPPDATA + '\\Microsoft\\Edge\\Application\\msedge.exe',
      ];
      const chromePath = possiblePaths.find(p => fs.existsSync(p));
      if (!chromePath) {
        throw new Error('No compatible browser found. Install Chrome or Edge for PDF generation.');
      }
      browserOptions = { executablePath: chromePath, headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] };
    } else {
      browserOptions = {
        args: chromium.args,
        defaultViewport: chromium.defaultViewport,
        executablePath: await chromium.executablePath(),
        headless: chromium.headless,
      };
    }

    const browser = await puppeteer.launch(browserOptions);
    const pdfPage = await browser.newPage();
    await pdfPage.setContent(pdfHtml, { waitUntil: 'networkidle0' });
    const pdfBuffer = await pdfPage.pdf({ format: 'Letter', printBackground: true, margin: { top: '0.25in', right: '0.25in', bottom: '0.25in', left: '0.25in' } });
    await browser.close();

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: settings.smtp_email, pass: settings.smtp_password },
    });

    const toList = [];
    if (po.vendor_email) toList.push(po.vendor_email);
    if (adminEmail && !toList.includes(adminEmail)) toList.push(adminEmail);
    if (toList.length === 0) {
      return res.status(400).json({ error: 'No vendor email or admin email configured' });
    }

    const emailBody = `
      <div style="font-family:Arial,sans-serif;max-width:600px;">
        <p>Please find attached Purchase Order <strong>${po.po_number}</strong>.</p>
        <p><strong>PO Summary:</strong></p>
        <ul>
          <li>PO #: ${po.po_number}</li>
          <li>Vendor: ${po.vendor_name}</li>
          <li>Amount: ${formatMoney(po.total_amount)}</li>
          ${po.due_date ? `<li>Due Date: ${fmtDate(po.due_date)}</li>` : ''}
          ${po.vendor_quote_number ? `<li>Vendor Quote: ${po.vendor_quote_number}</li>` : ''}
        </ul>
        <p>Please confirm acceptance by replying to this email referencing PO # <strong>${po.po_number}</strong>.</p>
        <p>Thank you,</p>
        <p style="color:#666;font-size:12px;">${settings.company_name || 'UTech'}</p>
      </div>
    `;

    await transporter.sendMail({
      from: settings.smtp_email,
      to: toList.join(', '),
      subject: `Purchase Order ${po.po_number} from ${settings.company_name || 'UTech'}`,
      html: emailBody,
      attachments: [{
        filename: `${po.po_number}.pdf`,
        content: pdfBuffer,
        contentType: 'application/pdf'
      }]
    });

    res.json({ message: `PO emailed to ${toList.join(', ')}` });
  } catch (err) {
    console.error('PO email error:', err);
    res.status(500).json({ error: 'Failed to send email: ' + err.message });
  }
});

const MAX_TAX_RATE_PERCENT = 100;
const DEFAULT_PO_TAX_RATE_PERCENT = 6; // Michigan sales tax; overridden by the default_po_tax_rate setting

// tax_rate is a percent (6 = 6%); tax is rounded to the cent
function calculatePoTotals(items, taxRatePercent) {
  const subtotal = items.reduce((s, i) => s + ((i.quantity || 1) * (i.unit_price || 0)), 0);
  const taxAmount = Math.round(subtotal * (taxRatePercent / 100) * 100) / 100;
  return { subtotal, taxRate: taxRatePercent, taxAmount, totalAmount: subtotal + taxAmount };
}

function parseTaxRate(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const rate = parseFloat(value);
  if (!Number.isFinite(rate) || rate < 0 || rate > MAX_TAX_RATE_PERCENT) return null;
  return rate;
}

app.post('/api/purchase-orders', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { vendor_id, project_id, po_number, issue_date, due_date, vendor_quote_number, ship_to, notes, terms, line_items, tax_rate } = req.body;
  if (!vendor_id) return res.status(400).json({ error: 'Vendor is required' });
  const savedDefault = db.prepare("SELECT value FROM settings WHERE key = 'default_po_tax_rate'").get()?.value;
  const defaultRate = parseTaxRate(savedDefault, DEFAULT_PO_TAX_RATE_PERCENT) ?? DEFAULT_PO_TAX_RATE_PERCENT;
  const taxRatePercent = parseTaxRate(tax_rate, defaultRate);
  if (taxRatePercent === null) return res.status(400).json({ error: 'Sales tax must be a percent between 0 and 100' });

  let finalPoNumber = po_number;
  if (!finalPoNumber) {
    const last = db.prepare("SELECT po_number FROM purchase_orders WHERE po_number LIKE 'PO-%' ORDER BY id DESC LIMIT 1").get();
    const nextNum = last ? parseInt(last.po_number.replace('PO-', '')) + 1 : 1001;
    finalPoNumber = `PO-${nextNum}`;
  }

  const existing = db.prepare('SELECT id FROM purchase_orders WHERE po_number = ?').get(finalPoNumber);
  if (existing) return res.status(400).json({ error: 'PO number already exists' });

  const items = line_items || [];
  const { subtotal, taxRate, taxAmount, totalAmount } = calculatePoTotals(items, taxRatePercent);

  const result = db.prepare('INSERT INTO purchase_orders (po_number, vendor_id, project_id, status, issue_date, due_date, vendor_quote_number, subtotal, tax_rate, tax_amount, total_amount, ship_to, notes, terms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    finalPoNumber, vendor_id, project_id || null, 'draft', issue_date || new Date().toISOString().split('T')[0], due_date || null, vendor_quote_number || null, subtotal, taxRate, taxAmount, totalAmount, ship_to || null, notes || null, terms || null
  );

  const poId = result.lastInsertRowid;
  const insertItem = db.prepare('INSERT INTO po_line_items (purchase_order_id, description, quantity, unit_price, amount) VALUES (?, ?, ?, ?, ?)');
  for (const item of items) {
    const qty = item.quantity || 1;
    const price = item.unit_price || 0;
    insertItem.run(poId, item.description || '', qty, price, qty * price);
  }

  res.json({ id: poId, po_number: finalPoNumber, message: 'Purchase order created' });
});

app.put('/api/purchase-orders/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { vendor_id, project_id, po_number, status, issue_date, due_date, vendor_quote_number, ship_to, notes, terms, line_items, invoice_notes, tax_rate } = req.body;
  const current = db.prepare('SELECT tax_rate FROM purchase_orders WHERE id = ?').get(req.params.id);
  if (!current) return res.status(404).json({ error: 'Purchase order not found' });
  const taxRatePercent = parseTaxRate(tax_rate, current.tax_rate || 0);
  if (taxRatePercent === null) return res.status(400).json({ error: 'Sales tax must be a percent between 0 and 100' });

  const items = line_items || [];
  const { subtotal, taxRate, taxAmount, totalAmount } = calculatePoTotals(items, taxRatePercent);

  db.prepare('UPDATE purchase_orders SET vendor_id=?, project_id=?, po_number=?, status=?, issue_date=?, due_date=?, vendor_quote_number=?, subtotal=?, tax_rate=?, tax_amount=?, total_amount=?, ship_to=?, notes=?, terms=? WHERE id=?').run(
    vendor_id, project_id || null, po_number, status || 'draft', issue_date || null, due_date || null, vendor_quote_number || null, subtotal, taxRate, taxAmount, totalAmount, ship_to || null, notes || null, terms || null, req.params.id
  );
  if (invoice_notes !== undefined) {
    db.prepare('UPDATE purchase_orders SET invoice_notes = ? WHERE id = ?').run((invoice_notes || '').trim() || null, req.params.id);
  }

  db.prepare('DELETE FROM po_line_items WHERE purchase_order_id = ?').run(req.params.id);
  const insertItem = db.prepare('INSERT INTO po_line_items (purchase_order_id, description, quantity, unit_price, amount) VALUES (?, ?, ?, ?, ?)');
  for (const item of items) {
    const qty = item.quantity || 1;
    const price = item.unit_price || 0;
    insertItem.run(req.params.id, item.description || '', qty, price, qty * price);
  }

  res.json({ message: 'Purchase order updated' });
});

app.delete('/api/purchase-orders/:id', auth, adminOnly, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM po_line_items WHERE purchase_order_id = ?').run(req.params.id);
  db.prepare('DELETE FROM po_payments WHERE purchase_order_id = ?').run(req.params.id);
  db.prepare('DELETE FROM purchase_orders WHERE id = ?').run(req.params.id);
  res.json({ message: 'Purchase order deleted' });
});

// PO Payments
app.post('/api/purchase-orders/:id/payments', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { amount, payment_date, payment_method, reference_number, notes, invoice_notes } = req.body;
  if (!amount || !payment_date) return res.status(400).json({ error: 'Amount and payment date are required' });

  db.prepare('INSERT INTO po_payments (purchase_order_id, amount, payment_date, payment_method, reference_number, notes) VALUES (?, ?, ?, ?, ?, ?)').run(
    req.params.id, parseFloat(amount), payment_date, payment_method || null, reference_number || null, notes || null
  );
  if (invoice_notes !== undefined) {
    db.prepare('UPDATE purchase_orders SET invoice_notes = ? WHERE id = ?').run(invoice_notes.trim() || null, req.params.id);
  }

  const totalPaid = db.prepare('SELECT COALESCE(SUM(amount), 0) as total FROM po_payments WHERE purchase_order_id = ?').get(req.params.id).total;
  const po = db.prepare('SELECT total_amount FROM purchase_orders WHERE id = ?').get(req.params.id);
  const newStatus = totalPaid >= (po.total_amount - 0.01) ? 'paid' : 'issued';
  db.prepare('UPDATE purchase_orders SET amount_paid = ?, status = ? WHERE id = ?').run(totalPaid, newStatus, req.params.id);

  res.json({ message: 'Payment recorded', amount_paid: totalPaid });
});

// ─── BACKUP & RESTORE ─────────────────────────────────────────────────────────

// Backup all company data
app.get('/api/backup', auth, adminOnly, (req, res) => {
  const db = getDb();
  try {
    const backup = {
      version: '1.0',
      created_at: new Date().toISOString(),
      data: {
        customers: db.prepare('SELECT * FROM customers').all(),
        customer_contacts: db.prepare('SELECT * FROM customer_contacts').all(),
        projects: db.prepare('SELECT * FROM projects').all(),
        users: db.prepare('SELECT * FROM users').all(),
        engineer_projects: db.prepare('SELECT * FROM engineer_projects').all(),
        timesheets: db.prepare('SELECT * FROM timesheets').all(),
        timesheet_entries: db.prepare('SELECT * FROM timesheet_entries').all(),
        invoices: db.prepare('SELECT * FROM invoices').all(),
        payments: db.prepare('SELECT * FROM payments').all(),
        settings: db.prepare('SELECT * FROM settings').all(),
        holidays: db.prepare('SELECT * FROM holidays').all(),
        engineer_payments: db.prepare('SELECT * FROM engineer_payments').all(),
        vendors: db.prepare('SELECT * FROM vendors').all(),
        purchase_orders: db.prepare('SELECT * FROM purchase_orders').all(),
        po_line_items: db.prepare('SELECT * FROM po_line_items').all(),
        po_payments: db.prepare('SELECT * FROM po_payments').all(),
        dashboard_messages: db.prepare('SELECT * FROM dashboard_messages').all(),
        dashboard_message_dismissals: db.prepare('SELECT * FROM dashboard_message_dismissals').all(),
        month_confirmations: db.prepare('SELECT * FROM month_confirmations').all(),
        overpayment_writeoffs: db.prepare('SELECT * FROM overpayment_writeoffs').all(),
        user_profile_history: db.prepare('SELECT * FROM user_profile_history').all(),
      }
    };

    res.json(backup);
  } catch (err) {
    console.error('Backup error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Restore from backup
app.post('/api/restore', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { backup } = req.body;

  if (!backup || !backup.data) {
    return res.status(400).json({ error: 'Invalid backup file' });
  }

  try {
    // Disable foreign key checks during restore
    db.pragma('foreign_keys = OFF');

    const txn = db.transaction(() => {
      // Clear existing data (except current admin user)
      const currentUserId = req.user.id;
      db.prepare('DELETE FROM po_payments').run();
      db.prepare('DELETE FROM po_line_items').run();
      db.prepare('DELETE FROM purchase_orders').run();
      db.prepare('DELETE FROM vendors').run();
      db.prepare('DELETE FROM engineer_payments').run();
      db.prepare('DELETE FROM payments').run();
      db.prepare('DELETE FROM invoices').run();
      db.prepare('DELETE FROM timesheet_entries').run();
      db.prepare('DELETE FROM timesheets').run();
      db.prepare('DELETE FROM engineer_projects').run();
      db.prepare('DELETE FROM projects').run();
      db.prepare('DELETE FROM customer_contacts').run();
      db.prepare('DELETE FROM customers').run();
      db.prepare('DELETE FROM users WHERE id != ?').run(currentUserId);
      db.prepare('DELETE FROM settings').run();
      db.prepare('DELETE FROM holidays').run();
      db.prepare('DELETE FROM dashboard_message_dismissals').run();
      db.prepare('DELETE FROM dashboard_messages').run();
      db.prepare('DELETE FROM month_confirmations').run();
      db.prepare('DELETE FROM overpayment_writeoffs').run();
      db.prepare('DELETE FROM user_profile_history').run();

      // Restore customers
      if (backup.data.customers) {
        for (const c of backup.data.customers) {
          db.prepare('INSERT INTO customers (id, name, contact, email, phone, address, supplier_number, payment_terms, ap_email, edi_invoicing, currency_symbol, send_invoice_to_self, invoice_layout, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
            c.id, c.name, c.contact, c.email, c.phone, c.address, c.supplier_number, c.payment_terms, c.ap_email || null, c.edi_invoicing || 0, c.currency_symbol || '$', c.send_invoice_to_self || 0, normalizeInvoiceLayout(c.invoice_layout), c.created_at
          );
        }
      }

      // Restore customer_contacts
      if (backup.data.customer_contacts) {
        for (const c of backup.data.customer_contacts) {
          db.prepare('INSERT INTO customer_contacts (id, customer_id, name, title, email, phone, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            c.id, c.customer_id, c.name, c.title, c.email, c.phone, c.created_at || null
          );
        }
      }

      // Restore projects
      if (backup.data.projects) {
        restoreProjects(db, backup.data.projects);
      }

      // Restore users (except current admin) - preserve original passwords
      if (backup.data.users) {
        for (const u of backup.data.users) {
          if (u.id === currentUserId) continue;
          restoreUser(db, u);
        }
      }

      // Restore engineer_projects
      if (backup.data.engineer_projects) {
        for (const ep of backup.data.engineer_projects) {
          db.prepare('INSERT OR IGNORE INTO engineer_projects (id, user_id, project_id, pay_rate, bill_rate, total_payment, monthly_pay, monthly_bill, max_hours, ot_pay_rate, ot_bill_rate, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
            ep.id, ep.user_id, ep.project_id, ep.pay_rate, ep.bill_rate, ep.total_payment || 0, ep.monthly_pay || 0, ep.monthly_bill || 0, ep.max_hours || 0, ep.ot_pay_rate || 0, ep.ot_bill_rate || 0, ep.created_at || null
          );
        }
      }

      // Restore timesheets
      if (backup.data.timesheets) {
        for (const t of backup.data.timesheets) {
          db.prepare('INSERT INTO timesheets (id, user_id, project_id, week_ending, status, submitted_at, approved_at, approved_by, period_start, period_end, percentage, amount, ot_hours, units, invoice_id, paid_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
            t.id, t.user_id, t.project_id, t.week_ending, t.status, t.submitted_at, t.approved_at, t.approved_by, t.period_start, t.period_end, t.percentage || 0, t.amount || 0, t.ot_hours || 0, t.units || 0, t.invoice_id || null, t.paid_date || null, t.created_at
          );
        }
      }

      // Restore timesheet_entries
      if (backup.data.timesheet_entries) {
        for (const e of backup.data.timesheet_entries) {
          db.prepare('INSERT INTO timesheet_entries (id, timesheet_id, entry_date, start_time, end_time, hours, description, shift, lunch_break, invoice_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
            e.id, e.timesheet_id, e.entry_date, e.start_time, e.end_time, e.hours, e.description, e.shift, e.lunch_break || 0, e.invoice_id || null, e.created_at || null
          );
        }
      }

      // Restore invoices
      if (backup.data.invoices) {
        for (const i of backup.data.invoices) {
          db.prepare('INSERT INTO invoices (id, project_id, invoice_number, period_start, period_end, total_hours, total_amount, amount_paid, status, paid_date, voided_date, notes, emailed_at, received_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
            i.id, i.project_id, i.invoice_number, i.period_start, i.period_end, i.total_hours, i.total_amount, i.amount_paid, i.status, i.paid_date, i.voided_date, i.notes, i.emailed_at || null, i.received_at || null, i.created_at
          );
        }
      }

      // Restore payments
      if (backup.data.payments) {
        for (const p of backup.data.payments) {
          db.prepare('INSERT INTO payments (id, invoice_id, amount, payment_date, payment_method, reference_number, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
            p.id, p.invoice_id, p.amount, p.payment_date, p.payment_method, p.reference_number, p.notes, p.created_at
          );
        }
      }

      // Restore settings
      if (backup.data.settings) {
        for (const s of backup.data.settings) {
          db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(s.key, s.value);
        }
      }

      // Restore holidays
      if (backup.data.holidays) {
        for (const h of backup.data.holidays) {
          db.prepare('INSERT INTO holidays (id, name, date, hours, created_at) VALUES (?, ?, ?, ?, ?)').run(
            h.id, h.name, h.date, h.hours || 8, h.created_at
          );
        }
      }

      if (backup.data.engineer_payments) {
        for (const ep of backup.data.engineer_payments) {
          db.prepare('INSERT INTO engineer_payments (id, user_id, amount, payment_date, payment_type, period_start, period_end, reference_number, payment_method, notes, cleared, cleared_payroll_period, created_at, covered_timesheet_ids) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
            ep.id, ep.user_id, ep.amount, ep.payment_date, ep.payment_type, ep.period_start, ep.period_end, ep.reference_number, ep.payment_method, ep.notes, ep.cleared || 0, ep.cleared_payroll_period || null, ep.created_at, ep.covered_timesheet_ids || null
          );
        }
      }

      if (backup.data.vendors) {
        for (const v of backup.data.vendors) {
          db.prepare('INSERT INTO vendors (id, name, contact_name, email, phone, address, city_state_zip, payment_terms, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
            v.id, v.name, v.contact_name, v.email, v.phone, v.address, v.city_state_zip, v.payment_terms, v.notes, v.created_at
          );
        }
      }

      if (backup.data.purchase_orders) {
        for (const po of backup.data.purchase_orders) {
          db.prepare('INSERT INTO purchase_orders (id, po_number, vendor_id, project_id, status, issue_date, due_date, vendor_quote_number, subtotal, tax_rate, tax_amount, total_amount, amount_paid, ship_to, notes, terms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
            po.id, po.po_number, po.vendor_id, po.project_id, po.status, po.issue_date, po.due_date, po.vendor_quote_number || null, po.subtotal, po.tax_rate, po.tax_amount, po.total_amount, po.amount_paid || 0, po.ship_to, po.notes, po.terms, po.created_at
          );
        }
      }

      if (backup.data.po_line_items) {
        for (const li of backup.data.po_line_items) {
          db.prepare('INSERT INTO po_line_items (id, purchase_order_id, description, quantity, unit_price, amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            li.id, li.purchase_order_id, li.description, li.quantity, li.unit_price, li.amount, li.created_at
          );
        }
      }

      if (backup.data.po_payments) {
        for (const pp of backup.data.po_payments) {
          db.prepare('INSERT INTO po_payments (id, purchase_order_id, amount, payment_date, payment_method, reference_number, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
            pp.id, pp.purchase_order_id, pp.amount, pp.payment_date, pp.payment_method, pp.reference_number, pp.notes, pp.created_at
          );
        }
      }

      if (backup.data.dashboard_messages) {
        for (const m of backup.data.dashboard_messages) {
          db.prepare('INSERT INTO dashboard_messages (id, target_type, target_user_id, message, priority, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
            m.id, m.target_type, m.target_user_id, m.message, m.priority, m.expires_at, m.created_by, m.created_at
          );
        }
      }

      if (backup.data.dashboard_message_dismissals) {
        for (const d of backup.data.dashboard_message_dismissals) {
          db.prepare('INSERT INTO dashboard_message_dismissals (id, message_id, user_id, dismissed_at) VALUES (?, ?, ?, ?)').run(
            d.id, d.message_id, d.user_id, d.dismissed_at
          );
        }
      }

      if (backup.data.month_confirmations) {
        for (const mc of backup.data.month_confirmations) {
          db.prepare('INSERT INTO month_confirmations (id, user_id, month, confirmed_at) VALUES (?, ?, ?, ?)').run(
            mc.id, mc.user_id, mc.month, mc.confirmed_at
          );
        }
      }

      if (backup.data.overpayment_writeoffs) {
        for (const ow of backup.data.overpayment_writeoffs) {
          db.prepare('INSERT INTO overpayment_writeoffs (id, user_id, amount, reason, year, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
            ow.id, ow.user_id, ow.amount, ow.reason, ow.year, ow.created_at
          );
        }
      }

      if (backup.data.user_profile_history) {
        for (const h of backup.data.user_profile_history) {
          db.prepare('INSERT INTO user_profile_history (id, user_id, changed_by, field_name, old_value, new_value, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            h.id, h.user_id, h.changed_by, h.field_name, h.old_value, h.new_value, h.changed_at
          );
        }
      }
    });

    txn();
    db.pragma('foreign_keys = ON');
    res.json({ success: true, message: 'Backup restored successfully. All data and passwords preserved.' });
  } catch (err) {
    db.pragma('foreign_keys = ON');
    console.error('Restore error:', err);
    res.status(500).json({ error: err.message });
  }
});

// Reset company - start fresh
app.post('/api/reset-company', auth, adminOnly, (req, res) => {
  const db = getDb();
  const { confirm } = req.body;

  if (confirm !== 'RESET') {
    return res.status(400).json({ error: 'Please confirm by sending confirm: "RESET"' });
  }

  try {
    const currentUserId = req.user.id;

    const txn = db.transaction(() => {
      db.prepare('DELETE FROM payments').run();
      db.prepare('DELETE FROM invoices').run();
      db.prepare('DELETE FROM timesheet_entries').run();
      db.prepare('DELETE FROM timesheets').run();
      db.prepare('DELETE FROM engineer_projects').run();
      db.prepare('DELETE FROM projects').run();
      db.prepare('DELETE FROM customer_contacts').run();
      db.prepare('DELETE FROM customers').run();
      db.prepare('DELETE FROM users WHERE id != ?').run(currentUserId);
      // Keep settings (company info, etc.)
    });

    txn();
    res.json({ success: true, message: 'Company data cleared. You can now start fresh.' });
  } catch (err) {
    console.error('Reset error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── SEED DATA (for testing) ──────────────────────────────────────────────────

app.post('/api/seed-demo-data', auth, adminOnly, (req, res) => {
  const db = getDb();

  try {
    const customerNames = [
      'Acme Corporation', 'TechFlow Industries', 'Global Systems Inc', 'Metro Solutions',
      'Summit Energy', 'Pacific Manufacturing', 'Delta Automation', 'Precision Controls',
      'Atlas Engineering', 'Vertex Technologies'
    ];

    const projectTypes = ['System Upgrade', 'Maintenance Contract', 'New Installation', 'Retrofit Project', 'Consulting'];
    const cities = ['Houston, TX 77001', 'Dallas, TX 75201', 'Austin, TX 78701', 'San Antonio, TX 78201', 'Fort Worth, TX 76101'];

    const engineerData = [
      { name: 'John Smith', email: 'john.smith@test.com', engineer_id: 'ENG001' },
      { name: 'Sarah Johnson', email: 'sarah.j@test.com', engineer_id: 'ENG002' },
      { name: 'Mike Williams', email: 'mike.w@test.com', engineer_id: 'ENG003' },
      { name: 'Emily Davis', email: 'emily.d@test.com', engineer_id: 'ENG004' },
      { name: 'Robert Brown', email: 'robert.b@test.com', engineer_id: 'ENG005' },
    ];

    const hash = bcrypt.hashSync('test123', 10);

    // Create engineers
    const engineerIds = [];
    for (const eng of engineerData) {
      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(eng.email);
      if (existing) {
        engineerIds.push(existing.id);
      } else {
        const result = db.prepare('INSERT INTO users (name, email, password, role, engineer_id) VALUES (?, ?, ?, ?, ?)').run(eng.name, eng.email, hash, 'engineer', eng.engineer_id);
        engineerIds.push(result.lastInsertRowid);
      }
    }

    // Create customers and projects
    const projectIds = [];
    let poCounter = 10000;

    for (const custName of customerNames) {
      const existing = db.prepare('SELECT id FROM customers WHERE name = ?').get(custName);
      let customerId;
      if (existing) {
        customerId = existing.id;
      } else {
        const addr = `${Math.floor(Math.random() * 9000) + 1000} Industrial Blvd\n${cities[Math.floor(Math.random() * cities.length)]}`;
        const result = db.prepare('INSERT INTO customers (name, contact, email, phone, address, supplier_number, payment_terms) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          custName, 'Primary Contact', `billing@${custName.toLowerCase().replace(/\s+/g, '')}.com`, '(555) 555-' + String(Math.floor(Math.random() * 9000) + 1000), addr, 'SUP' + String(poCounter), 'Net 30'
        );
        customerId = result.lastInsertRowid;
      }

      // Create 3 projects per customer
      for (let p = 0; p < 3; p++) {
        const projType = projectTypes[Math.floor(Math.random() * projectTypes.length)];
        const projName = `${custName.split(' ')[0]} ${projType}`;
        const existingProj = db.prepare('SELECT id FROM projects WHERE name = ? AND customer_id = ?').get(projName, customerId);

        if (!existingProj) {
          poCounter++;
          const poAmount = Math.floor(Math.random() * 50000) + 10000;
          const result = db.prepare('INSERT INTO projects (customer_id, name, po_number, po_amount, location, status) VALUES (?, ?, ?, ?, ?, ?)').run(
            customerId, projName, 'PO-' + poCounter, poAmount, cities[Math.floor(Math.random() * cities.length)].split(',')[0], 'active'
          );
          projectIds.push(result.lastInsertRowid);

          // Assign 2 random engineers to each project
          const assignedEngineers = [...engineerIds].sort(() => Math.random() - 0.5).slice(0, 2);
          for (const engId of assignedEngineers) {
            const payRate = Math.floor(Math.random() * 30) + 40; // $40-70/hr
            const billRate = payRate + Math.floor(Math.random() * 40) + 30; // pay + $30-70
            db.prepare('INSERT OR IGNORE INTO engineer_projects (user_id, project_id, pay_rate, bill_rate) VALUES (?, ?, ?, ?)').run(engId, result.lastInsertRowid, payRate, billRate);
          }
        } else {
          projectIds.push(existingProj.id);
        }
      }
    }

    // Create timesheets for past 12 weeks
    const today = new Date();
    let timesheetCount = 0;

    for (let weeksAgo = 1; weeksAgo <= 12; weeksAgo++) {
      const weekEnd = new Date(today);
      weekEnd.setDate(today.getDate() - (today.getDay()) - (weeksAgo * 7));
      const weekEndStr = weekEnd.toISOString().split('T')[0];

      const projectsThisWeek = [...projectIds].sort(() => Math.random() - 0.5).slice(0, 5);

      for (const projId of projectsThisWeek) {
        const assignment = db.prepare('SELECT user_id FROM engineer_projects WHERE project_id = ? LIMIT 1').get(projId);
        if (!assignment) continue;

        const existingTs = db.prepare('SELECT id FROM timesheets WHERE project_id = ? AND week_ending = ? AND user_id = ?').get(projId, weekEndStr, assignment.user_id);
        if (existingTs) continue;

        const tsResult = db.prepare('INSERT INTO timesheets (user_id, project_id, week_ending, status, submitted_at, approved_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)').run(
          assignment.user_id, projId, weekEndStr, 'approved'
        );
        const tsId = tsResult.lastInsertRowid;
        timesheetCount++;

        for (let d = 6; d >= 0; d--) {
          const entryDate = new Date(weekEnd);
          entryDate.setDate(weekEnd.getDate() - d);
          const entryDateStr = entryDate.toISOString().split('T')[0];
          const dayOfWeek = entryDate.getDay();

          let hours = 0, startTime = null, endTime = null;
          if (dayOfWeek >= 1 && dayOfWeek <= 5) {
            hours = Math.floor(Math.random() * 4) + 6;
            startTime = '07:00';
            endTime = (7 + hours < 10 ? '0' : '') + (7 + hours) + ':00';
          }

          db.prepare('INSERT INTO timesheet_entries (timesheet_id, entry_date, start_time, end_time, hours, description, shift) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            tsId, entryDateStr, startTime, endTime, hours, hours > 0 ? 'System maintenance and support' : null, 1
          );
        }
      }
    }

    // Create 60 invoices directly
    let invoiceCount = 0;
    const maxInvNum = db.prepare('SELECT MAX(CAST(invoice_number AS INTEGER)) as m FROM invoices').get();
    let nextInvNum = (maxInvNum?.m || 999) + 1;

    for (let i = 0; i < 60; i++) {
      const projId = projectIds[i % projectIds.length];
      const weeksAgo = Math.floor(i / 2) + 1;

      const periodEnd = new Date(today);
      periodEnd.setDate(today.getDate() - (weeksAgo * 14));
      const periodEndStr = periodEnd.toISOString().split('T')[0];

      const periodStart = new Date(periodEnd);
      periodStart.setDate(periodEnd.getDate() - 13);
      const periodStartStr = periodStart.toISOString().split('T')[0];

      const totalHours = Math.floor(Math.random() * 60) + 20;
      const billRate = Math.floor(Math.random() * 50) + 75;
      const totalAmount = totalHours * billRate;

      db.prepare('INSERT INTO invoices (project_id, invoice_number, period_start, period_end, total_hours, total_amount, status, amount_paid) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        projId, String(nextInvNum), periodStartStr, periodEndStr, totalHours, totalAmount, 'unpaid', 0
      );
      nextInvNum++;
      invoiceCount++;
    }

    res.json({ success: true, message: `Created demo data: ${engineerIds.length} engineers, ${projectIds.length} projects, ${timesheetCount} timesheets, ${invoiceCount} invoices` });
  } catch (err) {
    console.error('Seed error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── eSUPPLIER CONNECT AUTOMATION (local only) ────────────────────────────────

const credentialStore = require('./credential-store');
let submitToESupplier;
try {
  submitToESupplier = require('./esupplier-automation').submitToESupplier;
} catch (e) {
  // Playwright not available in production - CLI tool used instead
}

let activeESupplierBrowser = null;

app.get('/api/esupplier/has-credentials', auth, adminOnly, (req, res) => {
  res.json({ hasCredentials: credentialStore.hasCredentials() });
});

app.post('/api/esupplier/save-credentials', auth, adminOnly, (req, res) => {
  const { username, password, passphrase } = req.body;
  if (!username || !password || !passphrase) {
    return res.status(400).json({ error: 'Username, password, and passphrase are required' });
  }
  try {
    credentialStore.saveCredentials({ username, password }, passphrase);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save credentials: ' + err.message });
  }
});

app.post('/api/esupplier/submit-invoice/:id', auth, adminOnly, async (req, res) => {
  if (!submitToESupplier) return res.status(501).json({ error: 'eSupplier automation not available on this server. Use the CLI tool locally: node esupplier-cli.js' });
  const { passphrase } = req.body;
  if (!passphrase) return res.status(400).json({ error: 'Passphrase required to decrypt credentials' });

  const db = getDb();
  const invoice = db.prepare(`
    SELECT i.*, p.name as project_name, p.po_number, p.project_type, p.billing_method,
           p.total_cost,
           c.name as customer_name, c.supplier_number,
           c.ap_email, c.email as customer_email
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    WHERE i.id = ?
  `).get(req.params.id);

  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  let credentials;
  try {
    credentials = credentialStore.loadCredentials(passphrase);
    if (!credentials) return res.status(400).json({ error: 'No credentials stored. Please configure eSupplier credentials first.' });
  } catch (err) {
    return res.status(401).json({ error: 'Invalid passphrase' });
  }

  // Determine qty and unit price based on project type
  let qtyShipped, unitPrice;
  if (invoice.project_type === 'fixed_price') {
    qtyShipped = 1;
    unitPrice = invoice.total_amount;
  } else {
    qtyShipped = invoice.total_hours;
    // Calculate effective rate from hours
    unitPrice = invoice.total_hours > 0 ? (invoice.total_amount / invoice.total_hours) : 0;
  }

  // Format invoice date as mm/dd/yyyy
  const invDate = new Date(invoice.period_end);
  const invoiceDate = `${String(invDate.getMonth() + 1).padStart(2, '0')}/${String(invDate.getDate()).padStart(2, '0')}/${invDate.getFullYear()}`;

  // Generate PDF for attachment
  const pdfDir = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'invoices');
  if (!require('fs').existsSync(pdfDir)) require('fs').mkdirSync(pdfDir, { recursive: true });
  const pdfFilename = `PO ${invoice.po_number || 'N-A'} - ${invoice.project_name} - Invoice ${invoice.invoice_number}.pdf`;
  const pdfPath = path.join(pdfDir, pdfFilename.replace(/[<>:"/\\|?*]/g, '_'));

  // Generate PDF using existing puppeteer logic
  try {
    await generateInvoicePdf(invoice.id, pdfPath);
  } catch (err) {
    return res.status(500).json({ error: 'Failed to generate PDF: ' + err.message });
  }

  const invoiceData = {
    supplierNumber: invoice.supplier_number || '38850',
    invoiceNumber: invoice.invoice_number,
    email: 'jbsornig@utechconsulting.net',
    invoiceDate,
    poNumber: invoice.po_number,
    poLineItemNumber: '00001',
    qtyShipped: Math.round(qtyShipped * 1000) / 1000,
    unitPrice: Math.round(unitPrice * 100) / 100,
  };

  // Close any existing browser
  if (activeESupplierBrowser) {
    try { await activeESupplierBrowser.close(); } catch (e) {}
    activeESupplierBrowser = null;
  }

  // Return immediately, run automation in background
  res.json({ success: true, message: 'Automation started. A browser window will open on your machine.' });

  try {
    const result = await submitToESupplier({
      credentials,
      invoiceData,
      pdfPath,
      onStatus: (msg) => console.log(msg),
    });
    if (result.browser) activeESupplierBrowser = result.browser;
  } catch (err) {
    console.error('eSupplier automation failed:', err);
  }
});

// Helper: generate invoice PDF to a file
async function generateInvoicePdf(invoiceId, outputPath) {
  const db = getDb();
  const invoice = db.prepare(`
    SELECT i.*, p.name as project_name, p.description as project_description, p.po_number, p.location,
           p.include_timesheets, p.billing_method, p.show_invoice_period,
           c.name as customer_name, c.address as customer_address, c.supplier_number, c.payment_terms,
           c.ap_email, c.email as customer_email, c.currency_symbol,
           cc.name as contact_name, cc.email as contact_email
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = p.customer_id
    LEFT JOIN customer_contacts cc ON p.contact_id = cc.id
    WHERE i.id = ?
  `).get(invoiceId);

  if (!invoice) throw new Error('Invoice not found');

  const settings = {};
  const rows = db.prepare("SELECT key, value FROM settings").all();
  for (const row of rows) settings[row.key] = row.value;

  const timesheets = db.prepare(`
    SELECT DISTINCT ts.*, u.name as engineer_name, u.engineer_id, ep.bill_rate, ep.monthly_bill, ep.monthly_pay, p.project_type
    FROM timesheets ts
    JOIN users u ON u.id = ts.user_id
    JOIN projects p ON p.id = ts.project_id
    LEFT JOIN engineer_projects ep ON ep.user_id = ts.user_id AND ep.project_id = ts.project_id
    LEFT JOIN timesheet_entries te ON te.timesheet_id = ts.id
    WHERE ts.project_id = ? AND ts.status = 'approved'
    AND (te.invoice_id = ? OR (p.project_type = 'fixed_price' AND ts.invoice_id = ?))
    ORDER BY u.name, ts.week_ending
  `).all(invoice.project_id, invoiceId, invoiceId);

  const formatCurrency = (amt) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amt || 0);
  const formatDate = (d) => d ? new Date(d).toLocaleDateString('en-US') : '';

  const lineItems = [];
  const isFixedMonthly = timesheets.length > 0 && timesheets[0].project_type === 'fixed_monthly';

  if (isFixedMonthly) {
    const engineers = [...new Set(timesheets.map(ts => ts.engineer_name))];
    for (const eng of engineers) {
      const engTs = timesheets.filter(ts => ts.engineer_name === eng);
      const monthlyBill = engTs[0]?.monthly_bill || 0;
      lineItems.push({ description: `${eng} - Monthly Rate`, hours: '', rate: '', amount: formatCurrency(monthlyBill) });
    }
  } else {
    const engineers = [...new Set(timesheets.map(ts => ts.engineer_name))];
    for (const eng of engineers) {
      const engTs = timesheets.filter(ts => ts.engineer_name === eng);
      const billRate = engTs[0]?.bill_rate || 0;
      const totalHrs = engTs.reduce((sum, ts) => sum + (ts.total_hours || 0), 0);
      lineItems.push({ description: `${eng}`, hours: totalHrs.toFixed(2), rate: formatCurrency(billRate), amount: formatCurrency(totalHrs * billRate) });
    }
  }

  const invoiceHtml = `
    <div style="font-family: Arial, sans-serif; max-width: 800px; margin: 0 auto; padding: 20px;">
      <div style="display: flex; justify-content: space-between; margin-bottom: 30px;">
        <div><h2 style="margin:0;">${settings.company_name || 'UTech Consulting'}</h2><p style="margin:5px 0; font-size:12px;">${settings.company_address || ''}</p></div>
        <div style="text-align: right;"><h1 style="margin:0; color:#1e40af;">INVOICE</h1><p style="margin:5px 0;">Invoice #: ${invoice.invoice_number}</p><p style="margin:5px 0;">Date: ${formatDate(invoice.period_end)}</p></div>
      </div>
      <div style="display: flex; justify-content: space-between; margin-bottom: 20px;">
        <div><strong>Bill To:</strong><br/>${invoice.customer_name}<br/>${invoice.customer_address || ''}</div>
        <div style="text-align: right;"><strong>PO Number:</strong> ${invoice.po_number || 'N/A'}<br/><strong>Project:</strong> ${invoice.project_name}${invoice.show_invoice_period !== 0 ? `<br/><strong>Period:</strong> ${formatDate(invoice.period_start)} - ${formatDate(invoice.period_end)}` : ''}</div>
      </div>
      <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
        <thead><tr style="background: #1e40af; color: white;"><th style="padding: 8px; text-align: left;">Description</th><th style="padding: 8px; text-align: right;">Hours</th><th style="padding: 8px; text-align: right;">Rate</th><th style="padding: 8px; text-align: right;">Amount</th></tr></thead>
        <tbody>${lineItems.map(li => `<tr style="border-bottom: 1px solid #e2e8f0;"><td style="padding: 8px;">${li.description}</td><td style="padding: 8px; text-align: right;">${li.hours}</td><td style="padding: 8px; text-align: right;">${li.rate}</td><td style="padding: 8px; text-align: right;">${li.amount}</td></tr>`).join('')}</tbody>
      </table>
      <div style="text-align: right; font-size: 18px; font-weight: bold;">Total: ${formatCurrency(invoice.total_amount)}</div>
      ${vendorBilling.renderPrintNotesHtml(invoice.print_notes)}
      <div style="margin-top: 30px; font-size: 12px; color: #666;">Payment Terms: ${invoice.payment_terms || 'Net 30'}</div>
    </div>
  `;

  const pdfHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>@page { margin: 0.25in; size: letter; } body { margin: 0; padding: 0; }</style></head><body>${invoiceHtml}</body></html>`;

  const fs = require('fs');
  let browserOptions;
  const possiblePaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    process.env.LOCALAPPDATA + '\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  const chromePath = possiblePaths.find(p => fs.existsSync(p));
  if (!chromePath) throw new Error('No compatible browser found for PDF generation');

  browserOptions = { executablePath: chromePath, headless: 'new', args: ['--no-sandbox'] };
  const browser = await puppeteer.launch(browserOptions);
  const page = await browser.newPage();
  await page.setContent(pdfHtml, { waitUntil: 'networkidle0' });
  const pdfBuffer = await page.pdf({ format: 'Letter', printBackground: true, margin: { top: '0.25in', right: '0.25in', bottom: '0.25in', left: '0.25in' } });
  await browser.close();

  fs.writeFileSync(outputPath, pdfBuffer);
  return outputPath;
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', uptime: process.uptime() });
});

// Catch-all: serve React app for any non-API routes in production
if (process.env.NODE_ENV === 'production') {
  app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '../client/build', 'index.html'));
  });
}

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`✅ Server running on port ${PORT}`);

  const RENDER_URL = process.env.RENDER_EXTERNAL_URL;
  if (RENDER_URL) {
    const KEEP_ALIVE_INTERVAL = 10 * 60 * 1000;
    setInterval(() => {
      const http = require(RENDER_URL.startsWith('https') ? 'https' : 'http');
      http.get(`${RENDER_URL}/api/health`, () => {}).on('error', () => {});
    }, KEEP_ALIVE_INTERVAL);
    console.log('✅ Keep-alive ping enabled (every 10 min)');
  }
});
