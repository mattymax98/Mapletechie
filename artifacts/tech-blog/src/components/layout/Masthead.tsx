export function Masthead({ className = "" }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={`h-9 w-auto text-[#171C1B] dark:text-[#F9F5EB] ${className}`} width="335" height="64" viewBox="0 0 335 64">
      <title>Mapletechie</title>
      <g transform="translate(1 4) scale(.56)">
        <path fill="#D35828" d="M50 2 62 24 73 21 65 47 80 35 82 44 99 41 92 56 98 60 74 77 77 86 53 83 53 98 45 98 47 79 Q32 74 14 81 L10 67 Q31 70 54 80 Q45 54 11 49 L15 63 11 62 2 41 21 45 24 35 34 46 28 21 40 25Z M18 55 L20 64 Q37 67 51 76 Q35 59 18 55Z" fillRule="evenodd" />
      </g>
      <text x="69" y="47" fill="currentColor" fontFamily="Georgia, DejaVu Serif, serif" fontSize="42" letterSpacing="-2.5" fontWeight="bold">Mapletechie</text>
    </svg>
  );
}
