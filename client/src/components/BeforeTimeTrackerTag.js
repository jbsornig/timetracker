import React from 'react';

// Marks an imported payment for work done before timesheets were kept in the app
export default function BeforeTimeTrackerTag({ payment }) {
  if (!payment.before_timetracker) return null;
  return (
    <span className="badge" style={{ marginLeft: 8, background: '#f1f5f9', color: '#475569', whiteSpace: 'nowrap', textTransform: 'none' }}>
      Before TimeTracker
    </span>
  );
}
