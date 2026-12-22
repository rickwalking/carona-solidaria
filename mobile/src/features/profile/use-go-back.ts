import { useRouter, type Href } from 'expo-router';

/** "Voltar". A screen that was opened by a link has nothing to go back to. */
export function useGoBack(home: Href = '/profile'): () => void {
  const router = useRouter();
  return () => (router.canGoBack() ? router.back() : router.replace(home));
}
