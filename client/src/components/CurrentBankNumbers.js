import React from 'react';

// The saved routing and account numbers: last 4 digits until Show is clicked
export default function CurrentBankNumbers({ routing, account, isShown, onToggle }) {
  return (
    <div style={{ fontSize: 12, color: '#64748b', marginBottom: 8, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
      <span>Current: Routing <strong>{routing}</strong> / Account <strong>{account}</strong></span>
      <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: 11, padding: '2px 8px' }} onClick={onToggle}>
        {isShown ? 'Hide' : 'Show'}
      </button>
    </div>
  );
}
