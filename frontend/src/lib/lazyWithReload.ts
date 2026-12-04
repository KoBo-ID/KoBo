import { lazy, type ComponentType } from 'react';

const KEY = 'kobo:chunk-reloaded';

export function lazyWithReload<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      const mod = await factory();
      try { sessionStorage.removeItem(KEY); } catch {  }
      return mod;
    } catch (err) {
      let alreadyReloaded = true;
      try {
        alreadyReloaded = sessionStorage.getItem(KEY) === '1';
        if (!alreadyReloaded) sessionStorage.setItem(KEY, '1');
      } catch {  }
      if (!alreadyReloaded) {
        window.location.reload();
        return new Promise<never>(() => {});
      }
      throw err;
    }
  });
}
