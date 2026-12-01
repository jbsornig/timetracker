import React from 'react';

// A settings field for a secret the page never gets back from the server. Shows what is
// saved; typing a new value replaces it on Save, and leaving it blank keeps it.

export default function SecretSettingInput({ value, onChange, savedLabel, placeholder, type = 'password', style }) {
  return (
    <>
      <input
        className="form-input"
        type={type}
        autoComplete="off"
        value={value}
        onChange={onChange}
        placeholder={savedLabel ? `${savedLabel} (saved - leave blank to keep)` : placeholder}
        style={style}
      />
      {savedLabel && !value && (
        <div style={{ color: '#10b981', fontSize: 12, marginTop: 4 }}>✓ Saved</div>
      )}
      {value && (
        <div style={{ color: '#f59e0b', fontSize: 12, marginTop: 4 }}>
          {savedLabel ? 'Will replace the saved one when you save' : 'Will be saved when you save'}
        </div>
      )}
    </>
  );
}
