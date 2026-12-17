import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch } from '../api';
import Modal from '../components/Modal';
import PoLineUnitsPanel, { useMyPoLines } from '../components/PoLineUnitsPanel';
import { getLineUnitsError, buildPoLinesRequest, getWholeMonth } from '../po-line-units';
import { canSubmitAsOwner, getProxySubmittableDrafts, submitDrafts } from '../proxy-submit';
import { getLocalToday, toLocalDateStr } from '../local-date';
import { getStartsLabel, formatAvailableFrom } from '../project-availability';
import { canReturnToEngineer, getReturnConfirmMessage, formatReturnedNote } from '../timesheet-return';


const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function getNextSunday() {
  const d = new Date();
  const day = d.getDay();
  if (day === 0) return toLocalDateStr(d);
  d.setDate(d.getDate() + (7 - day));
  return toLocalDateStr(d);
}

function snapToSunday(dateStr) {
  if (!dateStr) return getNextSunday();
  const d = new Date(dateStr + 'T00:00:00');
  const day = d.getDay();
  if (day === 0) return dateStr;
  d.setDate(d.getDate() + (7 - day));
  return toLocalDateStr(d);
}

function formatDate(dateStr) {
  return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatShortDate(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function getDayName(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  return DAYS[d.getDay()];
}

// Parse time input and default to AM for hours 1-11, PM for 12
function parseTimeInput(value) {
  if (!value) return '';

  // Already in HH:MM format
  if (/^\d{2}:\d{2}$/.test(value)) return value;

  // Remove any non-digits except colon
  let cleaned = value.replace(/[^\d:]/g, '');

  // Handle formats like "7", "07", "730", "0730", "7:30"
  let hours, minutes;

  if (cleaned.includes(':')) {
    [hours, minutes] = cleaned.split(':').map(Number);
  } else if (cleaned.length <= 2) {
    // Just hours: "7" or "07"
    hours = parseInt(cleaned, 10);
    minutes = 0;
  } else if (cleaned.length === 3) {
    // "730" -> 7:30
    hours = parseInt(cleaned[0], 10);
    minutes = parseInt(cleaned.slice(1), 10);
  } else if (cleaned.length === 4) {
    // "0730" -> 07:30
    hours = parseInt(cleaned.slice(0, 2), 10);
    minutes = parseInt(cleaned.slice(2), 10);
  } else {
    return value; // Return as-is if we can't parse
  }

  // Validate
  if (isNaN(hours) || isNaN(minutes) || hours > 23 || minutes > 59) {
    return value;
  }

  // For hours 1-11 entered without leading zero, assume AM (already correct in 24h)
  // For hour 12 entered alone, assume PM (noon) = 12:00 (already correct)
  // Hours 13-23 are already PM in 24h format

  // Format as HH:MM
  return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
}

// Print view component for timesheet (matches invoice DailyTimeReport format)
function TimesheetPrintView({ ts, entries, settings }) {
  const dayNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  // Create entries map by date
  const entriesByDate = {};
  entries.forEach(e => {
    if (e.entry_date) entriesByDate[e.entry_date] = e;
  });

  // Get week dates (Monday through Sunday)
  const getWeekDates = () => {
    if (!ts.week_ending) return [];
    const weekEnd = new Date(ts.week_ending + 'T00:00:00');
    const dates = [];
    for (let i = -6; i <= 0; i++) {
      const d = new Date(weekEnd);
      d.setDate(weekEnd.getDate() + i);
      dates.push(d.toISOString().split('T')[0]);
    }
    return dates;
  };

  const allWeekDates = getWeekDates();

  // Filter to only dates within the billing month (based on Monday/first day of the week)
  const mondayDate = allWeekDates.length > 0 ? new Date(allWeekDates[0] + 'T00:00:00') : null;
  const printMonth = mondayDate ? mondayDate.getMonth() : 0;
  const printYear = mondayDate ? mondayDate.getFullYear() : 0;
  const weekDates = allWeekDates.filter(date => {
    const d = new Date(date + 'T00:00:00');
    return d.getMonth() === printMonth && d.getFullYear() === printYear;
  });

  const weekEnding = ts.week_ending
    ? new Date(ts.week_ending + 'T00:00:00').toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric' })
    : '';

  // Calculate totals
  let totalST = 0;
  weekDates.forEach(date => {
    const entry = entriesByDate[date];
    if (entry && entry.hours) totalST += entry.hours;
  });
  const grandTotal = totalST;
  const isFixedMonthly = ts.project_type === 'fixed_monthly';
  const rate = isFixedMonthly ? 0 : (ts.pay_rate || 0);
  const laborSubtotal = isFixedMonthly ? (ts.monthly_pay || 0) : (grandTotal * rate);

  // Styles - ultra compact to fit on one page even on mobile
  const cellStyle = { border: '1px solid #000', padding: '1px 2px', fontSize: '6pt', height: '14px', verticalAlign: 'middle' };
  const headerCell = { ...cellStyle, fontWeight: 'bold', background: '#f5f5f5', textAlign: 'center', height: '12px' };
  const centerCell = { ...cellStyle, textAlign: 'center' };
  const rightCell = { ...cellStyle, textAlign: 'right' };
  const descRowStyle = { border: '1px solid #000', padding: '1px 2px', fontSize: '6pt', height: '45px', verticalAlign: 'top' };

  const formatTime = (time) => {
    if (!time) return '';
    const [h, m] = time.split(':');
    const hour = parseInt(h);
    const ampm = hour >= 12 ? 'PM' : 'AM';
    const hour12 = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
    return `${hour12}:${m} ${ampm}`;
  };

  return (
    <div className="daily-time-report" style={{ fontFamily: 'Arial, sans-serif', fontSize: '6pt', padding: 0, width: '100%' }}>
      {/* Header Section - ultra compact */}
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '1px', width: '100%' }}>
        {/* Left: Logo and Company Info */}
        <div style={{ flex: '0 0 auto', width: '160px', paddingRight: '5px' }}>
          {settings?.company_logo && (
            <img src={settings.company_logo} alt="Logo" style={{ maxWidth: '80px', maxHeight: '30px', marginBottom: '1px', display: 'block' }} />
          )}
          <div style={{ fontWeight: 'bold', fontStyle: 'italic', fontSize: '7pt' }}>
            {settings?.company_name || 'Company Name'}
          </div>
          <div style={{ fontSize: '5pt' }}>Service at: <strong>{ts.customer_name}</strong></div>
          <div style={{ fontSize: '5pt' }}>Location: {ts.location || ''}</div>
        </div>
        {/* Center: Title and Rate Info */}
        <div style={{ flex: '0 0 auto', width: '160px', textAlign: 'center', padding: '0 5px' }}>
          <div style={{ fontWeight: 'bold', fontSize: '9pt', marginBottom: '1px' }}>Daily Time Report</div>
          <div style={{ fontSize: '5pt', lineHeight: '1.2' }}>
            Mon shift 1 - Sun shift 3<br/>
            {isFixedMonthly ? 'Fixed Monthly' : `$${rate.toFixed(2)}/hr`} | ST = All | OT/PT = N/A
          </div>
        </div>
        {/* Right: Timesheet Info - compact */}
        <div style={{ flex: '0 0 auto', width: '180px', fontSize: '5pt', lineHeight: '1.1' }}>
          <div><span style={{ display: 'inline-block', width: '55px', textAlign: 'right', paddingRight: '2px' }}>Week Ending:</span><strong>{weekEnding}</strong></div>
          <div><span style={{ display: 'inline-block', width: '55px', textAlign: 'right', paddingRight: '2px' }}>Engineer:</span>{ts.engineer_name}</div>
          <div><span style={{ display: 'inline-block', width: '55px', textAlign: 'right', paddingRight: '2px' }}>Engineer ID:</span>{ts.eng_id || ''}</div>
          <div><span style={{ display: 'inline-block', width: '55px', textAlign: 'right', paddingRight: '2px' }}>Work Order #:</span>{ts.po_number || ''}</div>
          <div><span style={{ display: 'inline-block', width: '55px', textAlign: 'right', paddingRight: '2px' }}>Project:</span>{ts.project_name}</div>
        </div>
      </div>

      {/* Daily Entries Table */}
      <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '4px' }}>
        <thead>
          <tr>
            <th style={{ ...headerCell, width: '55px' }}>Date</th>
            <th style={{ ...headerCell, width: '50px' }}>Travel To</th>
            <th style={{ ...headerCell, width: '55px' }}>Travel From</th>
            <th style={{ ...headerCell, width: '30px' }}>Shift</th>
            <th style={{ ...headerCell, width: '40px' }}>On Call</th>
            <th style={{ ...headerCell, width: '50px' }}>Start Time</th>
            <th style={{ ...headerCell, width: '50px' }}>End Time</th>
            <th style={{ ...headerCell, width: '28px' }}>ST</th>
            <th style={{ ...headerCell, width: '28px' }}>OT</th>
            <th style={{ ...headerCell, width: '28px' }}>PT</th>
            <th style={{ ...headerCell, width: '28px' }}>STT</th>
            <th style={{ ...headerCell, width: '28px' }}>OTT</th>
            <th style={{ ...headerCell, width: '35px' }}>Total</th>
          </tr>
        </thead>
        <tbody>
          {weekDates.map((date) => {
            const entry = entriesByDate[date] || {};
            const dateObj = new Date(date + 'T00:00:00');
            const formattedDate = `${dateObj.getMonth() + 1}/${dateObj.getDate()}/${dateObj.getFullYear()}`;
            const dayName = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dateObj.getDay()];
            const hours = entry.hours || 0;
            const st = hours > 0 ? hours.toFixed(2) : '0.00';

            return (
              <React.Fragment key={date}>
                {/* Time Row */}
                <tr>
                  <td style={{ ...centerCell, whiteSpace: 'nowrap' }}>{formattedDate} {dayName}</td>
                  <td style={centerCell}>{ts.location || ''}</td>
                  <td style={centerCell}></td>
                  <td style={centerCell}>{entry.shift || '1'}</td>
                  <td style={centerCell}></td>
                  <td style={centerCell}>{formatTime(entry.start_time)}</td>
                  <td style={centerCell}>{formatTime(entry.end_time)}</td>
                  <td style={centerCell}>{hours > 0 ? st : '0.00'}</td>
                  <td style={centerCell}>0.00</td>
                  <td style={centerCell}>0.00</td>
                  <td style={centerCell}>0.00</td>
                  <td style={centerCell}>0.00</td>
                  <td style={{ ...centerCell, fontWeight: 'bold' }}>{hours > 0 ? st : '0.00'}</td>
                </tr>
                {/* Description Row */}
                <tr>
                  <td style={descRowStyle}><strong>Detailed Description of Work:</strong></td>
                  <td colSpan={12} style={descRowStyle}>{entry.description || ''}</td>
                </tr>
              </React.Fragment>
            );
          })}
          {/* Weekly Totals Row */}
          <tr style={{ background: '#f5f5f5' }}>
            <td colSpan={7} style={{ ...cellStyle, fontWeight: 'bold' }}>Weekly Totals:</td>
            <td style={{ ...centerCell, fontWeight: 'bold' }}>{totalST.toFixed(2)}</td>
            <td style={{ ...centerCell, fontWeight: 'bold' }}>0.00</td>
            <td style={{ ...centerCell, fontWeight: 'bold' }}>0.00</td>
            <td style={{ ...centerCell, fontWeight: 'bold' }}>0.00</td>
            <td style={{ ...centerCell, fontWeight: 'bold' }}>0.00</td>
            <td style={{ ...centerCell, fontWeight: 'bold' }}>{grandTotal.toFixed(2)}</td>
          </tr>
        </tbody>
      </table>

      {/* Bottom Section: Signatures and Pay Totals - ultra compact */}
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '5pt', lineHeight: '1.1', marginTop: '2px' }}>
        {/* Left: Signatures */}
        <div style={{ width: '48%', paddingRight: '5px' }}>
          <div style={{ marginBottom: '2px' }}>
            <div style={{ borderBottom: '1px solid #000', height: '10px', marginBottom: '1px' }}></div>
            <div>Certified by: <span style={{ marginLeft: '20px' }}>Date: _______</span></div>
            <div style={{ fontSize: '4pt' }}>{settings?.company_name || 'Company'} Site Lead</div>
          </div>
          <div>
            <div style={{ borderBottom: '1px solid #000', height: '10px', marginBottom: '1px' }}></div>
            <div>Approved by: <span style={{ marginLeft: '20px' }}>Date: _______</span></div>
            <div style={{ fontSize: '4pt' }}>Customer Representative</div>
          </div>
        </div>
        {/* Right: Expenses/Pay Summary - compact */}
        <div style={{ width: '50%', border: '1px solid #000' }}>
          <div style={{ background: '#f5f5f5', textAlign: 'center', fontWeight: 'bold', borderBottom: '1px solid #000', padding: '0px 1px', fontSize: '5pt' }}>Expenses</div>
          <div style={{ display: 'flex', padding: '0px 2px', fontSize: '5pt' }}>
            <span>Air: $0 | Car: $0 | Meals: $0 | Parking: $0 | Misc: $0</span>
          </div>
          <div style={{ textAlign: 'right', padding: '0px 2px', fontSize: '5pt' }}><strong>Exp Subtotal:</strong> $0.00</div>
          <div style={{ textAlign: 'right', padding: '0px 2px', fontSize: '5pt' }}>
            {isFixedMonthly ? `Fixed Monthly | Hours: ${grandTotal.toFixed(2)}` : `Rate: $${rate.toFixed(2)}/hr | Hours: ${grandTotal.toFixed(2)}`}
          </div>
          <div style={{ textAlign: 'right', padding: '1px 2px', fontWeight: 'bold', fontSize: '6pt' }}>Total: ${laborSubtotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}</div>
        </div>
      </div>
    </div>
  );
}

export default function Timesheets() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [timesheets, setTimesheets] = useState([]);
  const [overBudgetProjects, setOverBudgetProjects] = useState([]);
  const [projects, setProjects] = useState([]);
  const [engineers, setEngineers] = useState([]);
  const [settings, setSettings] = useState({});
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState('list');
  const [selectedTimesheet, setSelectedTimesheet] = useState(null);
  const [entries, setEntries] = useState([]);
  const [originalEntries, setOriginalEntries] = useState([]);
  const [modal, setModal] = useState(null);
  const [newForm, setNewForm] = useState({ project_id: '', week_ending: getNextSunday(), period_start: '', period_end: '', percentage: '', monthly_hours: '', ot_hours: '', description: '', units: '' });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [filterFromDashboard] = useState(() => {
    const saved = localStorage.getItem('timesheetFilter');
    if (saved) localStorage.removeItem('timesheetFilter');
    return saved || null;
  });
  const [filter, setFilter] = useState(() => {
    if (filterFromDashboard) return { status: filterFromDashboard, project_id: '', user_id: '' };
    return { status: '', project_id: '', user_id: '' };
  });
  const [projectStatusFilter, setProjectStatusFilter] = useState('active');
  const [dateFilter, setDateFilter] = useState(filterFromDashboard ? 'all' : 'current'); // 'all', 'current', or 'YYYY-MM'
  const [sortColumn, setSortColumn] = useState('period');
  const [sortDirection, setSortDirection] = useState('desc');
  const [monthConfirmed, setMonthConfirmed] = useState(null);
  const [confirmingMonth, setConfirmingMonth] = useState(false);
  const [actingAs, setActingAs] = useState(null);
  const [actingAsProjects, setActingAsProjects] = useState([]);
  const [submittingAll, setSubmittingAll] = useState(false);

  // Generate month options for date filter (current month + past 12 months)
  const getMonthOptions = () => {
    const options = [];
    const now = new Date();
    for (let i = 0; i < 13; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      options.push({ value, label });
    }
    return options;
  };
  const monthOptions = getMonthOptions();

  // Handle column header click for sorting
  const handleSort = (column) => {
    if (sortColumn === column) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortColumn(column);
      setSortDirection('asc');
    }
  };

  // Build a set of project IDs matching the project status filter
  const projectStatusSet = projectStatusFilter
    ? new Set(projects.filter(p => p.status === projectStatusFilter).map(p => p.id))
    : null;

  // Filter timesheets by project status and date range
  const filteredByDate = timesheets.filter(ts => {
    if (projectStatusSet && !projectStatusSet.has(ts.project_id)) return false;
    if (dateFilter === 'all') return true;

    let filterMonth, filterYear;
    if (dateFilter === 'current') {
      const now = new Date();
      filterMonth = now.getMonth() + 1;
      filterYear = now.getFullYear();
    } else {
      const [y, m] = dateFilter.split('-');
      filterYear = parseInt(y);
      filterMonth = parseInt(m);
    }

    // Month boundaries
    const monthStart = new Date(filterYear, filterMonth - 1, 1);
    const monthEnd = new Date(filterYear, filterMonth, 0); // Last day of month

    // For weekly timesheets (week_ending is a Sunday), calculate the full week range
    // The week covers 6 days before week_ending through week_ending
    if (ts.week_ending && !ts.period_start) {
      const weekEnd = new Date(ts.week_ending + 'T00:00:00');
      const weekStart = new Date(weekEnd);
      weekStart.setDate(weekStart.getDate() - 6); // Monday of that week

      // Check if any day in the week falls within the selected month
      return weekStart <= monthEnd && weekEnd >= monthStart;
    }

    // For fixed price or monthly timesheets, use period_start/end
    const startDate = ts.period_start || ts.week_ending;
    const endDate = ts.period_end || ts.week_ending;
    if (!startDate) return true;

    const start = new Date(startDate + 'T00:00:00');
    const end = new Date(endDate + 'T00:00:00');

    // Check if timesheet overlaps with the selected month
    return start <= monthEnd && end >= monthStart;
  });

  // Sort timesheets based on current sort settings
  const sortedTimesheets = [...filteredByDate].sort((a, b) => {
    let aVal, bVal;
    switch (sortColumn) {
      case 'period':
        aVal = a.period_start || a.week_ending || '';
        bVal = b.period_start || b.week_ending || '';
        break;
      case 'engineer':
        aVal = (a.engineer_name || '').toLowerCase();
        bVal = (b.engineer_name || '').toLowerCase();
        break;
      case 'project':
        aVal = (a.project_name || '').toLowerCase();
        bVal = (b.project_name || '').toLowerCase();
        break;
      case 'status':
        const statusOrder = { draft: 1, submitted: 2, approved: 3 };
        aVal = statusOrder[a.status] || 0;
        bVal = statusOrder[b.status] || 0;
        break;
      default:
        aVal = '';
        bVal = '';
    }
    // Primary sort
    if (aVal < bVal) return sortDirection === 'asc' ? -1 : 1;
    if (aVal > bVal) return sortDirection === 'asc' ? 1 : -1;
    // Secondary sort by period (descending) when primary values are equal
    const aPeriod = a.period_start || a.week_ending || '';
    const bPeriod = b.period_start || b.week_ending || '';
    if (aPeriod < bPeriod) return 1;
    if (aPeriod > bPeriod) return -1;
    return 0;
  });

  // Quick Fill state
  const [quickFill, setQuickFill] = useState({
    start_time: '',
    end_time: '',
    lunch_break: '',
    description: '',
    days: { Sun: false, Mon: false, Tue: false, Wed: false, Thu: false, Fri: false, Sat: false }
  });

  // Check if entries have been modified
  const hasUnsavedChanges = useCallback(() => {
    if (viewMode !== 'edit' || !selectedTimesheet) {
      return false;
    }
    if (selectedTimesheet.status === 'approved' && !isAdmin) {
      return false;
    }
    return JSON.stringify(entries) !== JSON.stringify(originalEntries);
  }, [viewMode, selectedTimesheet, entries, originalEntries]);

  // Warn on browser close/refresh if there are unsaved changes
  useEffect(() => {
    const handleBeforeUnload = (e) => {
      if (hasUnsavedChanges()) {
        e.preventDefault();
        e.returnValue = '';
        return '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedChanges]);

  const loadTimesheets = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (filter.status) params.append('status', filter.status);
      if (filter.project_id) params.append('project_id', filter.project_id);
      if (filter.user_id) params.append('user_id', filter.user_id);
      if (dateFilter && dateFilter !== 'all') {
        let filterMonth, filterYear;
        if (dateFilter === 'current') {
          const now = new Date();
          filterMonth = now.getMonth() + 1;
          filterYear = now.getFullYear();
        } else {
          const [y, m] = dateFilter.split('-');
          filterYear = parseInt(y);
          filterMonth = parseInt(m);
        }
        const pStart = `${filterYear}-${String(filterMonth).padStart(2, '0')}-01`;
        const lastDay = new Date(filterYear, filterMonth, 0).getDate();
        const pEnd = `${filterYear}-${String(filterMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        params.append('period_start', pStart);
        params.append('period_end', pEnd);
      }
      const queryString = params.toString();
      const data = await apiFetch(`/timesheets${queryString ? '?' + queryString : ''}`);
      setTimesheets(data);
    } catch (e) {
      setError(e.message);
    }
  }, [filter, dateFilter]);

  useEffect(() => {
    const loadData = async () => {
      try {
        const promises = [
          apiFetch('/projects'),
          apiFetch('/settings/print'),
        ];
        if (isAdmin) {
          promises.push(apiFetch('/users'), apiFetch('/settings'), apiFetch('/projects/over-budget'));
        }
        const results = await Promise.all(promises);
        setProjects(results[0]);
        setSettings(isAdmin ? results[3] : results[1]);
        if (isAdmin) {
          setEngineers(results[2].filter((u) => u.role === 'engineer' && u.active !== 0));
          setOverBudgetProjects(results[4] || []);
        }
      } catch (e) {
        setError(e.message);
      } finally {
        setLoading(false);
      }
    };
    loadData();
  }, [isAdmin]);

  useEffect(() => {
    if (!loading) {
      loadTimesheets();
    }
  }, [filter, loading, loadTimesheets]);

  // Month confirmation for engineers
  const getSelectedMonth = () => {
    if (dateFilter && dateFilter !== 'all' && dateFilter !== 'current') {
      return dateFilter;
    }
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  };

  const selectedMonthLabel = (() => {
    const m = getSelectedMonth();
    const [y, mo] = m.split('-');
    return new Date(parseInt(y), parseInt(mo) - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  })();

  const loadMonthConfirmation = useCallback(async () => {
    if (isAdmin) return;
    try {
      const month = (dateFilter && dateFilter !== 'all' && dateFilter !== 'current')
        ? dateFilter
        : `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
      const data = await apiFetch(`/month-confirmation?month=${month}`);
      setMonthConfirmed(data);
    } catch (e) { /* ignore */ }
  }, [isAdmin, dateFilter]);

  useEffect(() => {
    if (!loading) loadMonthConfirmation();
  }, [loading, loadMonthConfirmation]);

  const handleConfirmMonth = async () => {
    setConfirmingMonth(true);
    try {
      await apiFetch('/month-confirmation', { method: 'POST', body: { month: getSelectedMonth() } });
      await loadMonthConfirmation();
    } catch (e) {
      setError(e.message);
    } finally {
      setConfirmingMonth(false);
    }
  };

  const handleUndoConfirmMonth = async () => {
    setConfirmingMonth(true);
    try {
      await apiFetch('/month-confirmation', { method: 'DELETE', body: { month: getSelectedMonth() } });
      await loadMonthConfirmation();
    } catch (e) {
      setError(e.message);
    } finally {
      setConfirmingMonth(false);
    }
  };

  const handleActAsChange = async (engineerId) => {
    if (!engineerId) {
      setActingAs(null);
      setActingAsProjects([]);
      return;
    }
    const eng = engineers.find(e => String(e.id) === String(engineerId));
    setActingAs(eng || null);
    try {
      const projs = await apiFetch(`/projects?for_user=${engineerId}`);
      setActingAsProjects(projs);
    } catch (e) {
      setError('Failed to load engineer projects: ' + e.message);
      setActingAsProjects([]);
    }
  };

  const proxyProjects = actingAs ? actingAsProjects : projects;
  const newFormProject = proxyProjects.find(p => String(p.id) === String(newForm.project_id));
  const newFormPoLines = useMyPoLines(
    newForm.project_id,
    actingAs ? actingAs.id : null,
    modal === 'new' && newFormProject?.project_type === 'piece_rate'
  );

  // Check if we should open the new timesheet modal (from Dashboard button)
  useEffect(() => {
    if (!loading && localStorage.getItem('openNewTimesheet') === 'true') {
      localStorage.removeItem('openNewTimesheet');
      const today = getLocalToday();
      setNewForm({ project_id: '', week_ending: getNextSunday(), period_start: today, period_end: today, percentage: '', units: '', line_units: {} });
      setError('');
      setModal('new');
    }
  }, [loading]);

  const openNew = () => {
    const today = getLocalToday();
    setNewForm({ project_id: '', week_ending: getNextSunday(), period_start: today, period_end: today, percentage: '', units: '', line_units: {} });
    setError('');
    setModal('new');
  };

  const handleCreateTimesheet = async (e) => {
    e.preventDefault();
    const selectedProject = proxyProjects.find(p => String(p.id) === String(newForm.project_id));
    const isFixedPrice = selectedProject?.project_type === 'fixed_price';
    const isPieceRate = selectedProject?.project_type === 'piece_rate';
    const isMonthlyInstallment = isFixedPrice && selectedProject?.billing_method === 'monthly_installment';
    const isMonthly = !isFixedPrice && !isPieceRate && selectedProject?.requires_daily_logs === 0;

    if (!newForm.project_id) {
      setError('Project is required');
      return;
    }

    if (isPieceRate && newFormPoLines.lines.length > 0) {
      if (!newForm.period_start || !newForm.period_end) {
        setError('Month is required');
        return;
      }
      const linesError = getLineUnitsError(newFormPoLines.lines, newForm.line_units || {});
      if (linesError) {
        setError(linesError);
        return;
      }
    } else if (isPieceRate) {
      if (!newForm.period_start || !newForm.period_end || !newForm.units) {
        setError('Month and number of units are required');
        return;
      }
      const units = parseFloat(newForm.units);
      if (isNaN(units) || units <= 0) {
        setError('Units must be a positive number');
        return;
      }
    } else if (isFixedPrice && isMonthlyInstallment) {
      if (!newForm.period_start || !newForm.period_end) {
        setError('Period start and end are required');
        return;
      }
    } else if (isFixedPrice) {
      if (!newForm.period_start || !newForm.period_end || !newForm.percentage) {
        setError('Period start, end, and percentage are required for fixed price projects');
        return;
      }
      const pct = parseInt(newForm.percentage);
      if (isNaN(pct) || pct < 1 || pct > 100) {
        setError('Percentage must be a whole number between 1 and 100');
        return;
      }
    } else if (isMonthly) {
      const hasOT = selectedProject?.overtime_type && selectedProject.overtime_type !== 'none';
      if (!newForm.period_start || !newForm.monthly_hours) {
        setError('Month and ' + (hasOT ? 'straight time hours are' : 'total hours are') + ' required');
        return;
      }
      const hours = parseFloat(newForm.monthly_hours);
      if (isNaN(hours) || hours <= 0) {
        setError('Hours must be a positive number');
        return;
      }
      if (hasOT && newForm.ot_hours) {
        const otHrs = parseFloat(newForm.ot_hours);
        if (isNaN(otHrs) || otHrs < 0) {
          setError('Overtime hours must be a positive number');
          return;
        }
      }
      const billRate = selectedProject?.my_bill_rate || 0;
      const poAmount = selectedProject?.po_amount || 0;
      const amountAllocated = selectedProject?.amount_allocated || 0;
      if (billRate > 0 && poAmount > 0) {
        const otBillRate = selectedProject?.my_ot_bill_rate || billRate;
        const otHrs = newForm.ot_hours ? parseFloat(newForm.ot_hours) : 0;
        const requestedCost = (hours * billRate) + (otHrs * otBillRate);
        const remaining = poAmount - amountAllocated;
        if (requestedCost > remaining + 0.01) {
          const maxHrs = Math.floor((remaining / billRate) * 100) / 100;
          setError(`You have exceeded the hours available on this project. Maximum hours available: ${maxHrs}. Please contact admin to get this resolved.`);
          return;
        }
      }
    } else {
      if (!newForm.week_ending) {
        setError('Week ending is required');
        return;
      }
    }

    setSaving(true);
    setError('');
    try {
      let body;
      if (isPieceRate && newFormPoLines.lines.length > 0) {
        body = {
          project_id: newForm.project_id,
          ...getWholeMonth(newForm.period_start),
          po_lines: buildPoLinesRequest(newFormPoLines.lines, newForm.line_units || {}),
        };
      } else if (isPieceRate) {
        body = {
          project_id: newForm.project_id,
          period_start: newForm.period_start,
          period_end: newForm.period_end,
          units: parseFloat(newForm.units),
        };
      } else if (isFixedPrice && isMonthlyInstallment) {
        body = { project_id: newForm.project_id, period_start: newForm.period_start, period_end: newForm.period_end };
      } else if (isFixedPrice) {
        body = { project_id: newForm.project_id, period_start: newForm.period_start, period_end: newForm.period_end, percentage: parseInt(newForm.percentage) };
      } else if (isMonthly) {
        body = {
          project_id: newForm.project_id,
          week_ending: newForm.week_ending,
          period_start: newForm.period_start,
          period_end: newForm.period_end,
          monthly_hours: parseFloat(newForm.monthly_hours),
          ot_hours: newForm.ot_hours ? parseFloat(newForm.ot_hours) : 0,
          description: newForm.description || ''
        };
      } else {
        body = { project_id: newForm.project_id, week_ending: newForm.week_ending };
      }
      if (actingAs) {
        body.user_id = actingAs.id;
      }
      const result = await apiFetch('/timesheets', { method: 'POST', body });
      await loadTimesheets();
      setModal(null);
      if (!isFixedPrice && !isPieceRate && !isMonthly) {
        openTimesheet(result.id);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const openTimesheet = async (id) => {
    try {
      const ts = await apiFetch(`/timesheets/${id}`);
      setSelectedTimesheet(ts);
      const mappedEntries = ts.entries.map((e) => ({
        ...e,
        start_time: e.start_time || '',
        end_time: e.end_time || '',
        description: e.description || '',
        shift: e.shift || 1,
      }));
      setEntries(mappedEntries);
      setOriginalEntries(mappedEntries);
      setViewMode('edit');
    } catch (e) {
      alert('Error loading timesheet: ' + e.message);
    }
  };

  const handleEntryChange = (idx, field, value) => {
    setEntries((prev) => {
      const updated = [...prev];
      updated[idx] = { ...updated[idx], [field]: value };
      if (field === 'start_time' || field === 'end_time' || field === 'lunch_break') {
        const start = field === 'start_time' ? value : updated[idx].start_time;
        const end = field === 'end_time' ? value : updated[idx].end_time;
        const lunch = field === 'lunch_break' ? (parseFloat(value) || 0) : (parseFloat(updated[idx].lunch_break) || 0);
        if (start && end) {
          const [sh, sm] = start.split(':').map(Number);
          const [eh, em] = end.split(':').map(Number);
          let hours = (eh * 60 + em - sh * 60 - sm) / 60;
          if (hours < 0) hours += 24;
          hours = Math.max(0, hours - lunch);
          updated[idx].hours = hours;
        } else {
          updated[idx].hours = 0;
        }
      }
      return updated;
    });
  };

  const handleTimeBlur = (idx, field) => {
    setEntries((prev) => {
      const updated = [...prev];
      const parsed = parseTimeInput(updated[idx][field]);
      if (parsed !== updated[idx][field]) {
        updated[idx] = { ...updated[idx], [field]: parsed };
        // Recalculate hours
        const start = field === 'start_time' ? parsed : updated[idx].start_time;
        const end = field === 'end_time' ? parsed : updated[idx].end_time;
        const lunch = parseFloat(updated[idx].lunch_break) || 0;
        if (start && end && start.includes(':') && end.includes(':')) {
          const [sh, sm] = start.split(':').map(Number);
          const [eh, em] = end.split(':').map(Number);
          let hours = (eh * 60 + em - sh * 60 - sm) / 60;
          if (hours < 0) hours += 24;
          hours = Math.max(0, hours - lunch);
          updated[idx].hours = hours;
        }
      }
      return updated;
    });
  };

  const handleClearEntry = (idx) => {
    setEntries((prev) => {
      const updated = [...prev];
      updated[idx] = {
        ...updated[idx],
        start_time: '',
        end_time: '',
        lunch_break: 0,
        hours: 0,
        description: '',
        shift: 1
      };
      return updated;
    });
  };

  const handleQuickFillApply = () => {
    const { start_time, end_time, lunch_break, description, days } = quickFill;
    const parsedStart = parseTimeInput(start_time);
    const parsedEnd = parseTimeInput(end_time);
    const lunch = parseFloat(lunch_break) || 0;

    // Calculate hours
    let hours = 0;
    if (parsedStart && parsedEnd && parsedStart.includes(':') && parsedEnd.includes(':')) {
      const [sh, sm] = parsedStart.split(':').map(Number);
      const [eh, em] = parsedEnd.split(':').map(Number);
      hours = (eh * 60 + em - sh * 60 - sm) / 60;
      if (hours < 0) hours += 24;
      hours = Math.max(0, hours - lunch);
    }

    setEntries((prev) => {
      const updated = [...prev];
      updated.forEach((entry, idx) => {
        const dayName = getDayName(entry.entry_date);
        if (days[dayName]) {
          updated[idx] = {
            ...entry,
            start_time: parsedStart,
            end_time: parsedEnd,
            lunch_break: lunch,
            hours: hours,
            description: description
          };
        }
      });
      return updated;
    });
  };

  const handleQuickFillSelectMF = () => {
    setQuickFill(prev => ({
      ...prev,
      days: { Sun: false, Mon: true, Tue: true, Wed: true, Thu: true, Fri: true, Sat: false }
    }));
  };

  const handleQuickFillSelectAll = () => {
    setQuickFill(prev => ({
      ...prev,
      days: { Sun: true, Mon: true, Tue: true, Wed: true, Thu: true, Fri: true, Sat: true }
    }));
  };

  const handleQuickFillSelectNone = () => {
    setQuickFill(prev => ({
      ...prev,
      days: { Sun: false, Mon: false, Tue: false, Wed: false, Thu: false, Fri: false, Sat: false }
    }));
  };

  const saveEntries = async () => {
    setError('');
    try {
      const result = await apiFetch(`/timesheets/${selectedTimesheet.id}/entries`, {
        method: 'PUT',
        body: { entries },
      });
      if (result.warning) {
        alert(result.warning);
      }
      const ts = await apiFetch(`/timesheets/${selectedTimesheet.id}`);
      setSelectedTimesheet(ts);
      const mappedEntries = ts.entries.map((e) => ({
        ...e,
        start_time: e.start_time || '',
        end_time: e.end_time || '',
        description: e.description || '',
        shift: e.shift || 1,
      }));
      setEntries(mappedEntries);
      setOriginalEntries(mappedEntries);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    }
  };

  const handleSaveEntries = async () => {
    setSaving(true);
    await saveEntries();
    setSaving(false);
  };

  const handleSubmit = async () => {
    const needsSave = hasUnsavedChanges();
    const prompt = needsSave
      ? 'Your changes will be saved, then this timesheet will be submitted for approval. Continue?'
      : 'Submit this timesheet for approval?';
    if (!window.confirm(prompt)) return;
    setSaving(true);
    try {
      if (needsSave && !(await saveEntries())) return;
      await apiFetch(`/timesheets/${selectedTimesheet.id}/submit`, { method: 'PUT' });
      const ts = await apiFetch(`/timesheets/${selectedTimesheet.id}`);
      setSelectedTimesheet(ts);
      await loadTimesheets();
    } catch (e) {
      alert('Error: ' + e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleApprove = async (force) => {
    if (!force && !window.confirm('Approve this timesheet?')) return;
    setSaving(true);
    try {
      const result = await apiFetch(`/timesheets/${selectedTimesheet.id}/approve`, { method: 'PUT', body: force ? { force: true } : {} });
      if (result.warning) alert(result.warning);
      const ts = await apiFetch(`/timesheets/${selectedTimesheet.id}`);
      setSelectedTimesheet(ts);
      await loadTimesheets();
    } catch (e) {
      if (e.message && e.message.includes('exceed the PO budget')) {
        if (window.confirm(`BUDGET WARNING: ${e.message}\n\nApprove anyway?`)) {
          return handleApprove(true);
        }
      } else {
        alert('Error: ' + e.message);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleReject = async () => {
    if (!window.confirm('Reject this timesheet and return to draft?')) return;
    setSaving(true);
    try {
      await apiFetch(`/timesheets/${selectedTimesheet.id}/reject`, { method: 'PUT' });
      const ts = await apiFetch(`/timesheets/${selectedTimesheet.id}`);
      setSelectedTimesheet(ts);
      await loadTimesheets();
    } catch (e) {
      alert('Error: ' + e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Are you sure you want to delete this timesheet? This cannot be undone.')) return;
    try {
      await apiFetch(`/timesheets/${id}`, { method: 'DELETE' });
      await loadTimesheets();
      if (selectedTimesheet && selectedTimesheet.id === id) {
        setViewMode('list');
        setSelectedTimesheet(null);
      }
    } catch (e) {
      alert('Error: ' + e.message);
    }
  };

  // Submit timesheet from list view (works for any timesheet type)
  const handleSubmitFromList = async (id) => {
    if (!window.confirm('Submit this timesheet for approval?')) return;
    try {
      await apiFetch(`/timesheets/${id}/submit`, { method: 'PUT' });
      await loadTimesheets();
    } catch (e) {
      if (e.message && e.message.includes('exceed the PO budget')) {
        alert(`BUDGET BLOCKED: ${e.message}`);
      } else {
        alert('Error: ' + e.message);
      }
    }
  };

  // Fixed price timesheet handlers
  const proxyDrafts = getProxySubmittableDrafts(sortedTimesheets, actingAs);

  const handleSubmitAllProxyDrafts = async () => {
    const count = proxyDrafts.length;
    if (!window.confirm(`Submit ${count} draft${count === 1 ? '' : 's'} for ${actingAs.name} for approval?`)) return;
    setSubmittingAll(true);
    try {
      const result = await submitDrafts(proxyDrafts, id => apiFetch(`/timesheets/${id}/submit`, { method: 'PUT' }));
      await loadTimesheets();
      if (result.failures.length > 0) {
        const details = result.failures.map(f => `• ${f.draft.project_name || 'Timesheet'}${f.draft.po_line_number != null ? ` (Line ${f.draft.po_line_number})` : ''}: ${f.message}`).join('\n');
        alert(`Submitted ${result.submitted} of ${count}. These were not submitted:\n${details}`);
      }
    } finally {
      setSubmittingAll(false);
    }
  };

  const handleSubmitFixedPrice = async (id) => {
    if (!window.confirm('Submit this invoice for approval?')) return;
    try {
      await apiFetch(`/timesheets/${id}/submit`, { method: 'PUT' });
      await loadTimesheets();
    } catch (e) {
      if (e.message && e.message.includes('exceed the PO budget')) {
        alert(`BUDGET BLOCKED: ${e.message}`);
      } else {
        alert('Error: ' + e.message);
      }
    }
  };

  const handleApproveFixedPrice = async (id, force) => {
    if (!force && !window.confirm('Approve this invoice?')) return;
    try {
      await apiFetch(`/timesheets/${id}/approve`, { method: 'PUT', body: force ? { force: true } : {} });
      await loadTimesheets();
    } catch (e) {
      if (e.message && e.message.includes('exceed the PO budget')) {
        if (window.confirm(`BUDGET WARNING: ${e.message}\n\nApprove anyway?`)) {
          return handleApproveFixedPrice(id, true);
        }
      } else {
        alert('Error: ' + e.message);
      }
    }
  };

  const handleRejectFixedPrice = async (id) => {
    if (!window.confirm('Reject this invoice and return to draft?')) return;
    try {
      await apiFetch(`/timesheets/${id}/reject`, { method: 'PUT' });
      await loadTimesheets();
    } catch (e) {
      alert('Error: ' + e.message);
    }
  };

  const handleApproveFromList = async (id, force) => {
    if (!force && !window.confirm('Approve this timesheet?')) return;
    try {
      await apiFetch(`/timesheets/${id}/approve`, { method: 'PUT', body: force ? { force: true } : {} });
      await loadTimesheets();
    } catch (e) {
      if (e.message && e.message.includes('exceed the PO budget')) {
        if (window.confirm(`BUDGET WARNING: ${e.message}\n\nApprove anyway?`)) {
          return handleApproveFromList(id, true);
        }
      } else {
        alert('Error: ' + e.message);
      }
    }
  };

  const handleReturnToEngineer = async (timesheet) => {
    if (!window.confirm(getReturnConfirmMessage(timesheet.engineer_name))) return;
    setSaving(true);
    try {
      await apiFetch(`/timesheets/${timesheet.id}/return`, { method: 'PUT' });
      if (selectedTimesheet && selectedTimesheet.id === timesheet.id) {
        setSelectedTimesheet(await apiFetch(`/timesheets/${timesheet.id}`));
      }
      await loadTimesheets();
    } catch (e) {
      alert(e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleRejectFromList = async (id) => {
    if (!window.confirm('Reject this timesheet and return to draft?')) return;
    try {
      await apiFetch(`/timesheets/${id}/reject`, { method: 'PUT' });
      await loadTimesheets();
    } catch (e) {
      alert('Error: ' + e.message);
    }
  };

  const [editFixedPriceModal, setEditFixedPriceModal] = useState(null);
  const [editFixedPriceForm, setEditFixedPriceForm] = useState({ period_start: '', period_end: '', percentage: '' });

  const [editPieceRateModal, setEditPieceRateModal] = useState(null);
  const [editPieceRateForm, setEditPieceRateForm] = useState({ period_start: '', period_end: '', units: '' });

  const openEditFixedPrice = (ts) => {
    setEditFixedPriceForm({
      id: ts.id,
      period_start: ts.period_start || '',
      period_end: ts.period_end || '',
      percentage: ts.percentage || '',
      total_payment: ts.total_payment || 0
    });
    setEditFixedPriceModal(true);
  };

  const handleSaveFixedPrice = async () => {
    const pct = parseInt(editFixedPriceForm.percentage);
    if (isNaN(pct) || pct < 1 || pct > 100) {
      alert('Percentage must be a whole number between 1 and 100');
      return;
    }
    try {
      await apiFetch(`/timesheets/${editFixedPriceForm.id}/fixed-price`, {
        method: 'PUT',
        body: {
          period_start: editFixedPriceForm.period_start,
          period_end: editFixedPriceForm.period_end,
          percentage: pct
        }
      });
      await loadTimesheets();
      setEditFixedPriceModal(null);
    } catch (e) {
      alert('Error: ' + e.message);
    }
  };

  const openEditPieceRate = (ts) => {
    const isPoLine = ts.po_line_number !== null && ts.po_line_number !== undefined;
    setEditPieceRateForm({
      id: ts.id,
      period_start: ts.period_start || '',
      period_end: ts.period_end || '',
      units: ts.units || '',
      // PO-line submissions are paid the line's rate, recorded on the submission itself
      pay_rate: isPoLine ? (ts.units ? (ts.amount || 0) / ts.units : 0) : (ts.pay_rate || 0),
      unit_price: isPoLine ? 0 : (ts.unit_price || 0),
      po_line_number: isPoLine ? ts.po_line_number : null,
    });
    setEditPieceRateModal(true);
  };

  const handleSavePieceRate = async () => {
    const units = parseFloat(editPieceRateForm.units);
    if (isNaN(units) || units <= 0) {
      alert('Units must be a positive number');
      return;
    }
    try {
      await apiFetch(`/timesheets/${editPieceRateForm.id}/piece-rate`, {
        method: 'PUT',
        body: {
          period_start: editPieceRateForm.period_start,
          period_end: editPieceRateForm.period_end,
          units
        }
      });
      await loadTimesheets();
      setEditPieceRateModal(null);
    } catch (e) {
      alert('Error: ' + e.message);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const handleBackToList = async () => {
    if (hasUnsavedChanges()) {
      const confirmed = window.confirm(
        'You have unsaved changes. Are you sure you want to leave? Your changes will be lost.'
      );
      if (!confirmed) return;
    }
    setViewMode('list');
    setSelectedTimesheet(null);
    setEntries([]);
    setOriginalEntries([]);
    // Reload timesheets to show updated hours
    await loadTimesheets();
  };

  const totalHours = entries.reduce((sum, e) => sum + (e.hours || 0), 0);

  if (loading) return <div style={{ padding: 40, color: '#94a3b8' }}>Loading...</div>;

  if (viewMode === 'edit' && selectedTimesheet) {
    const ts = selectedTimesheet;
    const canEdit = ts.status !== 'approved' || isAdmin;
    const hasInvoicedEntries = entries.some(e => e.invoice_id);

    // All days in the week are editable — no greying out for cross-month weeks
    const isOutsideBillingMonth = () => false;

    return (
      <div>
        <div className="page-header no-print">
          <div style={{ flex: 1 }}>
            <div className="page-title">Timesheet</div>
            <div className="page-subtitle">
              Week ending {formatDate(ts.week_ending)} · {ts.project_name}
            </div>
          </div>
          <div className="timesheet-desktop" style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-secondary" onClick={handleBackToList}>Back to List</button>
            <button className="btn btn-secondary" onClick={handlePrint}>Print</button>
            {canEdit && (
              <button className="btn btn-primary" onClick={handleSaveEntries} disabled={saving}>
                {saving ? 'Saving...' : 'Save'}
              </button>
            )}
            {ts.status === 'draft' && (
              <button className="btn btn-danger" onClick={() => handleDelete(ts.id)} disabled={saving}>
                Delete
              </button>
            )}
            {ts.status === 'draft' && (
              <button className="btn btn-success" onClick={handleSubmit} disabled={saving}>
                Submit for Approval
              </button>
            )}
            {isAdmin && ts.status === 'submitted' && (
              <>
                <button className="btn btn-danger" onClick={handleReject} disabled={saving}>
                  Reject
                </button>
                <button className="btn btn-success" onClick={handleApprove} disabled={saving}>
                  Approve
                </button>
              </>
            )}
            {canReturnToEngineer(ts, isAdmin) && (
              <button className="btn btn-secondary" onClick={() => handleReturnToEngineer(ts)} disabled={saving}>
                Return to Engineer
              </button>
            )}
          </div>
          <div className="timesheet-mobile" style={{ display: 'flex', gap: 8, width: '100%', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary" onClick={handleBackToList} style={{ flex: '1 1 45%' }}>← Back</button>
            <button className="btn btn-secondary" onClick={handlePrint} style={{ flex: '1 1 45%' }}>Print</button>
            {canEdit && (
              <button className="btn btn-primary" onClick={handleSaveEntries} disabled={saving} style={{ flex: '1 1 45%' }}>
                {saving ? 'Saving...' : 'Save'}
              </button>
            )}
            {ts.status === 'draft' && (
              <button className="btn btn-danger" onClick={() => handleDelete(ts.id)} disabled={saving} style={{ flex: '1 1 45%' }}>
                Delete
              </button>
            )}
            {ts.status === 'draft' && (
              <button className="btn btn-success" onClick={handleSubmit} disabled={saving} style={{ flex: '1 1 45%' }}>
                Submit
              </button>
            )}
            {isAdmin && ts.status === 'submitted' && (
              <>
                <button className="btn btn-danger" onClick={handleReject} disabled={saving} style={{ flex: '1 1 45%' }}>
                  Reject
                </button>
                <button className="btn btn-success" onClick={handleApprove} disabled={saving} style={{ flex: '1 1 45%' }}>
                  Approve
                </button>
              </>
            )}
            {canReturnToEngineer(ts, isAdmin) && (
              <button className="btn btn-secondary" onClick={() => handleReturnToEngineer(ts)} disabled={saving} style={{ flex: '1 1 45%' }}>
                Return to Engineer
              </button>
            )}
          </div>
        </div>

        {error && <div className="alert alert-error no-print">{error}</div>}

        {isAdmin && ts.status === 'approved' && (
          <div className="no-print" style={{ padding: '8px 12px', marginBottom: 12, borderRadius: 6, background: '#fefce8', border: '1px solid #fde68a', fontSize: 13, color: '#92400e' }}>
            Admin edit mode — {hasInvoicedEntries ? 'invoiced entries are locked (green rows). Un-invoiced entries can be edited.' : 'all entries can be edited since none have been invoiced yet.'}
          </div>
        )}

        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 16, marginBottom: 16 }}>
            <div>
              <div style={{ fontSize: 12, color: '#64748b', fontWeight: 600, textTransform: 'uppercase' }}>Engineer</div>
              <div style={{ fontWeight: 600 }}>{ts.engineer_name}</div>
              <div style={{ fontSize: 13, color: '#64748b' }}>{ts.eng_id || 'No ID'}</div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: '#64748b', fontWeight: 600, textTransform: 'uppercase' }}>Project</div>
              <div style={{ fontWeight: 600 }}>{ts.project_name}</div>
              <div style={{ fontSize: 13, color: '#64748b' }}>{ts.po_number || 'No PO'}</div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: '#64748b', fontWeight: 600, textTransform: 'uppercase' }}>Customer</div>
              <div style={{ fontWeight: 600 }}>{ts.customer_name}</div>
              <div style={{ fontSize: 13, color: '#64748b' }}>{ts.location || 'No location'}</div>
            </div>
            <div>
              <div style={{ fontSize: 12, color: '#64748b', fontWeight: 600, textTransform: 'uppercase' }}>Status</div>
              <span className={`badge badge-${ts.status}`}>{ts.status}</span>
              {ts.returned_at && (
                <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>{formatReturnedNote(ts.returned_at)}</div>
              )}
            </div>
          </div>
        </div>

        {/* Quick Fill Section - only show for draft timesheets being edited */}
        {ts.status === 'draft' && (
          <div className="card no-print" style={{ marginBottom: 16 }}>
            <div style={{ fontWeight: 600, marginBottom: 12, color: '#374151' }}>Quick Fill</div>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <div>
                <label style={{ fontSize: 12, color: '#64748b', display: 'block', marginBottom: 4 }}>Start Time</label>
                <input
                  className="time-input"
                  type="text"
                  value={quickFill.start_time}
                  onChange={(e) => setQuickFill(prev => ({ ...prev, start_time: e.target.value }))}
                  onBlur={() => setQuickFill(prev => ({ ...prev, start_time: parseTimeInput(prev.start_time) }))}
                  placeholder="7:00"
                  style={{ width: 80 }}
                />
              </div>
              <div>
                <label style={{ fontSize: 12, color: '#64748b', display: 'block', marginBottom: 4 }}>End Time</label>
                <input
                  className="time-input"
                  type="text"
                  value={quickFill.end_time}
                  onChange={(e) => setQuickFill(prev => ({ ...prev, end_time: e.target.value }))}
                  onBlur={() => setQuickFill(prev => ({ ...prev, end_time: parseTimeInput(prev.end_time) }))}
                  placeholder="15:30"
                  style={{ width: 80 }}
                />
              </div>
              <div>
                <label style={{ fontSize: 12, color: '#64748b', display: 'block', marginBottom: 4 }}>Lunch (hrs)</label>
                <input
                  className="time-input"
                  type="number"
                  step="0.25"
                  min="0"
                  max="4"
                  value={quickFill.lunch_break}
                  onChange={(e) => setQuickFill(prev => ({ ...prev, lunch_break: e.target.value }))}
                  placeholder="0.5"
                  style={{ width: 70 }}
                />
              </div>
              <div style={{ flex: 1, minWidth: 200 }}>
                <label style={{ fontSize: 12, color: '#64748b', display: 'block', marginBottom: 4 }}>Description</label>
                <input
                  className="form-input"
                  value={quickFill.description}
                  onChange={(e) => setQuickFill(prev => ({ ...prev, description: e.target.value }))}
                  placeholder="Work description..."
                  style={{ fontSize: 13 }}
                />
              </div>
            </div>
            <div style={{ marginTop: 12, display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: '#64748b', marginRight: 4 }}>Days:</span>
                {DAYS.map(day => (
                  <label key={day} style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={quickFill.days[day]}
                      onChange={(e) => setQuickFill(prev => ({
                        ...prev,
                        days: { ...prev.days, [day]: e.target.checked }
                      }))}
                      style={{ width: 16, height: 16 }}
                    />
                    <span style={{ fontSize: 13 }}>{day}</span>
                  </label>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-secondary btn-sm" onClick={handleQuickFillSelectMF}>M-F</button>
                <button className="btn btn-secondary btn-sm" onClick={handleQuickFillSelectAll}>All</button>
                <button className="btn btn-secondary btn-sm" onClick={handleQuickFillSelectNone}>None</button>
              </div>
              <button
                className="btn btn-primary btn-sm"
                onClick={handleQuickFillApply}
                disabled={!quickFill.start_time || !quickFill.end_time || !Object.values(quickFill.days).some(v => v)}
              >
                Apply to Selected Days
              </button>
            </div>
          </div>
        )}

        {/* Desktop Table View */}
        <div className="card timesheet-desktop">
          <div className="table-wrap">
            <table className="timesheet-grid">
              <thead>
                <tr>
                  <th style={{ width: 80 }}>Day</th>
                  <th style={{ width: 100 }}>Date</th>
                  <th style={{ width: 100 }}>Start</th>
                  <th style={{ width: 100 }}>End</th>
                  <th style={{ width: 70 }}>Lunch</th>
                  <th style={{ width: 80 }}>Hours</th>
                  <th style={{ width: 60 }}>Shift</th>
                  <th>Description</th>
                  {canEdit && <th style={{ width: 60 }}></th>}
                </tr>
              </thead>
              <tbody>
                {entries.map((entry, idx) => {
                  const outsideMonth = isOutsideBillingMonth(entry.entry_date);
                  const isInvoiced = !!entry.invoice_id;
                  const entryDisabled = !canEdit || isInvoiced;
                  return (
                  <tr key={entry.id} className="day-row" style={outsideMonth ? { opacity: 0.4, background: '#f8fafc' } : isInvoiced ? { background: '#f0fdf4' } : undefined}>
                    <td style={{ fontWeight: 600 }}>{getDayName(entry.entry_date)}</td>
                    <td>
                      {formatShortDate(entry.entry_date)}
                      {isInvoiced && <span style={{ marginLeft: 4, fontSize: 9, padding: '1px 4px', borderRadius: 3, background: '#dcfce7', color: '#166534', fontWeight: 600 }}>INVOICED</span>}
                    </td>
                    <td>
                      {outsideMonth ? <span style={{ color: '#cbd5e1', fontSize: 12 }}>—</span> : (
                      <input
                        className="time-input"
                        type="text"
                        value={entry.start_time}
                        onChange={(e) => handleEntryChange(idx, 'start_time', e.target.value)}
                        onBlur={() => handleTimeBlur(idx, 'start_time')}
                        disabled={entryDisabled}
                        placeholder="7:00"
                      />
                      )}
                    </td>
                    <td>
                      {outsideMonth ? <span style={{ color: '#cbd5e1', fontSize: 12 }}>—</span> : (
                      <input
                        className="time-input"
                        type="text"
                        value={entry.end_time}
                        onChange={(e) => handleEntryChange(idx, 'end_time', e.target.value)}
                        onBlur={() => handleTimeBlur(idx, 'end_time')}
                        disabled={entryDisabled}
                        placeholder="15:30"
                      />
                      )}
                    </td>
                    <td>
                      {outsideMonth ? <span style={{ color: '#cbd5e1', fontSize: 12 }}>—</span> : (
                      <input
                        className="time-input"
                        type="number"
                        step="0.25"
                        min="0"
                        max="4"
                        value={entry.lunch_break || ''}
                        onChange={(e) => handleEntryChange(idx, 'lunch_break', e.target.value)}
                        disabled={entryDisabled}
                        placeholder="0"
                        style={{ width: 55 }}
                      />
                      )}
                    </td>
                    <td className="hours-display">{outsideMonth ? '' : (entry.hours || 0).toFixed(2)}</td>
                    <td>
                      {outsideMonth ? '' : (
                      <input
                        className="time-input"
                        type="number"
                        min="1"
                        max="9"
                        value={entry.shift}
                        onChange={(e) => handleEntryChange(idx, 'shift', parseInt(e.target.value) || 1)}
                        disabled={entryDisabled}
                        style={{ width: 50 }}
                      />
                      )}
                    </td>
                    <td>
                      {outsideMonth ? '' : (
                      <input
                        className="form-input"
                        value={entry.description}
                        onChange={(e) => handleEntryChange(idx, 'description', e.target.value)}
                        disabled={entryDisabled}
                        placeholder="Work description..."
                        style={{ fontSize: 13 }}
                      />
                      )}
                    </td>
                    {canEdit && (
                      <td>
                        {!outsideMonth && !isInvoiced && entry.hours > 0 && (
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={() => handleClearEntry(idx)}
                            style={{ padding: '4px 8px', fontSize: 11 }}
                          >
                            Clear
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                  );
                })}
                <tr className="total-row">
                  <td colSpan={4} style={{ textAlign: 'right' }}>Total Hours:</td>
                  <td style={{ textAlign: 'center' }}>{totalHours.toFixed(2)}</td>
                  <td colSpan={canEdit ? 3 : 2}></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Mobile Card View */}
        <div className="timesheet-mobile">
          {entries.map((entry, idx) => {
            const outsideMobile = isOutsideBillingMonth(entry.entry_date);
            const isInvoicedMobile = !!entry.invoice_id;
            const mobileDisabled = !canEdit || isInvoicedMobile;
            if (outsideMobile) {
              return (
                <div key={entry.id} className="timesheet-day-card" style={{ opacity: 0.4, background: '#f8fafc' }}>
                  <div className="timesheet-day-header">
                    <div>
                      <div className="timesheet-day-name">{getDayName(entry.entry_date)}</div>
                      <div className="timesheet-day-date">{formatShortDate(entry.entry_date)}</div>
                    </div>
                    <div style={{ color: '#cbd5e1', fontSize: 12 }}>Outside billing period</div>
                  </div>
                </div>
              );
            }
            return (
            <div key={entry.id} className={`timesheet-day-card ${entry.hours > 0 ? 'has-hours' : ''}`} style={isInvoicedMobile ? { background: '#f0fdf4', borderColor: '#bbf7d0' } : undefined}>
              <div className="timesheet-day-header">
                <div>
                  <div className="timesheet-day-name">{getDayName(entry.entry_date)}</div>
                  <div className="timesheet-day-date">
                    {formatShortDate(entry.entry_date)}
                    {isInvoicedMobile && <span style={{ marginLeft: 4, fontSize: 9, padding: '1px 4px', borderRadius: 3, background: '#dcfce7', color: '#166534', fontWeight: 600 }}>INVOICED</span>}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div className="timesheet-day-hours">{(entry.hours || 0).toFixed(2)} hrs</div>
                  {canEdit && !isInvoicedMobile && entry.hours > 0 && (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => handleClearEntry(idx)}
                      style={{ padding: '4px 8px', fontSize: 11 }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div className="timesheet-time-row">
                <div>
                  <label style={{ fontSize: 12, color: '#64748b', display: 'block', marginBottom: 4 }}>Start Time</label>
                  <input
                    className="timesheet-time-input"
                    type="text"
                    inputMode="numeric"
                    value={entry.start_time}
                    onChange={(e) => handleEntryChange(idx, 'start_time', e.target.value)}
                    onBlur={() => handleTimeBlur(idx, 'start_time')}
                    disabled={mobileDisabled}
                    placeholder="7:00"
                  />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: '#64748b', display: 'block', marginBottom: 4 }}>End Time</label>
                  <input
                    className="timesheet-time-input"
                    type="text"
                    inputMode="numeric"
                    value={entry.end_time}
                    onChange={(e) => handleEntryChange(idx, 'end_time', e.target.value)}
                    onBlur={() => handleTimeBlur(idx, 'end_time')}
                    disabled={mobileDisabled}
                    placeholder="15:30"
                  />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: '#64748b', display: 'block', marginBottom: 4 }}>Lunch (hrs)</label>
                  <input
                    className="timesheet-time-input"
                    type="number"
                    inputMode="decimal"
                    step="0.25"
                    min="0"
                    max="4"
                    value={entry.lunch_break || ''}
                    onChange={(e) => handleEntryChange(idx, 'lunch_break', e.target.value)}
                    disabled={mobileDisabled}
                    placeholder="0"
                    style={{ width: 60 }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: '#64748b', display: 'block', marginBottom: 4 }}>Shift</label>
                  <input
                    className="timesheet-time-input"
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max="9"
                    value={entry.shift}
                    onChange={(e) => handleEntryChange(idx, 'shift', parseInt(e.target.value) || 1)}
                    disabled={mobileDisabled}
                    style={{ width: 60 }}
                  />
                </div>
              </div>

              <div>
                <label style={{ fontSize: 12, color: '#64748b', display: 'block', marginBottom: 4 }}>Description</label>
                <input
                  className="timesheet-desc-input"
                  value={entry.description}
                  onChange={(e) => handleEntryChange(idx, 'description', e.target.value)}
                  disabled={mobileDisabled}
                  placeholder="What did you work on?"
                />
              </div>
            </div>
            );
          })}

          <div className="timesheet-total-card">
            <div className="timesheet-total-label">Total Hours This Week</div>
            <div className="timesheet-total-hours">{totalHours.toFixed(2)}</div>
          </div>
        </div>

        {/* Print-only section - Daily Time Report format (matches invoice format) */}
        <div className="print-only timesheet-print-page" style={{ display: 'none' }}>
          <style>
            {`
              .print-only { display: none; }
              @media print {
                .print-only { display: block !important; }
                .no-print, .sidebar, .mobile-header, .mobile-top-header, .mobile-nav, .page-header, .timesheet-desktop, .timesheet-mobile { display: none !important; }
                body { background: white !important; padding: 0 !important; margin: 0 !important; font-size: 6pt !important; }
                html { font-size: 6pt !important; }
                .main-content { margin: 0 !important; padding: 0 !important; }
                .card { display: none !important; }
                .app-shell { display: block !important; }
                .timesheet-print-page { page-break-inside: avoid; padding: 5px; }
                .daily-time-report { font-family: Arial, sans-serif; font-size: 6pt; padding: 0; }
                .daily-time-report table { border-collapse: collapse; width: 100%; }
                .daily-time-report th, .daily-time-report td { border: 1px solid #000; padding: 1px 2px; font-size: 6pt; }
                .daily-time-report th { background: #f5f5f5 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
              }
              @page { margin: 0.2in; size: letter; }
            `}
          </style>
          <TimesheetPrintView ts={ts} entries={entries} settings={settings} />
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <div className="page-title">Timesheets</div>
          <div className="page-subtitle">{isAdmin ? (actingAs ? `Acting as ${actingAs.name}` : 'Manage all timesheets') : 'My timesheets'}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {isAdmin && (
            <select
              className="form-select"
              value={actingAs ? actingAs.id : ''}
              onChange={(e) => handleActAsChange(e.target.value)}
              style={{ minWidth: 200 }}
            >
              <option value="">-- Act as Engineer --</option>
              {engineers.map((eng) => (
                <option key={eng.id} value={eng.id}>{eng.name}</option>
              ))}
            </select>
          )}
          {(actingAs || !isAdmin) && <button className="btn btn-primary" onClick={openNew}>+ New Timesheet</button>}
        </div>
      </div>

      {actingAs && (
        <div style={{ background: '#fef3c7', border: '1px solid #fde68a', borderRadius: 8, padding: '10px 16px', marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <span style={{ color: '#92400e', fontSize: 14, fontWeight: 600 }}>
            Proxy Mode: You are creating timesheets on behalf of <strong>{actingAs.name}</strong>. The engineer will see these as their own timesheets.
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            {proxyDrafts.length > 0 && (
              <button className="btn btn-success" style={{ fontSize: 12, padding: '4px 10px' }} onClick={handleSubmitAllProxyDrafts} disabled={submittingAll}>
                {submittingAll ? 'Submitting...' : `Submit all drafts (${proxyDrafts.length})`}
              </button>
            )}
            <button className="btn btn-secondary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={() => handleActAsChange('')}>
              Exit Proxy Mode
            </button>
          </div>
        </div>
      )}

      {!isAdmin && dateFilter !== 'all' && monthConfirmed && !monthConfirmed.confirmed && (
        <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 8, padding: '12px 16px', marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <span style={{ color: '#166534', fontSize: 14 }}>
            Have you completed all your time entries for <strong>{selectedMonthLabel}</strong>?
          </span>
          <button className="btn btn-primary" style={{ fontSize: 13, padding: '6px 14px' }} onClick={handleConfirmMonth} disabled={confirmingMonth}>
            {confirmingMonth ? 'Confirming...' : 'Confirm Month Complete'}
          </button>
        </div>
      )}
      {!isAdmin && dateFilter !== 'all' && monthConfirmed && monthConfirmed.confirmed && (
        <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '10px 16px', marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, opacity: 0.8 }}>
          <span style={{ color: '#475569', fontSize: 13 }}>
            You confirmed <strong>{selectedMonthLabel}</strong> is complete.
            <span style={{ marginLeft: 6, fontSize: 11, color: '#16a34a' }}>
              (confirmed {new Date(monthConfirmed.confirmed_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})
            </span>
          </span>
          <button className="btn btn-secondary" style={{ fontSize: 12, padding: '4px 10px' }} onClick={handleUndoConfirmMonth} disabled={confirmingMonth}>
            Undo
          </button>
        </div>
      )}

      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div className="form-group" style={{ margin: 0, minWidth: 130 }}>
            <label className="form-label">Projects</label>
            <select
              className="form-select"
              value={projectStatusFilter}
              onChange={(e) => setProjectStatusFilter(e.target.value)}
            >
              <option value="">All</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>
          <div className="form-group" style={{ margin: 0, minWidth: 180 }}>
            <label className="form-label">Period</label>
            <select
              className="form-select"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
            >
              <option value="all">All Time</option>
              <option value="current">Current Month</option>
              {monthOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </div>
          <div className="form-group" style={{ margin: 0, minWidth: 150 }}>
            <label className="form-label">Status</label>
            <select
              className="form-select"
              value={filter.status}
              onChange={(e) => setFilter({ ...filter, status: e.target.value })}
            >
              <option value="">All</option>
              <option value="draft">Draft</option>
              <option value="submitted">Submitted</option>
              <option value="approved">Approved</option>
            </select>
          </div>
          <div className="form-group" style={{ margin: 0, minWidth: 180 }}>
            <label className="form-label">Project</label>
            <select
              className="form-select"
              value={filter.project_id}
              onChange={(e) => setFilter({ ...filter, project_id: e.target.value })}
            >
              <option value="">All Projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
          {isAdmin && (
            <div className="form-group" style={{ margin: 0, minWidth: 180 }}>
              <label className="form-label">Engineer</label>
              <select
                className="form-select"
                value={filter.user_id}
                onChange={(e) => setFilter({ ...filter, user_id: e.target.value })}
              >
                <option value="">All Engineers</option>
                {engineers.map((eng) => (
                  <option key={eng.id} value={eng.id}>{eng.name}</option>
                ))}
              </select>
            </div>
          )}
          <div style={{ marginLeft: 'auto', alignSelf: 'center', color: '#64748b', fontSize: 14, textAlign: 'right' }}>
            <div>
              Showing <strong style={{ color: '#1e293b' }}>{sortedTimesheets.length}</strong> timesheet{sortedTimesheets.length !== 1 ? 's' : ''}
              {sortedTimesheets.length !== timesheets.length && (
                <span> of {timesheets.length}</span>
              )}
            </div>
            {sortedTimesheets.length > 0 && (() => {
              const periodTotal = sortedTimesheets.reduce((sum, ts) => sum + (ts.period_hours !== undefined ? ts.period_hours : (ts.total_hours || 0)), 0);
              const grandTotal = sortedTimesheets.reduce((sum, ts) => sum + (ts.total_hours || 0), 0);
              const fixedTotal = sortedTimesheets.reduce((sum, ts) => ts.project_type === 'fixed_price' ? sum + (ts.amount || 0) : sum, 0);
              const hasPeriodFilter = sortedTimesheets.some(ts => ts.period_hours !== undefined && ts.period_hours !== ts.total_hours);
              return (
                <div style={{ fontSize: 13, marginTop: 2 }}>
                  <strong style={{ color: '#1e293b' }}>{periodTotal.toFixed(2)}</strong> hrs
                  {hasPeriodFilter && <span> (of {grandTotal.toFixed(2)} total)</span>}
                  {fixedTotal > 0 && <span> + <strong style={{ color: '#1e293b' }}>${fixedTotal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong> fixed</span>}
                </div>
              );
            })()}
          </div>
        </div>
      </div>

      {/* Over Budget Banner */}
      {isAdmin && overBudgetProjects.length > 0 && (
        <div style={{
          background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8,
          padding: '12px 16px', marginBottom: 16
        }}>
          <div style={{ fontWeight: 600, color: '#991b1b', marginBottom: 6, fontSize: 14 }}>
            Projects Over Budget ({overBudgetProjects.length})
          </div>
          {overBudgetProjects.map(p => (
            <div key={p.project_id} style={{ fontSize: 13, color: '#7f1d1d', marginBottom: 4, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span><strong>{p.project_name}</strong> — {p.customer_name}</span>
              <span style={{ fontFamily: 'DM Mono, monospace' }}>
                ${p.total_billed.toLocaleString('en-US', { minimumFractionDigits: 2 })} / ${p.po_amount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                {' '}(<span style={{ color: '#dc2626', fontWeight: 600 }}>+${p.over_by.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>)
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Desktop Table View */}
      <div className="card timesheet-desktop">
        {sortedTimesheets.length === 0 ? (
          <div className="empty-state">
            <h3>No timesheets found</h3>
            <p>{timesheets.length > 0 ? 'Try adjusting your filters.' : 'Create a new timesheet to get started.'}</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th onClick={() => handleSort('period')} style={{ cursor: 'pointer', userSelect: 'none' }}>
                    Period {sortColumn === 'period' && (sortDirection === 'asc' ? '▲' : '▼')}
                  </th>
                  {isAdmin && (
                    <th onClick={() => handleSort('engineer')} style={{ cursor: 'pointer', userSelect: 'none' }}>
                      Engineer {sortColumn === 'engineer' && (sortDirection === 'asc' ? '▲' : '▼')}
                    </th>
                  )}
                  <th onClick={() => handleSort('project')} style={{ cursor: 'pointer', userSelect: 'none' }}>
                    Project {sortColumn === 'project' && (sortDirection === 'asc' ? '▲' : '▼')}
                  </th>
                  <th>Type</th>
                  <th>Hours/Amount</th>
                  <th onClick={() => handleSort('status')} style={{ cursor: 'pointer', userSelect: 'none' }}>
                    Status {sortColumn === 'status' && (sortDirection === 'asc' ? '▲' : '▼')}
                  </th>
                  <th style={{ width: 150 }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {sortedTimesheets.map((ts) => {
                  const isFixedPrice = ts.project_type === 'fixed_price';
                  const isPieceRate = ts.project_type === 'piece_rate';
                  const isMonthly = !isFixedPrice && !isPieceRate && ts.requires_daily_logs === 0;
                  const proj = projects.find(p => p.id === ts.project_id);
                  const isInstallment = isFixedPrice && proj?.billing_method === 'monthly_installment';
                  const getBadgeClass = () => {
                    if (isFixedPrice || isPieceRate) return 'badge-fixed';
                    if (isMonthly) return 'badge-submitted';
                    return 'badge-hourly';
                  };
                  const getBadgeText = () => {
                    if (isPieceRate) return 'Piece Rate';
                    if (isFixedPrice) return 'Fixed';
                    if (isMonthly) return 'Monthly';
                    return 'Hourly';
                  };
                  return (
                    <tr key={ts.id}>
                      <td>
                        {(isFixedPrice || isPieceRate || isMonthly) && ts.period_start ? (
                          <>
                            {(isMonthly || isPieceRate) ? (
                              new Date(ts.period_start + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
                            ) : (
                              <>
                                {formatDate(ts.period_start)}
                                <br />
                                <span style={{ fontSize: 12, color: '#94a3b8' }}>to {formatDate(ts.period_end)}</span>
                              </>
                            )}
                          </>
                        ) : (
                          formatDate(ts.week_ending)
                        )}
                      </td>
                      {isAdmin && (
                        <td>
                          <strong>{ts.engineer_name}</strong>
                        </td>
                      )}
                      <td>
                        <strong>{ts.project_name}</strong>
                        {isAdmin && overBudgetProjects.some(p => p.project_id === ts.project_id) && (
                          <span style={{
                            display: 'inline-block', marginLeft: 6, padding: '1px 6px',
                            background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5',
                            borderRadius: 4, fontSize: 10, fontWeight: 600, verticalAlign: 'middle'
                          }}>OVER BUDGET</span>
                        )}
                        <br />
                        <span style={{ fontSize: 12, color: '#94a3b8' }}>{ts.customer_name}</span>
                      </td>
                      <td>
                        <span className={`badge ${getBadgeClass()}`} style={{ fontSize: 11 }}>
                          {getBadgeText()}
                        </span>
                      </td>
                      <td style={{ fontFamily: 'DM Mono, monospace' }}>
                        {isPieceRate ? (
                          <>
                            {ts.units || 0} units
                            {ts.po_line_number != null && (
                              <span style={{ fontSize: 11, color: '#64748b' }}> · Line {ts.po_line_number}</span>
                            )}
                            <br />
                            <span style={{ fontSize: 11, color: '#64748b' }}>
                              ${(ts.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })} pay
                            </span>
                          </>
                        ) : isFixedPrice ? (
                          <>
                            ${(ts.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            <br />
                            <span style={{ fontSize: 11, color: '#64748b' }}>
                              {isInstallment
                                ? `$${(ts.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })} of $${(proj?.total_cost || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                                : `${ts.percentage}%`
                              }
                            </span>
                          </>
                        ) : (
                          <>
                            {ts.period_hours !== undefined && ts.period_hours !== ts.total_hours ? (
                              <>
                                {(ts.period_hours || 0).toFixed(2)} hrs
                                <br />
                                <span style={{ fontSize: 11, color: '#64748b' }}>
                                  of {(ts.total_hours || 0).toFixed(2)} total
                                </span>
                              </>
                            ) : ts.ot_hours > 0 ? (
                              <>
                                {((ts.total_hours || 0) - (ts.ot_hours || 0)).toFixed(2)} ST + {(ts.ot_hours || 0).toFixed(2)} OT
                                <br />
                                <span style={{ fontSize: 11, color: '#64748b' }}>
                                  {(ts.total_hours || 0).toFixed(2)} total hrs
                                </span>
                              </>
                            ) : (
                              <>{(ts.total_hours || 0).toFixed(2)} hrs</>
                            )}
                          </>
                        )}
                      </td>
                      <td>
                        <span className={`badge badge-${ts.status}`}>{ts.status}</span>
                      </td>
                      <td>
                        {!isFixedPrice && !isPieceRate && (
                          <>
                            <button className="btn btn-secondary btn-sm" onClick={() => openTimesheet(ts.id)} style={{ marginRight: 4 }}>
                              {ts.status === 'draft' ? 'Edit' : 'View'}
                            </button>
                            {!isAdmin && ts.status === 'draft' && (
                              <button className="btn btn-success btn-sm" onClick={() => handleSubmitFromList(ts.id)} style={{ marginRight: 4 }}>
                                Submit
                              </button>
                            )}
                            {isAdmin && ts.status === 'submitted' && (
                              <>
                                <button className="btn btn-danger btn-sm" onClick={() => handleRejectFromList(ts.id)} style={{ marginRight: 4 }}>
                                  Reject
                                </button>
                                <button className="btn btn-success btn-sm" onClick={() => handleApproveFromList(ts.id)} style={{ marginRight: 4 }}>
                                  Approve
                                </button>
                              </>
                            )}
                            {canReturnToEngineer(ts, isAdmin) && (
                              <button className="btn btn-secondary btn-sm" onClick={() => handleReturnToEngineer(ts)} style={{ marginRight: 4 }}>
                                Return to Engineer
                              </button>
                            )}
                          </>
                        )}
                        {isFixedPrice && ts.status === 'draft' && canSubmitAsOwner(ts, { isAdmin, actingAs }) && (
                          <>
                            <button className="btn btn-secondary btn-sm" onClick={() => openEditFixedPrice(ts)} style={{ marginRight: 4 }}>
                              Edit
                            </button>
                            <button className="btn btn-success btn-sm" onClick={() => handleSubmitFixedPrice(ts.id)} style={{ marginRight: 4 }}>
                              Submit
                            </button>
                          </>
                        )}
                        {isPieceRate && ts.status === 'draft' && canSubmitAsOwner(ts, { isAdmin, actingAs }) && (
                          <>
                            <button className="btn btn-secondary btn-sm" onClick={() => openEditPieceRate(ts)} style={{ marginRight: 4 }}>
                              Edit
                            </button>
                            <button className="btn btn-success btn-sm" onClick={() => handleSubmitFixedPrice(ts.id)} style={{ marginRight: 4 }}>
                              Submit
                            </button>
                          </>
                        )}
                        {isFixedPrice && ts.status === 'submitted' && isAdmin && (
                          <>
                            <button className="btn btn-danger btn-sm" onClick={() => handleRejectFixedPrice(ts.id)} style={{ marginRight: 4 }}>
                              Reject
                            </button>
                            <button className="btn btn-success btn-sm" onClick={() => handleApproveFixedPrice(ts.id)} style={{ marginRight: 4 }}>
                              Approve
                            </button>
                          </>
                        )}
                        {isPieceRate && ts.status === 'submitted' && isAdmin && (
                          <>
                            <button className="btn btn-danger btn-sm" onClick={() => handleRejectFixedPrice(ts.id)} style={{ marginRight: 4 }}>
                              Reject
                            </button>
                            <button className="btn btn-success btn-sm" onClick={() => handleApproveFixedPrice(ts.id)} style={{ marginRight: 4 }}>
                              Approve
                            </button>
                          </>
                        )}
                        {(isAdmin || ts.status === 'draft') && (
                          <button
                            className="btn btn-danger btn-sm"
                            onClick={(e) => { e.stopPropagation(); handleDelete(ts.id); }}
                          >
                            Delete
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Mobile Card List View */}
      <div className="timesheet-mobile">
        {sortedTimesheets.length === 0 ? (
          <div className="card">
            <div className="empty-state">
              <h3>No timesheets found</h3>
              <p>{timesheets.length > 0 ? 'Try adjusting your filters.' : 'Create a new timesheet to get started.'}</p>
            </div>
          </div>
        ) : (
          sortedTimesheets.map((ts) => {
            const isFixedPrice = ts.project_type === 'fixed_price';
            const isPieceRate = ts.project_type === 'piece_rate';
            const isMonthly = !isFixedPrice && !isPieceRate && ts.requires_daily_logs === 0;
            const mProj = projects.find(p => p.id === ts.project_id);
            const mIsInstallment = isFixedPrice && mProj?.billing_method === 'monthly_installment';
            const canOpen = !isFixedPrice && !isPieceRate;
            const getBadgeClass = () => {
              if (isFixedPrice || isPieceRate) return 'badge-fixed';
              if (isMonthly) return 'badge-submitted';
              return 'badge-hourly';
            };
            const getBadgeText = () => {
              if (isPieceRate) return 'Piece Rate';
              if (isFixedPrice) return 'Fixed';
              if (isMonthly) return 'Monthly';
              return 'Hourly';
            };
            return (
              <div
                key={ts.id}
                className="timesheet-day-card"
                onClick={() => canOpen && openTimesheet(ts.id)}
                style={{ cursor: canOpen ? 'pointer' : 'default' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>
                      {(isFixedPrice || isPieceRate || isMonthly) && ts.period_start ? (
                        (isMonthly || isPieceRate) ? (
                          new Date(ts.period_start + 'T00:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
                        ) : (
                          <>{formatDate(ts.period_start)} - {formatDate(ts.period_end)}</>
                        )
                      ) : (
                        <>Week of {formatDate(ts.week_ending)}</>
                      )}
                    </div>
                    <div style={{ color: '#64748b', fontSize: 14 }}>
                      {ts.project_name}
                      <span className={`badge ${getBadgeClass()}`} style={{ fontSize: 10, marginLeft: 8 }}>
                        {getBadgeText()}
                      </span>
                      {isAdmin && overBudgetProjects.some(p => p.project_id === ts.project_id) && (
                        <span style={{
                          display: 'inline-block', marginLeft: 6, padding: '1px 6px',
                          background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5',
                          borderRadius: 4, fontSize: 10, fontWeight: 600
                        }}>OVER BUDGET</span>
                      )}
                    </div>
                    {isAdmin && (
                      <div style={{ color: '#94a3b8', fontSize: 13, marginTop: 4 }}>
                        {ts.engineer_name}
                      </div>
                    )}
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontFamily: 'DM Mono, monospace', fontSize: 20, fontWeight: 700, color: 'var(--primary)' }}>
                      {isPieceRate ? (
                        <>{ts.units || 0}<span style={{ fontSize: 12, fontWeight: 400 }}> units{ts.po_line_number != null ? ` · Line ${ts.po_line_number}` : ''}</span></>
                      ) : isFixedPrice ? (
                        <>${(ts.amount || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}</>
                      ) : ts.ot_hours > 0 ? (
                        <>{((ts.total_hours || 0) - (ts.ot_hours || 0)).toFixed(1)}<span style={{ fontSize: 12, fontWeight: 400 }}> ST</span> + {(ts.ot_hours || 0).toFixed(1)}<span style={{ fontSize: 12, fontWeight: 400 }}> OT</span></>
                      ) : (
                        <>{ts.period_hours !== undefined && ts.period_hours !== ts.total_hours ? (ts.period_hours || 0).toFixed(2) : (ts.total_hours || 0).toFixed(2)}</>
                      )}
                    </div>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>
                      {isPieceRate
                        ? `$${(ts.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })} pay`
                        : isFixedPrice
                        ? (mIsInstallment
                          ? `of $${(mProj?.total_cost || 0).toLocaleString('en-US', { minimumFractionDigits: 0 })}`
                          : `${ts.percentage}%`)
                        : ts.ot_hours > 0 ? `${(ts.total_hours || 0).toFixed(2)} total hrs`
                        : ts.period_hours !== undefined && ts.period_hours !== ts.total_hours ? `of ${(ts.total_hours || 0).toFixed(2)} hrs` : 'hours'}
                    </div>
                    <span className={`badge badge-${ts.status}`} style={{ marginTop: 8 }}>{ts.status}</span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
                      {!isAdmin && !isFixedPrice && !isPieceRate && ts.status === 'draft' && (
                        <button
                          className="btn btn-success btn-sm"
                          onClick={(e) => { e.stopPropagation(); handleSubmitFromList(ts.id); }}
                        >
                          Submit
                        </button>
                      )}
                      {isFixedPrice && ts.status === 'draft' && canSubmitAsOwner(ts, { isAdmin, actingAs }) && (
                        <>
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={(e) => { e.stopPropagation(); openEditFixedPrice(ts); }}
                          >
                            Edit
                          </button>
                          <button
                            className="btn btn-success btn-sm"
                            onClick={(e) => { e.stopPropagation(); handleSubmitFixedPrice(ts.id); }}
                          >
                            Submit
                          </button>
                        </>
                      )}
                      {isPieceRate && ts.status === 'draft' && canSubmitAsOwner(ts, { isAdmin, actingAs }) && (
                        <>
                          <button
                            className="btn btn-secondary btn-sm"
                            onClick={(e) => { e.stopPropagation(); openEditPieceRate(ts); }}
                          >
                            Edit
                          </button>
                          <button
                            className="btn btn-success btn-sm"
                            onClick={(e) => { e.stopPropagation(); handleSubmitFixedPrice(ts.id); }}
                          >
                            Submit
                          </button>
                        </>
                      )}
                      {(isFixedPrice || isPieceRate) && ts.status === 'submitted' && isAdmin && (
                        <>
                          <button
                            className="btn btn-success btn-sm"
                            onClick={(e) => { e.stopPropagation(); handleApproveFixedPrice(ts.id); }}
                          >
                            Approve
                          </button>
                          <button
                            className="btn btn-danger btn-sm"
                            onClick={(e) => { e.stopPropagation(); handleRejectFixedPrice(ts.id); }}
                          >
                            Reject
                          </button>
                        </>
                      )}
                      {!isFixedPrice && !isPieceRate && ts.status === 'submitted' && isAdmin && (
                        <>
                          <button
                            className="btn btn-success btn-sm"
                            onClick={(e) => { e.stopPropagation(); handleApproveFromList(ts.id); }}
                          >
                            Approve
                          </button>
                          <button
                            className="btn btn-danger btn-sm"
                            onClick={(e) => { e.stopPropagation(); handleRejectFromList(ts.id); }}
                          >
                            Reject
                          </button>
                        </>
                      )}
                      {canReturnToEngineer(ts, isAdmin) && (
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={(e) => { e.stopPropagation(); handleReturnToEngineer(ts); }}
                        >
                          Return to Engineer
                        </button>
                      )}
                      {(isAdmin || ts.status === 'draft') && (
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={(e) => { e.stopPropagation(); handleDelete(ts.id); }}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {editFixedPriceModal && (
        <Modal
          title="Edit Fixed Price Invoice"
          onClose={() => setEditFixedPriceModal(null)}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setEditFixedPriceModal(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSaveFixedPrice}>Save Changes</button>
            </>
          }
        >
          <div style={{ background: '#f0f9ff', padding: 12, borderRadius: 8, marginBottom: 16 }}>
            <div style={{ fontSize: 13, color: '#0369a1', fontWeight: 600, marginBottom: 4 }}>Fixed Price Project</div>
            <div style={{ fontSize: 13, color: '#64748b' }}>
              Your total payment: <strong>${(editFixedPriceForm.total_payment || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}</strong>
            </div>
          </div>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Period Start *</label>
              <input
                className="form-input"
                type="date"
                value={editFixedPriceForm.period_start}
                onChange={(e) => setEditFixedPriceForm({ ...editFixedPriceForm, period_start: e.target.value })}
              />
            </div>
            <div className="form-group">
              <label className="form-label">Period End *</label>
              <input
                className="form-input"
                type="date"
                value={editFixedPriceForm.period_end}
                onChange={(e) => setEditFixedPriceForm({ ...editFixedPriceForm, period_end: e.target.value })}
              />
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">Percentage to Invoice *</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <input
                className="form-input"
                type="number"
                min="1"
                max="100"
                step="1"
                value={editFixedPriceForm.percentage}
                onChange={(e) => setEditFixedPriceForm({ ...editFixedPriceForm, percentage: e.target.value })}
                placeholder="Enter percentage (1-100)"
                style={{ width: 150 }}
              />
              <span style={{ color: '#64748b' }}>%</span>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              {[10, 25, 50, 75, 100].map(pct => (
                <button
                  key={pct}
                  type="button"
                  className={`btn btn-sm ${String(editFixedPriceForm.percentage) === String(pct) ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setEditFixedPriceForm({ ...editFixedPriceForm, percentage: String(pct) })}
                >
                  {pct}%
                </button>
              ))}
            </div>
          </div>
          {editFixedPriceForm.percentage && (
            <div style={{ background: '#f0fdf4', padding: 12, borderRadius: 8, marginTop: 12 }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: '#16a34a' }}>
                Invoice Amount: ${((parseInt(editFixedPriceForm.percentage) / 100) * (editFixedPriceForm.total_payment || 0)).toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                {editFixedPriceForm.percentage}% of ${(editFixedPriceForm.total_payment || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </div>
            </div>
          )}
        </Modal>
      )}

      {editPieceRateModal && (
        <Modal
          title="Edit Piece Rate Submission"
          onClose={() => setEditPieceRateModal(null)}
          footer={
            <>
              <button className="btn btn-secondary" onClick={() => setEditPieceRateModal(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSavePieceRate}>Save Changes</button>
            </>
          }
        >
          <div style={{ background: '#f0f9ff', padding: 12, borderRadius: 8, marginBottom: 16 }}>
            <div style={{ fontSize: 13, color: '#0369a1', fontWeight: 600, marginBottom: 4 }}>
              {editPieceRateForm.po_line_number ? `Piece Rate — PO Line ${editPieceRateForm.po_line_number}` : 'Piece Rate Project'}
            </div>
            <div style={{ fontSize: 13, color: '#64748b' }}>
              Pay rate: <strong>${(editPieceRateForm.pay_rate || 0).toFixed(2)}/unit</strong>
              {editPieceRateForm.unit_price > 0 && (
                <> · Bill rate: <strong>${(editPieceRateForm.unit_price || 0).toFixed(2)}/unit</strong></>
              )}
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">Month *</label>
            <input
              className="form-input"
              type="month"
              value={editPieceRateForm.period_start ? editPieceRateForm.period_start.substring(0, 7) : ''}
              onChange={(e) => {
                const month = e.target.value;
                if (month) {
                  const [year, mon] = month.split('-');
                  const firstDay = `${year}-${mon}-01`;
                  const lastDay = new Date(parseInt(year), parseInt(mon), 0).toISOString().split('T')[0];
                  setEditPieceRateForm({ ...editPieceRateForm, period_start: firstDay, period_end: lastDay });
                }
              }}
            />
          </div>
          <div className="form-group">
            <label className="form-label">Units Produced *</label>
            <input
              className="form-input"
              type="number"
              step="1"
              min="1"
              value={editPieceRateForm.units}
              onChange={(e) => setEditPieceRateForm({ ...editPieceRateForm, units: e.target.value })}
              placeholder="Number of units"
              style={{ width: 150 }}
            />
          </div>
          {editPieceRateForm.units > 0 && (
            <div style={{ background: '#f0fdf4', padding: 12, borderRadius: 8, marginTop: 12 }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: '#16a34a' }}>
                Your Pay: ${(parseFloat(editPieceRateForm.units) * (editPieceRateForm.pay_rate || 0)).toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </div>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                {editPieceRateForm.units} units x ${(editPieceRateForm.pay_rate || 0).toFixed(2)}/unit
              </div>
            </div>
          )}
        </Modal>
      )}

      {modal === 'new' && (() => {
        const selectedProject = proxyProjects.find(p => String(p.id) === String(newForm.project_id));
        const isFixedPrice = selectedProject?.project_type === 'fixed_price';
        const isPieceRate = selectedProject?.project_type === 'piece_rate';
        const isMonthlyInstallment = isFixedPrice && selectedProject?.billing_method === 'monthly_installment';
        const isMonthly = !isFixedPrice && !isPieceRate && selectedProject?.requires_daily_logs === 0;
        const totalPayment = selectedProject?.total_payment || 0;
        const monthlyPay = selectedProject?.monthly_engineer_pay || 0;
        const calculatedAmount = isFixedPrice && !isMonthlyInstallment && newForm.percentage ? (parseInt(newForm.percentage) / 100) * totalPayment : 0;
        const billRate = selectedProject?.my_bill_rate || 0;
        const poAmount = selectedProject?.po_amount || 0;
        const amountAllocated = selectedProject?.amount_allocated || 0;
        const remainingBudget = poAmount - amountAllocated;
        const maxHoursAvailable = isMonthly && billRate > 0 && poAmount > 0
          ? Math.floor((remainingBudget / billRate) * 100) / 100
          : null;

        const payRate = selectedProject?.pay_rate || 0;
        const unitPrice = selectedProject?.unit_price || 0;

        const getModalTitle = () => {
          const suffix = actingAs ? ` for ${actingAs.name}` : '';
          if (isPieceRate) return 'New Piece Rate Submission' + suffix;
          if (isFixedPrice) return 'New Fixed Price Invoice' + suffix;
          if (isMonthly) return 'New Monthly Hours Entry' + suffix;
          return 'New Timesheet' + suffix;
        };

        return (
          <Modal
            title={getModalTitle()}
            onClose={() => setModal(null)}
            footer={
              <>
                <button className="btn btn-secondary" onClick={() => setModal(null)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleCreateTimesheet} disabled={saving}>
                  {saving ? 'Creating...' : isPieceRate ? 'Submit Units' : isFixedPrice ? 'Create Invoice' : isMonthly ? 'Submit Hours' : 'Create Timesheet'}
                </button>
              </>
            }
          >
            <form onSubmit={handleCreateTimesheet}>
              {error && <div className="alert alert-error">{error}</div>}
              <div className="form-group">
                <label className="form-label">Project *</label>
                <select
                  className="form-select"
                  value={newForm.project_id}
                  onChange={(e) => setNewForm({ ...newForm, project_id: e.target.value })}
                >
                  <option value="">Select a project...</option>
                  {proxyProjects.map((p) => {
                    const isFixed = p.project_type === 'fixed_price';
                    const isPR = p.project_type === 'piece_rate';
                    const budget = isFixed ? (p.total_cost || 0) : (p.po_amount || 0);
                    const used = isFixed ? (p.amount_claimed || 0) : (p.amount_allocated || p.amount_invoiced || 0);
                    const fullyUsed = budget > 0 && used >= budget;
                    const typeLabel = isPR ? '[Piece Rate]' : isFixed ? '[Fixed]' : p.requires_daily_logs === 0 ? '[Monthly]' : '';
                    return (
                      <option key={p.id} value={p.id} disabled={fullyUsed}>
                        {p.name} ({p.customer_name}) {typeLabel}{fullyUsed ? ' — FULLY USED' : ''}{getStartsLabel(p, getLocalToday()) ? ` — ${getStartsLabel(p, getLocalToday())}` : ''}
                      </option>
                    );
                  })}
                </select>
                {getStartsLabel(newFormProject, getLocalToday()) && (
                  <div className="form-hint" style={{ color: '#92400e' }}>
                    This PO opens for time on {formatAvailableFrom(newFormProject.available_from)}. You can't enter hours before that day.
                  </div>
                )}
                {isAdmin && !actingAs && (() => {
                  const sel = proxyProjects.find(p => String(p.id) === String(newForm.project_id));
                  if (!sel) return null;
                  const isFixed = sel.project_type === 'fixed_price';
                  const budget = isFixed ? (sel.total_cost || 0) : (sel.po_amount || 0);
                  const used = isFixed ? (sel.amount_claimed || 0) : (sel.amount_allocated || sel.amount_invoiced || 0);
                  if (budget > 0) {
                    const remaining = budget - used;
                    const pct = (used / budget * 100).toFixed(0);
                    return (
                      <div className="form-hint" style={{ color: remaining < budget * 0.1 ? '#dc2626' : '#64748b' }}>
                        {isFixed ? 'Project' : 'PO'} Balance: ${remaining.toLocaleString('en-US', { minimumFractionDigits: 2 })} remaining ({pct}% used)
                      </div>
                    );
                  }
                  return null;
                })()}
              </div>

              {isFixedPrice ? (
                <>
                  <div style={{ background: '#f0f9ff', padding: 12, borderRadius: 8, marginBottom: 16 }}>
                    <div style={{ fontSize: 13, color: '#0369a1', fontWeight: 600, marginBottom: 4 }}>
                      Fixed Price Project {isMonthlyInstallment ? '(Monthly Installment)' : ''}
                    </div>
                    <div style={{ fontSize: 13, color: '#64748b' }}>
                      {isMonthlyInstallment
                        ? <>Monthly payment: <strong>${monthlyPay.toLocaleString('en-US', { minimumFractionDigits: 2 })}</strong></>
                        : <>Your total payment for this project: <strong>${totalPayment.toLocaleString('en-US', { minimumFractionDigits: 2 })}</strong></>
                      }
                    </div>
                  </div>
                  <div className="form-row">
                    <div className="form-group">
                      <label className="form-label">Period Start *</label>
                      <input
                        className="form-input"
                        type="date"
                        value={newForm.period_start}
                        onChange={(e) => setNewForm({ ...newForm, period_start: e.target.value })}
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Period End *</label>
                      <input
                        className="form-input"
                        type="date"
                        value={newForm.period_end}
                        onChange={(e) => setNewForm({ ...newForm, period_end: e.target.value })}
                      />
                    </div>
                  </div>
                  {isMonthlyInstallment ? (
                    <div style={{ background: '#f0fdf4', padding: 12, borderRadius: 8, marginTop: 12 }}>
                      <div style={{ fontSize: 14, fontWeight: 600, color: '#16a34a' }}>
                        Amount: ${monthlyPay.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </div>
                      <div style={{ fontSize: 12, color: '#64748b' }}>
                        Fixed monthly installment
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="form-group">
                        <label className="form-label">Percentage to Invoice *</label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <input
                            className="form-input"
                            type="number"
                            min="1"
                            max="100"
                            step="1"
                            value={newForm.percentage}
                            onChange={(e) => setNewForm({ ...newForm, percentage: e.target.value })}
                            placeholder="Enter percentage (1-100)"
                            style={{ width: 150 }}
                          />
                          <span style={{ color: '#64748b' }}>%</span>
                        </div>
                        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                          {[10, 25, 50, 75, 100].map(pct => (
                            <button
                              key={pct}
                              type="button"
                              className={`btn btn-sm ${String(newForm.percentage) === String(pct) ? 'btn-primary' : 'btn-secondary'}`}
                              onClick={() => setNewForm({ ...newForm, percentage: String(pct) })}
                            >
                              {pct}%
                            </button>
                          ))}
                        </div>
                        <div className="form-hint">Select what percentage of your total payment to invoice</div>
                      </div>
                      {newForm.percentage && (
                        <div style={{ background: '#f0fdf4', padding: 12, borderRadius: 8, marginTop: 12 }}>
                          <div style={{ fontSize: 14, fontWeight: 600, color: '#16a34a' }}>
                            Invoice Amount: ${calculatedAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </div>
                          <div style={{ fontSize: 12, color: '#64748b' }}>
                            {newForm.percentage}% of ${totalPayment.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </>
              ) : isPieceRate ? (
                <>
                  {newFormPoLines.error && <div className="alert alert-error">{newFormPoLines.error}</div>}
                  {newFormPoLines.lines.length > 0 ? (
                    <PoLineUnitsPanel
                      lines={newFormPoLines.lines}
                      lineUnits={newForm.line_units || {}}
                      onUnitsChange={(lineNumber, value) => setNewForm({ ...newForm, line_units: { ...(newForm.line_units || {}), [lineNumber]: value } })}
                    />
                  ) : (
                  <div style={{ background: '#f0f9ff', padding: 12, borderRadius: 8, marginBottom: 16 }}>
                    <div style={{ fontSize: 13, color: '#0369a1', fontWeight: 600, marginBottom: 4 }}>
                      Piece Rate Project
                    </div>
                    <div style={{ fontSize: 13, color: '#64748b' }}>
                      Pay rate: <strong>${payRate.toFixed(2)}/unit</strong>
                      {unitPrice > 0 && (
                        <> · Bill rate: <strong>${unitPrice.toFixed(2)}/unit</strong></>
                      )}
                    </div>
                  </div>
                  )}
                  <div className="form-group">
                    <label className="form-label">Month *</label>
                    <input
                      className="form-input"
                      type="month"
                      value={newForm.period_start ? newForm.period_start.substring(0, 7) : ''}
                      onChange={(e) => {
                        const month = e.target.value;
                        if (month) {
                          const [year, mon] = month.split('-');
                          const firstDay = `${year}-${mon}-01`;
                          const lastDay = new Date(parseInt(year), parseInt(mon), 0).toISOString().split('T')[0];
                          setNewForm({ ...newForm, period_start: firstDay, period_end: lastDay });
                        }
                      }}
                    />
                  </div>
                  {newFormPoLines.lines.length === 0 && (
                  <div className="form-group">
                    <label className="form-label">Units Produced *</label>
                    <input
                      className="form-input"
                      type="number"
                      step="1"
                      min="1"
                      value={newForm.units}
                      onChange={(e) => setNewForm({ ...newForm, units: e.target.value })}
                      placeholder="Number of units"
                      style={{ width: 150 }}
                    />
                  </div>
                  )}
                  {newForm.units > 0 && newFormPoLines.lines.length === 0 && (
                    <div style={{ background: '#f0fdf4', padding: 12, borderRadius: 8, marginTop: 12 }}>
                      <div style={{ fontSize: 14, fontWeight: 600, color: '#16a34a' }}>
                        Your Pay: ${(parseFloat(newForm.units) * payRate).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </div>
                      <div style={{ fontSize: 12, color: '#64748b' }}>
                        {newForm.units} units x ${payRate.toFixed(2)}/unit
                      </div>
                    </div>
                  )}
                </>
              ) : isMonthly ? (() => {
                const hasOT = selectedProject?.overtime_type && selectedProject.overtime_type !== 'none';
                const otLabel = selectedProject?.overtime_type === 'daily_8' ? 'after 8 hours/day' : 'after 40 hours/week';
                return (
                <>
                  <div style={{ background: hasOT ? '#ede9fe' : '#fef3c7', padding: 12, borderRadius: 8, marginBottom: 16 }}>
                    <div style={{ fontSize: 13, color: hasOT ? '#6d28d9' : '#92400e', fontWeight: 600, marginBottom: 4 }}>
                      {hasOT ? 'Monthly Hours — Overtime Project' : 'Monthly Hours Project'}
                    </div>
                    <div style={{ fontSize: 13, color: '#64748b' }}>
                      {hasOT
                        ? `This project has overtime (${otLabel}). Enter your straight time and overtime hours separately.`
                        : "This project doesn't require daily time logs. Enter your total hours for the month."}
                    </div>
                  </div>
                  {maxHoursAvailable !== null && (
                    <div style={{ background: maxHoursAvailable <= 0 ? '#fef2f2' : '#f0fdf4', padding: 12, borderRadius: 8, marginBottom: 16, border: maxHoursAvailable <= 0 ? '1px solid #fca5a5' : '1px solid #86efac' }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: maxHoursAvailable <= 0 ? '#dc2626' : '#16a34a' }}>
                        {maxHoursAvailable <= 0
                          ? 'No hours available on this project. Please contact admin to get this resolved.'
                          : `Maximum hours available on this project: ${maxHoursAvailable}`}
                      </div>
                    </div>
                  )}
                  <div className="form-group">
                    <label className="form-label">Month *</label>
                    <input
                      className="form-input"
                      type="month"
                      value={newForm.period_start ? newForm.period_start.substring(0, 7) : ''}
                      onChange={(e) => {
                        const month = e.target.value;
                        if (month) {
                          const [year, mon] = month.split('-');
                          const firstDay = `${year}-${mon}-01`;
                          const lastDay = new Date(parseInt(year), parseInt(mon), 0).toISOString().split('T')[0];
                          setNewForm({ ...newForm, period_start: firstDay, period_end: lastDay, week_ending: lastDay });
                        }
                      }}
                    />
                  </div>
                  {hasOT ? (
                    <div className="form-row" style={{ display: 'flex', gap: 16 }}>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label className="form-label">Straight Time Hours *</label>
                        <input
                          className="form-input"
                          type="number"
                          step="0.25"
                          min="0"
                          value={newForm.monthly_hours}
                          onChange={(e) => setNewForm({ ...newForm, monthly_hours: e.target.value })}
                          placeholder="e.g., 160"
                          style={{ width: 150 }}
                        />
                        <div className="form-hint">Regular rate hours</div>
                      </div>
                      <div className="form-group" style={{ flex: 1 }}>
                        <label className="form-label">Overtime Hours</label>
                        <input
                          className="form-input"
                          type="number"
                          step="0.25"
                          min="0"
                          value={newForm.ot_hours}
                          onChange={(e) => setNewForm({ ...newForm, ot_hours: e.target.value })}
                          placeholder="e.g., 20"
                          style={{ width: 150 }}
                        />
                        <div className="form-hint">Hours at overtime rate</div>
                      </div>
                    </div>
                  ) : (
                    <div className="form-group">
                      <label className="form-label">Total Hours *</label>
                      <input
                        className="form-input"
                        type="number"
                        step="0.25"
                        min="0"
                        value={newForm.monthly_hours}
                        onChange={(e) => setNewForm({ ...newForm, monthly_hours: e.target.value })}
                        placeholder="e.g., 160"
                        style={{ width: 150 }}
                      />
                      <div className="form-hint">Total hours worked this month</div>
                    </div>
                  )}
                  <div className="form-group">
                    <label className="form-label">Description (optional)</label>
                    <input
                      className="form-input"
                      value={newForm.description}
                      onChange={(e) => setNewForm({ ...newForm, description: e.target.value })}
                      placeholder="Work performed this month..."
                    />
                  </div>
                </>
                );
              })() : (
                <div className="form-group">
                  <label className="form-label">Week Ending (Sunday) *</label>
                  <input
                    className="form-input"
                    type="date"
                    value={newForm.week_ending}
                    onChange={(e) => setNewForm({ ...newForm, week_ending: snapToSunday(e.target.value) })}
                  />
                  <div className="form-hint">Date will automatically adjust to the nearest Sunday</div>
                </div>
              )}
            </form>
          </Modal>
        );
      })()}
    </div>
  );
}
