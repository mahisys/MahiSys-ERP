'use client';
import { useMemo } from 'react';
import qrcode from 'qrcode-generator';

/** Signed-QR renderer (SVG modules in the primary text token on white). */
export function QrCode({ value, size = 132, label = 'Signed QR code of the e-invoice' }: { value: string; size?: number; label?: string }) {
  const cells = useMemo(() => {
    const qr = qrcode(0, value.length > 120 ? 'L' : 'M');
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    const dark: [number, number][] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) dark.push([r, c]);
    return { n, dark };
  }, [value]);
  return (
    <svg width={size} height={size} viewBox={`-2 -2 ${cells.n + 4} ${cells.n + 4}`} role="img" aria-label={label} style={{ flex: 'none', border: '1px solid #E4E8F3', background: '#fff' }} shapeRendering="crispEdges">
      {cells.dark.map(([r, c]) => (
        <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#141A33" />
      ))}
    </svg>
  );
}
