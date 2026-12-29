/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./public/**/*.html', './public/assets/**/*.js'],
  theme: {
    extend: {
      colors: {
        accent: {
          DEFAULT: 'rgb(var(--accent-rgb) / <alpha-value>)',
          hover: 'rgb(var(--accent-hover-rgb) / <alpha-value>)',
          fg: 'var(--accent-fg)',
        },
        carbon: {
          950: '#141211',
          900: '#1c1917',
          850: '#24201e',
          800: '#2c2825',
          700: '#3d3733',
          600: '#524b46',
          500: '#706862',
          400: '#9e958e',
          300: '#d6cfc8',
          200: '#e8e3dd',
          100: '#f3efe9',
          50: '#faf8f5',
        },
      },
      fontFamily: {
        display: [
          '"Newsreader"',
          'Georgia',
          'Cambria',
          '"Times New Roman"',
          'Times',
          'serif',
        ],
        sans: [
          '"DM Sans"',
          'ui-sans-serif',
          'system-ui',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'Roboto',
          'sans-serif',
        ],
        mono: [
          '"JetBrains Mono"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Monaco',
          'Consolas',
          'monospace',
        ],
      },
    },
  },
  plugins: [],
};
