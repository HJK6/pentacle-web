// The icons a person can give a machine. machine_icons.json holds the keys, names and drawings for the daemon,
// Web and the phone. The daemon stores the choice and sends it with every `hosts.stats` frame.

import table from '../../machine_icons.json' with { type: 'json' };
import { normalizePentacleHost } from './pentacleHosts';

export type MachineIconShape = { d?: string; cx?: number; cy?: number; r?: number; paint?: 'solid' | 'tint' };
export type MachineIcon = { key: string; label: string; glyph: ReadonlyArray<readonly ['path' | 'circle', MachineIconShape]> };

export const MACHINE_ICONS = table.icons as unknown as readonly MachineIcon[];

export function machineIcon(key: string | null | undefined): MachineIcon | undefined {
  return MACHINE_ICONS.find((icon) => icon.key === key);
}

/**
 * The choices by host. Null from a daemon that cannot store one, so a client offers none.
 * The frame comes with every machine sample, so unchanged choices keep the object the client already drew from.
 */
export function normalizeMachineIcons(raw: unknown, previous?: Record<string, string> | null): Record<string, string> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const next = Object.fromEntries(Object.entries(raw as Record<string, unknown>)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && Boolean(machineIcon(entry[1])))
    .map(([host, key]) => [normalizePentacleHost(host), key]));
  const hosts = Object.keys(next);
  return previous && hosts.length === Object.keys(previous).length && hosts.every((host) => previous[host] === next[host])
    ? previous : next;
}
