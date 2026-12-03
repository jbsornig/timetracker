import React from 'react';

// A table header cell you can click to sort by that column. Clicking again reverses it.
// The arrow shows the current direction; inactive columns show a faint arrow on hover.

const ARROWS = { asc: '▲', desc: '▼' };

export default function SortableHeader({ label, sortKey, sort, onSort, style }) {
  const isActive = sort.key === sortKey;
  const ariaSort = isActive ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none';
  return (
    <th style={style} aria-sort={ariaSort}>
      <button
        type="button"
        className={`sortable-header${isActive ? ' sortable-header-active' : ''}`}
        onClick={() => onSort(sortKey)}
        title={`Sort by ${label}`}
      >
        {label}
        <span className="sortable-header-arrow" aria-hidden="true">
          {isActive ? ARROWS[sort.direction] : '▲'}
        </span>
      </button>
    </th>
  );
}
