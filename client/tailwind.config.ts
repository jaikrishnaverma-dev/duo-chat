/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        accent: {
          DEFAULT: '#E06D53',
          hover: '#D25A3F',
          soft: 'rgba(224, 109, 83, 0.14)',
        },
        surface: {
          dark: '#0E0F12',
          card: '#17191E',
          elevated: '#20232A',
          partner: '#22252C',
          light: '#F7F6F3',
          lightCard: '#FFFFFF',
          lightPartner: '#ECEAE5',
        },
      },
      keyframes: {
        popSpring: {
          '0%': { transform: 'scale(0.65)', opacity: '0' },
          '60%': { transform: 'scale(1.12)', opacity: '1' },
          '100%': { transform: 'scale(1)', opacity: '1' },
        },
        dotBounce: {
          '0%, 60%, 100%': { transform: 'translateY(0)', opacity: '0.45' },
          '30%': { transform: 'translateY(-4px)', opacity: '1' },
        },
      },
      animation: {
        'pop-spring': 'popSpring 220ms cubic-bezier(0.34, 1.56, 0.64, 1)',
        'dot-1': 'dotBounce 1.2s infinite ease-in-out 0ms',
        'dot-2': 'dotBounce 1.2s infinite ease-in-out 180ms',
        'dot-3': 'dotBounce 1.2s infinite ease-in-out 360ms',
      },
    },
  },
  plugins: [],
};
