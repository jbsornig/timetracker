import { addIncludedLateRows, toggleLateTimesheet, getLateTimesheetStatus } from './late-timesheets';

const sam = { user_id: 72, engineer_name: 'Sam Fox', late_timesheet_id: 1644, total_pay: 22040 };
const rob = { user_id: 64, engineer_name: 'Rob Kinnie', late_timesheet_id: 1085, total_pay: 7762.5 };
const regular = { user_id: 1, engineer_name: 'Ann', total_pay: 500 };

describe('addIncludedLateRows', () => {
  it('adds only the late timesheets that were ticked', () => {
    expect(addIncludedLateRows([regular], [sam, rob], [1644])).toEqual([regular, sam]);
  });

  it('adds nothing when none are ticked', () => {
    expect(addIncludedLateRows([regular], [sam, rob], [])).toEqual([regular]);
  });

  it('leaves out an engineer already paid for this period', () => {
    expect(addIncludedLateRows([regular], [sam], [1644], new Set([72]))).toEqual([regular]);
  });
});

describe('toggleLateTimesheet', () => {
  it('ticks and unticks without changing the original list', () => {
    const original = [1085];
    expect(toggleLateTimesheet(original, 1644)).toEqual([1085, 1644]);
    expect(toggleLateTimesheet(original, 1085)).toEqual([]);
    expect(original).toEqual([1085]);
  });
});

describe('getLateTimesheetStatus', () => {
  it('can be added unless the engineer is already paid for this period', () => {
    expect(getLateTimesheetStatus(sam, new Set())).toBe('available');
    expect(getLateTimesheetStatus(sam, new Set([72]))).toBe('engineer-paid');
  });
});
