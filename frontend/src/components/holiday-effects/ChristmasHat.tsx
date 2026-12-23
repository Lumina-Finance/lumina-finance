/**
 * Draws the small hat a profile picture wears over Christmas, sized and tilted against that picture
 */
export function ChristmasHat() {
  return (
    <svg viewBox="0 0 34 25" className="app-christmas-hat" data-testid="christmas-hat" aria-hidden>
      <path
        d="M5 19C6 9 13 2 21 3C27 4 30 9 30.5 14C27.5 11 25 10.5 23 11C24.5 14 25 17 25 19Z"
        fill="var(--app-christmas-hat)"
      />
      <rect x="2" y="17" width="26" height="6.5" rx="3.25" className="app-christmas-hat-trim" />
      <circle cx="30" cy="15.5" r="3" className="app-christmas-hat-trim" />
    </svg>
  )
}
