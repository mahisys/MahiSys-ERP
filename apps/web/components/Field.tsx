'use client';
import type { ReactNode } from 'react';

/** Labelled form control wrapper (form controls, SPEC §13.4). */
export function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <label className="lbl" htmlFor={id}>
        {label}
      </label>
      {children}
    </div>
  );
}

export function Select({ id, value, onChange, options, placeholder }: { id: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; placeholder?: string }) {
  return (
    <select id={id} className="inp" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{placeholder ?? 'Choose…'}</option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
