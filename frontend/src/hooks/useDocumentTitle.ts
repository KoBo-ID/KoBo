import { useEffect } from 'react';

const BASE = 'KoBo';

export function useDocumentTitle(title: string | null | undefined) {
  useEffect(() => {
    if (!title) {
      return;
    }
    const previous = document.title;
    document.title = title === BASE ? BASE : `${BASE} | ${title}`;
    return () => { document.title = previous || BASE; };
  }, [title]);
}
