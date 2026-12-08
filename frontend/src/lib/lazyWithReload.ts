import { lazy, type ComponentType } from 'react';

const KEY = 'kobo:chunk-reloaded';

export function lazyWithReload<T extends ComponentType<Record<string, never>>>(
  factory: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      const loadedModule = await factory();

      try {
        sessionStorage.removeItem(KEY);
      } catch {
      }

      return loadedModule;
    } catch (error) {
      let alreadyReloaded = true;

      try {
        alreadyReloaded = sessionStorage.getItem(KEY) === '1';

        if (!alreadyReloaded) {
          sessionStorage.setItem(KEY, '1');
        }
      } catch {
      }

      if (!alreadyReloaded) {
        window.location.reload();
        return new Promise<never>(() => {});
      }

      throw error;
    }
  });
}
