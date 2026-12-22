/** The cache directory of the phone, in memory. `expo-file-system` in tests (see `setup.ts`). */
export const files = new Map<string, string>();

const CACHE = 'file:///cache';
type Part = string | { uri: string };
const join = (parts: Part[]) =>
  parts.map((part) => (typeof part === 'string' ? part : part.uri)).join('/');

const folders = new Set<string>();

class Directory {
  readonly uri: string;
  constructor(...parts: Part[]) {
    this.uri = join(parts);
  }
  get exists(): boolean {
    return folders.has(this.uri);
  }
  create(): void {
    folders.add(this.uri);
  }
  delete(): void {
    if (!this.exists) throw new Error('No such directory');
    folders.delete(this.uri);
    for (const uri of files.keys()) if (uri.startsWith(`${this.uri}/`)) files.delete(uri);
  }
}

class File {
  readonly uri: string;
  constructor(...parts: Part[]) {
    this.uri = join(parts);
  }
  async write(content: string): Promise<void> {
    if (!folders.has(this.uri.replace(/\/[^/]*$/, ''))) throw new Error('No such directory');
    files.set(this.uri, content);
  }
}

export const fileSystem = { Directory, File, Paths: { cache: { uri: CACHE } } };
