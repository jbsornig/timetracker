import { buildPayrollSummary, getRegularPaidUserIds, isPayable } from './payroll-summary';

const dewey = { user_id: 79, engineer_name: 'Dewey Keener', engineer_id: 'ENG-036' };
const ann = { user_id: 1, engineer_name: 'Ann', engineer_id: 'ENG-001' };
const regularPayment = { ...dewey, payment_id: 416, amount: 2035, payment_date: '2026-12-24', timesheet_ids: [] };
const secondPayment = { ...dewey, payment_id: 420, amount: 1485, payment_date: '2026-12-28', timesheet_ids: [1859] };
const owed = { user_id: 79, engineer_name: 'Dewey Keener', timesheet_ids: [1859], rows: [{ ...dewey, total_hours: 13.5, total_pay: 1485, owed_after_payment: true }] };

const build = (overrides) => buildPayrollSummary({
  payrollRows: [], paidForPeriod: [], owedAfterPayment: [], unclearedAdvances: [], pendingAdjustments: [], ...overrides,
});

describe('buildPayrollSummary', () => {
  it('shows a paid engineer who is still owed as a PAID row and a payable row', () => {
    const [paid, unpaid] = build({ paidForPeriod: [regularPayment], owedAfterPayment: [owed] });
    expect(paid).toMatchObject({ is_paid: true, paid_amount: 2035, payment_id: 416 });
    expect(unpaid).toMatchObject({ is_paid: false, total_hours: 13.5, total_pay: 1485, owed_timesheet_ids: [1859] });
    expect(isPayable(paid)).toBe(false);
    expect(isPayable(unpaid)).toBe(true);
  });

  it('shows every payment recorded for the period on its own row', () => {
    const rows = build({ paidForPeriod: [regularPayment, secondPayment] });
    expect(rows.map((r) => r.paid_amount)).toEqual([2035, 1485]);
    expect(rows[1].paid_timesheet_ids).toEqual([1859]);
  });

  it('ignores regular rows, such as holiday pay, for an engineer already paid', () => {
    const rows = build({ payrollRows: [{ ...dewey, total_hours: 8, total_pay: 400, is_holiday_pay: true }], paidForPeriod: [regularPayment] });
    expect(rows).toHaveLength(1);
    expect(rows[0].is_paid).toBe(true);
  });

  it('makes the regular pay owed again when only the second payment is left', () => {
    const rows = build({ payrollRows: [{ ...dewey, total_hours: 18.5, total_pay: 2035 }], paidForPeriod: [secondPayment] });
    expect(rows.map((r) => [r.is_paid, r.is_paid ? r.paid_amount : r.total_pay])).toEqual([[true, 1485], [false, 2035]]);
  });

  it('adds up work, holiday, carried and late pay, then takes off advances and adjustments', () => {
    const [row] = build({
      payrollRows: [
        { ...ann, total_hours: 10, total_pay: 1000 },
        { ...ann, total_hours: 8, total_pay: 400, is_holiday_pay: true },
        { ...ann, total_hours: 2, total_pay: 200, is_carry_forward: true, carry_start: '2026-11-29', carry_end: '2026-11-30' },
        { ...ann, total_hours: 1, total_pay: 100, is_carry_forward: true, late_timesheet_id: 5 },
      ],
      unclearedAdvances: [{ ...ann, amount: 300 }],
      pendingAdjustments: [{ ...ann, amount: -50 }],
    });
    expect(row).toMatchObject({
      total_hours: 13, holiday_hours: 8, holiday_pay: 400, gross_pay: 1700, advance_deduction: 300, adjustment_deduction: 50,
      total_pay: 1350, carry_hours: 2, carry_pay: 200, carry_start: '2026-11-29', late_timesheet_ids: [5], late_pay: 100,
    });
  });

  it('never goes below zero and sorts by name', () => {
    const rows = build({
      payrollRows: [{ ...dewey, total_pay: 100 }, { ...ann, total_pay: 100 }],
      unclearedAdvances: [{ ...ann, amount: 300 }],
    });
    expect(rows.map((r) => [r.engineer_name, r.total_pay])).toEqual([['Ann', 0], ['Dewey Keener', 100]]);
  });
});

describe('getRegularPaidUserIds', () => {
  it('counts only the regular payroll payment', () => {
    expect([...getRegularPaidUserIds([regularPayment, secondPayment])]).toEqual([79]);
    expect([...getRegularPaidUserIds([secondPayment])]).toEqual([]);
  });
});
