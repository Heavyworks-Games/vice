import React from 'react';
import type { ToolKind } from '../shared/types';

interface IconProps {
  size?: number;
  className?: string;
}

/** Minimal Claude starburst glyph */
export const ClaudeIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-label="Claude"
  >
    <path
      d="M12 2.2L13.75 8.65L19.4 5.15L15.65 10.6L21.9 12.2L15.55 13.75L19.15 19.3L13.6 15.65L12 21.8L10.4 15.65L4.85 19.3L8.45 13.75L2.1 12.2L8.35 10.6L4.6 5.15L10.25 8.65L12 2.2Z"
      fill="currentColor"
    />
  </svg>
);

/** Antigravity (AGY): bold solid "A" with a spark — reads clearly at 12px */
export const AgyIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-label="AGY"
  >
    <path
      fillRule="evenodd"
      clipRule="evenodd"
      d="M10.2 3.2H13.8L20.6 21H16.5L15.05 17H8.95L7.5 21H3.4L10.2 3.2ZM10.2 13.6H13.8L12 8.5L10.2 13.6Z"
      fill="currentColor"
    />
    <circle cx="19.6" cy="4.4" r="2.1" fill="currentColor" />
  </svg>
);

/** OpenAI Codex: solid hexagon with cut-out code brackets "< >" (distinct from the shell ">_") */
export const CodexIcon: React.FC<IconProps> = ({ size = 14, className }) => {
  const maskId = `codex-cut-${React.useId().replace(/:/g, '')}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-label="Codex"
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
          <rect width="24" height="24" fill="white" />
          <path
            d="M10 8.4L6.9 12L10 15.6M14 8.4L17.1 12L14 15.6"
            stroke="black"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </mask>
      </defs>
      <path
        d="M10.6 2.55C11.47 2.05 12.53 2.05 13.4 2.55L19.6 6.13C20.47 6.63 21 7.55 21 8.55V15.45C21 16.45 20.47 17.37 19.6 17.87L13.4 21.45C12.53 21.95 11.47 21.95 10.6 21.45L4.4 17.87C3.53 17.37 3 16.45 3 15.45V8.55C3 7.55 3.53 6.63 4.4 6.13L10.6 2.55Z"
        fill="currentColor"
        mask={`url(#${maskId})`}
      />
    </svg>
  );
};

/** Shell: bold prompt ">_" */
export const ShellIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-label="Shell"
  >
    <path
      d="M4.5 6.5L10.5 12L4.5 17.5"
      stroke="currentColor"
      strokeWidth="2.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M12.5 18H19.5" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
  </svg>
);

export const ToolLogo: React.FC<{ tool: ToolKind; size?: number; colored?: boolean }> = ({
  tool,
  size = 13,
  colored = true,
}) => {
  const color = !colored
    ? 'currentColor'
    : tool === 'claude'
      ? 'var(--accent-claude)'
      : tool === 'agy'
        ? 'var(--accent-agy)'
        : tool === 'codex'
          ? 'var(--accent-codex)'
          : 'var(--accent-shell)';

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        color,
        flexShrink: 0,
      }}
    >
      {tool === 'claude' ? (
        <ClaudeIcon size={size} />
      ) : tool === 'agy' ? (
        <AgyIcon size={size} />
      ) : tool === 'codex' ? (
        <CodexIcon size={size} />
      ) : (
        <ShellIcon size={size} />
      )}
    </span>
  );
};
