import { useSyncExternalStore } from 'react';

let hoveredId: string | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const setHoveredKosId = (id: string | null) => {
  if (hoveredId === id) {
    return;
  }
  hoveredId = id;
  listeners.forEach((listener) => listener());
};

export const useHoveredKosId = (): string | null => useSyncExternalStore(subscribe, () => hoveredId, () => null);

export const useIsKosHovered = (id: string): boolean =>
  useSyncExternalStore(subscribe, () => hoveredId === id, () => false);
