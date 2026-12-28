// Rows for "Payment Summary by Engineer" on the payroll report.
//
// An engineer can have several rows: one PAID row per payment already recorded for the
// period, plus one unpaid row for whatever is still owed. Only one row per engineer is ever
// unpaid, so ticking engineers by name stays unambiguous.

function sumByEngineer(items) {
  return items.reduce((totals, item) => ({
    ...totals, [item.engineer_name]: (totals[item.engineer_name] || 0) + Math.abs(item.amount),
  }), {});
}

// The regular payroll for the period, not a second payment for timesheets approved later
export function getRegularPaidUserIds(paidForPeriod) {
  return new Set(paidForPeriod.filter((paid) => !(paid.timesheet_ids?.length > 0)).map((paid) => paid.user_id));
}

export function isPayable(row) {
  return !row.is_paid && (row.total_pay > 0 || row.advance_deduction > 0);
}

export function buildPayrollSummary({ payrollRows, paidForPeriod, owedAfterPayment = [], unclearedAdvances, pendingAdjustments }) {
  const advances = sumByEngineer(unclearedAdvances);
  const adjustments = sumByEngineer(pendingAdjustments);
  const regularPaidIds = getRegularPaidUserIds(paidForPeriod);

  const regularRows = [...groupByUser(payrollRows.filter((row) => !regularPaidIds.has(row.user_id))).values()]
    .map((rows) => toUnpaidRow(rows, advances, adjustments));
  const owedRows = owedAfterPayment.map((owed) => ({
    ...toUnpaidRow(owed.rows, advances, adjustments),
    key: `owed-${owed.user_id}`,
    owed_timesheet_ids: owed.timesheet_ids,
  }));

  return [...paidForPeriod.map(toPaidRow), ...regularRows, ...owedRows]
    .sort((a, b) => a.engineer_name.localeCompare(b.engineer_name));
}

function groupByUser(rows) {
  return rows.reduce((groups, row) => groups.set(row.user_id, [...(groups.get(row.user_id) || []), row]), new Map());
}

function sum(rows, field) {
  return rows.reduce((total, row) => total + (row[field] || 0), 0);
}

function toUnpaidRow(rows, advances, adjustments) {
  const [first] = rows;
  const holiday = rows.filter((row) => row.is_holiday_pay);
  const late = rows.filter((row) => row.late_timesheet_id);
  const carried = rows.filter((row) => row.is_carry_forward && !row.late_timesheet_id);
  const grossPay = sum(rows, 'total_pay');
  const advanceDeduction = advances[first.engineer_name] || 0;
  const adjustmentDeduction = adjustments[first.engineer_name] || 0;
  const delayed = rows.find((row) => row.pay_period_start) || {};
  return {
    key: `unpaid-${first.user_id}`,
    is_paid: false,
    engineer_name: first.engineer_name,
    engineer_id: first.engineer_id,
    user_id: first.user_id,
    total_hours: sum(rows.filter((row) => !row.is_holiday_pay), 'total_hours'),
    gross_pay: grossPay,
    total_pay: Math.max(0, grossPay - advanceDeduction - adjustmentDeduction),
    holiday_hours: sum(holiday, 'total_hours'),
    holiday_pay: sum(holiday, 'total_pay'),
    advance_deduction: advanceDeduction,
    adjustment_deduction: adjustmentDeduction,
    pay_delay_months: delayed.pay_delay_months || 0,
    pay_period_label: delayed.pay_period_label || null,
    pay_period_start: delayed.pay_period_start || null,
    pay_period_end: delayed.pay_period_end || null,
    ...(late.length > 0 && {
      late_timesheet_ids: late.map((row) => row.late_timesheet_id),
      late_hours: sum(late, 'total_hours'),
      late_pay: sum(late, 'total_pay'),
    }),
    ...(carried.length > 0 && {
      carry_hours: sum(carried, 'total_hours'),
      carry_pay: sum(carried, 'total_pay'),
      carry_start: carried[0].carry_start,
      carry_end: carried[0].carry_end,
    }),
  };
}

function toPaidRow(paid) {
  return {
    key: `paid-${paid.payment_id}`,
    is_paid: true,
    engineer_name: paid.engineer_name,
    engineer_id: paid.engineer_id,
    user_id: paid.user_id,
    total_hours: 0,
    gross_pay: 0,
    total_pay: 0,
    holiday_hours: 0,
    holiday_pay: 0,
    advance_deduction: 0,
    adjustment_deduction: 0,
    paid_amount: paid.amount,
    payment_id: paid.payment_id,
    paid_payment_date: paid.payment_date,
    paid_timesheet_ids: paid.timesheet_ids || [],
    pay_delay_months: 0,
    pay_period_label: null,
    pay_period_start: paid.pay_period_start || null,
    pay_period_end: paid.pay_period_end || null,
  };
}
