/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        'steam-bg': '#1e1b18',
        'steam-surface': '#2e2924',
        'steam-panel': '#25211d',
        'steam-border': '#413931',
        'steam-copper': '#b67b50',
        'steam-bronze': '#c4885a',
        'steam-amber': '#D49A6A',
        'steam-gold': '#dfb088',
        'steam-text': '#CFC2AE',
        'steam-muted': '#9E978B',
        'steam-error': '#d96b5a',
        'steam-warning': '#D49A6A',
        'steam-success': '#55a87a',
        'steam-info': '#6b9ec4',
      },
      fontFamily: {
        'mono': ['JetBrains Mono', 'Fira Code', 'Consolas', 'monospace'],
      }
    },
  },
  plugins: [],
}
