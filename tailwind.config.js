const palette = require("./tailwind.palette.cjs");

const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;
const pair = (name) => ({ DEFAULT: token(name), foreground: token(`${name}-foreground`) });

/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ["class"],
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"IBM Plex Sans Variable"', '"Segoe UI"', "Roboto", "Arial", "sans-serif"],
        display: ['"Exo 2 Variable"', '"IBM Plex Sans Variable"', '"Segoe UI"', "Arial", "sans-serif"],
        mono: ['"IBM Plex Mono"', "Consolas", "Menlo", "monospace"],
      },
      // Полни површини (bg-*, ring-*, преливи). Текст и линии имаат свои вредности подолу.
      colors: {
        ...palette.scales("bg"),
        border: token("border"),
        input: token("input"),
        ring: token("ring"),
        background: token("background"),
        foreground: token("foreground"),
        primary: { ...pair("primary"), hover: token("primary-hover") },
        secondary: pair("secondary"),
        destructive: pair("destructive"),
        muted: pair("muted"),
        accent: pair("accent"),
        popover: pair("popover"),
        card: pair("card"),
        success: pair("success"),
        warning: pair("warning"),
        info: pair("info"),
        sidebar: {
          DEFAULT: token("sidebar-background"),
          foreground: token("sidebar-foreground"),
          primary: token("sidebar-primary"),
          "primary-foreground": token("sidebar-primary-foreground"),
          accent: token("sidebar-accent"),
          "accent-foreground": token("sidebar-accent-foreground"),
          border: token("sidebar-border"),
          ring: token("sidebar-ring"),
          muted: token("sidebar-muted"),
        },
      },
      textColor: {
        ...palette.scales("ink"),
        // истата намена, но доволно темна (односно светла) за текст
        primary: { DEFAULT: token("primary-ink"), foreground: token("primary-foreground") },
        destructive: { DEFAULT: token("destructive-ink"), foreground: token("destructive-foreground") },
        success: { DEFAULT: token("success-ink"), foreground: token("success-foreground") },
        warning: { DEFAULT: token("warning-ink"), foreground: token("warning-foreground") },
        info: { DEFAULT: token("info-ink"), foreground: token("info-foreground") },
      },
      borderColor: palette.scales("line"),
      // „Бело“ е листот хартија: во темна тема е темна картичка. Белиот текст (text-white) останува бел.
      backgroundColor: { white: token("card") },
      gradientColorStops: { white: token("card") },
      borderRadius: {
        xl: "calc(var(--radius) + 2px)",
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
        xs: "calc(var(--radius) - 6px)",
      },
      boxShadow: {
        xs: "0 1px 1px 0 rgb(34 14 34 / 0.05)",
        sm: "0 1px 2px 0 rgb(34 14 34 / 0.08)",
        DEFAULT: "0 1px 3px 0 rgb(34 14 34 / 0.10)",
        md: "0 4px 14px -4px rgb(34 14 34 / 0.16)",
        lg: "0 14px 36px -10px rgb(34 14 34 / 0.26)",
        xl: "0 24px 60px -16px rgb(34 14 34 / 0.34)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        "caret-blink": {
          "0%,70%,100%": { opacity: "1" },
          "20%,50%": { opacity: "0" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "caret-blink": "caret-blink 1.25s ease-out infinite",
      },
    },
  },
  plugins: [
    require("tailwindcss-animate"),
    ({ addBase }) => addBase({ ":root": palette.vars("light"), ".dark": palette.vars("dark") }),
    // temper: боите што ги добива челикот кога се загрева, потпис на изгледот. Само за тенки линии.
    ({ addComponents }) => addComponents({
      ".temper": { backgroundImage: "linear-gradient(90deg, #ecc26a 0%, #cd8a34 18%, #9c4d3a 35%, #71365f 51%, #4b4b98 68%, #3d71b8 84%, #8fbce8 100%)" },
    }),
  ],
}
