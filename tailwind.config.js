/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        'steam-bg': '#1a1510',
        'steam-surface': '#2a1f14',
        'steam-panel': '#231a0f',
        'steam-border': '#4a3520',
        'steam-copper': '#b87333',
        'steam-bronze': '#cd7f32',
        'steam-amber': '#ffbf00',
        'steam-gold': '#ffd700',
        'steam-text': '#e8d5b7',
        'steam-muted': '#a8927b',
        'steam-error': '#e05a47',
        'steam-warning': '#e59838',
        'steam-success': '#27ae60',
        'steam-info': '#2980b9',
      },
      fontFamily: {
        'mono': ['JetBrains Mono', 'Fira Code', 'Consolas', 'monospace'],
      }
    },
  },
  plugins: [],
}
