import React from 'react';

interface ViceLogoProps {
  size?: number;
  className?: string;
}

/**
 * The Vice "Crew" mark: a V of three linked agents, the lead at the bottom.
 * Same drawing as assets/icon.svg (the app icon), at 1/8 scale.
 */
export const ViceLogo: React.FC<ViceLogoProps> = ({ size = 22, className }) => {
  const uid = React.useId().replace(/:/g, '');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-label="Vice Logo"
    >
      <defs>
        <linearGradient id={`vice-bg-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1f2530" />
          <stop offset="100%" stopColor="#0e1116" />
        </linearGradient>
        <linearGradient id={`vice-blue-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#9dbcff" />
          <stop offset="100%" stopColor="#4f7df0" />
        </linearGradient>
        <linearGradient id={`vice-amber-${uid}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f5c196" />
          <stop offset="100%" stopColor="#d4874f" />
        </linearGradient>
        <linearGradient id={`vice-link-${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#58667f" />
          <stop offset="100%" stopColor="#3b4558" />
        </linearGradient>
      </defs>

      <rect x="2" y="2" width="60" height="60" rx="14" fill={`url(#vice-bg-${uid})`} />
      <rect
        x="2.25"
        y="2.25"
        width="59.5"
        height="59.5"
        rx="13.75"
        stroke="#ffffff"
        strokeOpacity="0.16"
        strokeWidth="0.5"
      />
      <path
        d="M18.5 19.75 L32 44 L45.5 19.75"
        stroke={`url(#vice-link-${uid})`}
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="18.5" cy="19.75" r="7.25" fill={`url(#vice-blue-${uid})`} />
      <circle cx="45.5" cy="19.75" r="7.25" fill={`url(#vice-amber-${uid})`} />
      <circle cx="32" cy="44" r="8.75" fill="#e8eef5" />
      <circle cx="32" cy="44" r="3" fill="#10141a" />
    </svg>
  );
};
