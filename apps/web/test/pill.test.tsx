import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Pill, StatusPill, statusTone, activeNav } from '@mahisys/ui';

describe('Pill', () => {
  it('always shows a word with the token colour class', () => {
    render(<Pill tone="r">Late 2 days · escalated</Pill>);
    const el = screen.getByText('Late 2 days · escalated');
    expect(el.className).toBe('pill pr');
  });
  it('refuses to render colour without a word', () => {
    expect(() => render(<Pill tone="g">{'  '}</Pill>)).toThrow(/word/);
  });
  it('maps status codes to a word and tone', () => {
    render(<StatusPill status="partially_dispatched" />);
    expect(screen.getByText('Partially dispatched').className).toBe('pill pa');
    expect(statusTone('rejected')).toBe('r');
    expect(statusTone('released')).toBe('g');
    expect(statusTone('something_new')).toBe('n');
  });
});

describe('nav', () => {
  it('highlights the longest matching section', () => {
    expect(activeNav('/')).toBe('/');
    expect(activeNav('/sales/orders/123')).toBe('/sales');
    expect(activeNav('/einvoice/abc')).toBe('/einvoice');
    expect(activeNav('/workflows')).toBe('/workflows');
  });
});
