import { useSegments } from 'expo-router';
import { useEffect } from 'react';

import { recordNavigation } from './init';

/** Segments are route names: dynamic parts read `[id]`, never the value. */
export function useNavigationBreadcrumbs(): void {
  const route = `/${useSegments().join('/')}`;
  useEffect(() => {
    recordNavigation(route);
  }, [route]);
}
