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

/** Minimal Antigravity (AGY) orbital-A glyph */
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
      d="M12 3L4.2 20.2H7.9L9.85 15.6H14.15L16.1 20.2H19.8L12 3ZM10.95 12.6L12 9.95L13.05 12.6H10.95Z"
      fill="currentColor"
    />
    <path
      d="M4.5 14.8C7.8 12.3 16.2 10.2 20.5 10.9"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      opacity="0.7"
    />
  </svg>
);

/** Minimal OpenAI Codex hexagon-knot glyph */
export const CodexIcon: React.FC<IconProps> = ({ size = 14, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-label="Codex"
  >
    <path
      d="M12 2.6L19.9 7.15V16.25L12 20.8L4.1 16.25V7.15L12 2.6Z"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
    />
    <path
      d="M9.4 9.2L6.8 11.8L9.4 14.4M14.6 9.2L17.2 11.8L14.6 14.4M12.9 8.6L11.1 15"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** Minimal Shell prompt glyph */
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
      d="M5 7L10.5 12L5 17"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M12.5 17H19"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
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
