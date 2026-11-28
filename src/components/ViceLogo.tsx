import React from 'react';

interface ViceLogoProps {
  size?: number;
  className?: string;
}

/**
 * Geometric split-chevron "V" emblem for Vice Terminal.
 * Minimal, razor-sharp, Rider-inspired precision mark.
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
        <linearGradient id={`vice-bg-${uid}`} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#262930" />
          <stop offset="100%" stopColor="#141519" />
        </linearGradient>
        <linearGradient id={`vice-left-${uid}`} x1="14" y1="14" x2="34" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#7aa8ff" />
          <stop offset="100%" stopColor="#3d74e8" />
        </linearGradient>
        <linearGradient id={`vice-right-${uid}`} x1="50" y1="14" x2="32" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#e2a874" />
          <stop offset="100%" stopColor="#b87846" />
        </linearGradient>
      </defs>

      {/* Rounded dark chassis */}
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="14"
        fill={`url(#vice-bg-${uid})`}
        stroke="rgba(255,255,255,0.14)"
        strokeWidth="2"
      />

      {/* Left chevron arm (AGY / Primary cool steel-blue) */}
      <path
        d="M14.5 16H24.2L32.8 40.5L28 49.5L14.5 16Z"
        fill={`url(#vice-left-${uid})`}
      />

      {/* Right chevron arm (Claude warm bronze-sand) */}
      <path
        d="M49.5 16H39.8L31.4 39.8L35.4 49.5L49.5 16Z"
        fill={`url(#vice-right-${uid})`}
      />

      {/* Subtle terminal prompt underscore */}
      <rect x="26" y="52.5" width="12" height="2.8" rx="1.4" fill="rgba(226, 232, 240, 0.55)" />
    </svg>
  );
};
