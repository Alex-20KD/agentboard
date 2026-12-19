import type { UserKind } from '../lib/types';

const PALETTE = ['#6366f1', '#0ea5e9', '#14b8a6', '#f59e0b', '#ec4899', '#8b5cf6', '#ef4444', '#22c55e'];

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}

function colorFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length]!;
}

interface AvatarProps {
  name: string;
  kind?: UserKind;
  size?: 'xs' | 'sm' | 'md';
}

export function Avatar({ name, kind = 'HUMAN', size = 'sm' }: AvatarProps) {
  const isAgent = kind === 'AGENT';
  return (
    <span
      className={`avatar avatar-${size}${isAgent ? ' avatar-agent' : ''}`}
      style={isAgent ? undefined : { backgroundColor: colorFor(name) }}
      title={isAgent ? `${name} · AI agent` : name}
      aria-label={isAgent ? `${name} (AI agent)` : name}
    >
      {isAgent ? 'AI' : initials(name)}
    </span>
  );
}
