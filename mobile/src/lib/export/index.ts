import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { AppState } from 'react-native';

/** Its own folder in the cache directory, so that nothing of it can be missed. */
const folder = () => new Directory(Paths.cache, 'account-export');

/** Also called at every start: the app may have been closed while the file was shared. */
export function deleteExports(): void {
  try {
    const exports = folder();
    if (exports.exists) exports.delete();
  } catch {
    // Storage did not answer. The next export or the next start tries again.
  }
}

/**
 * Hands a file with personal data to the app that the member chooses, and deletes it whatever
 * happens. `name` ends in `.json`: with another ending iOS shares a copy that outlives this one.
 */
export async function shareExport(
  name: string,
  content: string,
  signal: AbortSignal,
): Promise<void> {
  deleteExports();
  try {
    folder().create({ intermediates: true, idempotent: true });
    const file = new File(folder(), name);
    await file.write(content);
    if (signal.aborted) return;
    await Sharing.shareAsync(file.uri, { mimeType: 'application/json' });
    await backInTheApp();
  } finally {
    deleteExports();
  }
}

/** Android says "shared" as soon as the other app opens, which may still have to read the file. */
function backInTheApp(): Promise<void> {
  if (AppState.currentState !== 'background') return Promise.resolve();
  return new Promise((resolve) => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      subscription.remove();
      resolve();
    });
  });
}
