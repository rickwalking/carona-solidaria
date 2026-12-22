import type { ReactNode } from 'react';

import { Screen } from './components/screen';
import { AppText } from './components/text';

interface PlaceholderScreenProps {
  title: string;
  body?: string | undefined;
  children?: ReactNode;
}

/** Stands in for a screen until its story builds it (CS-015 to CS-021). */
export function PlaceholderScreen({ title, body, children }: PlaceholderScreenProps) {
  return (
    <Screen
      title={title}
      content={
        <>
          {body !== undefined && <AppText>{body}</AppText>}
          {children}
        </>
      }
    />
  );
}
