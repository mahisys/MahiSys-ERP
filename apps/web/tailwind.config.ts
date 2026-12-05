import type { Config } from 'tailwindcss';

/**
 * Tailwind is configured ONLY from design/app.css tokens: the colour, font and radius
 * scales are replaced (not extended), so a class like `bg-red-500` does not exist and no
 * new hex value can slip in. Preflight is off because app.css carries its own reset.
 * Component looks come from the app.css classes in @mahisys/ui/src/styles.css; Tailwind
 * is used for layout utilities only.
 */
const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', '../../packages/ui/src/**/*.{ts,tsx}'],
  corePlugins: { preflight: false },
  theme: {
    colors: {
      transparent: 'transparent',
      white: '#fff',
      deep: '#0B1D66',
      'side-end': '#081650',
      indigo: '#1800AD',
      'indigo-light': '#3B2FD9',
      cyan: '#3DE2E5',
      page: '#F3F5FB',
      line: '#E4E8F3',
      'line-soft': '#EEF1F8',
      ink: '#141A33',
      muted: '#6B7499',
      success: '#12A46B',
      danger: '#E0364C',
      warning: '#C77700',
    },
    fontFamily: {
      heading: ['Space Grotesk', 'Inter', 'sans-serif'],
      sans: ['Inter', 'sans-serif'],
    },
    borderRadius: { none: '0', sm: '6px', DEFAULT: '10px', lg: '16px', full: '9999px' },
    extend: {},
  },
  plugins: [],
};
export default config;
