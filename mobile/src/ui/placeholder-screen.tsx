import type { ReactNode } from 'react';

import { Message } from './components/notice';
import { Screen } from './components/screen';
import { AppText } from './components/text';

interface PlaceholderScreenProps {
  title: string;
  body?: string | undefined;
  notice?: string | undefined;
  children?: ReactNode;
}

/** Stands in for a screen until its story builds it (CS-015 to CS-021). */
export function PlaceholderScreen({ title, body, notice, children }: PlaceholderScreenProps) {
  return (
    <Screen
      title={title}
      message={notice !== undefined && <Message>{notice}</Message>}
      content={
        <>
          {body !== undefined && <AppText>{body}</AppText>}
          {children}
        </>
      }
    />
  );
}
