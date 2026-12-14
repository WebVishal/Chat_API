import { FieldValue, Firestore, Timestamp } from 'firebase-admin/firestore';

type DocData = Record<string, unknown>;

interface StoredDoc {
  id: string;
  data: DocData;
}

function isServerTimestampSentinel(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  return (
    value.constructor?.name === 'ServerTimestampTransform' || value === FieldValue.serverTimestamp()
  );
}

function resolveSentinels(data: DocData, now: Timestamp): DocData {
  const resolved: DocData = {};
  for (const [key, value] of Object.entries(data)) {
    resolved[key] = isServerTimestampSentinel(value) ? now : value;
  }
  return resolved;
}

function compareDesc(a: StoredDoc, b: StoredDoc): number {
  const aTs = a.data.createdAt as Timestamp;
  const bTs = b.data.createdAt as Timestamp;

  if (aTs.seconds !== bTs.seconds) {
    return bTs.seconds - aTs.seconds;
  }
  if (aTs.nanoseconds !== bTs.nanoseconds) {
    return bTs.nanoseconds - aTs.nanoseconds;
  }
  if (a.id > b.id) {
    return -1;
  }
  if (a.id < b.id) {
    return 1;
  }
  return 0;
}

export class InMemoryFirestore {
  private readonly store = new Map<string, DocData>();
  private idCounter = 0;
  private timeMillis = Date.parse('2026-01-01T00:00:00.000Z');
  public nextError: Error | null = null;

  reset(): void {
    this.store.clear();
    this.idCounter = 0;
    this.timeMillis = Date.parse('2026-01-01T00:00:00.000Z');
    this.nextError = null;
  }

  seedDocument(path: string, data: DocData): void {
    this.store.set(path, { ...data });
  }

  getDocument(path: string): DocData | undefined {
    return this.store.get(path);
  }

  private maybeThrow(): void {
    if (this.nextError) {
      const error = this.nextError;
      this.nextError = null;
      throw error;
    }
  }

  private nextTimestamp(): Timestamp {
    this.timeMillis += 1000;
    return Timestamp.fromMillis(this.timeMillis);
  }

  private createDocRef(path: string) {
    const segments = path.split('/');
    const id = segments[segments.length - 1] ?? '';

    return {
      id,
      path,
      get: async () => {
        this.maybeThrow();
        const data = this.store.get(path);
        return {
          id,
          exists: data !== undefined,
          data: () => (data ? { ...data } : undefined),
        };
      },
      set: async (data: DocData) => {
        this.maybeThrow();
        this.store.set(path, resolveSentinels(data, this.nextTimestamp()));
      },
      collection: (subCollection: string) => this.createCollectionRef(`${path}/${subCollection}`),
    };
  }

  private createQuery(collectionPath: string, cursorDoc?: StoredDoc, limitCount?: number) {
    return {
      orderBy: () => this.createQuery(collectionPath, cursorDoc, limitCount),
      startAfter: (snap: { id: string; data: () => DocData | undefined }) => {
        const data = snap.data() ?? {};
        return this.createQuery(collectionPath, { id: snap.id, data }, limitCount);
      },
      limit: (count: number) => this.createQuery(collectionPath, cursorDoc, count),
      get: async () => {
        this.maybeThrow();
        const prefix = `${collectionPath}/`;
        const docs: StoredDoc[] = [];

        for (const [path, data] of this.store.entries()) {
          if (!path.startsWith(prefix)) {
            continue;
          }
          const remainder = path.slice(prefix.length);
          if (remainder.includes('/')) {
            continue;
          }
          docs.push({ id: remainder, data: { ...data } });
        }

        docs.sort(compareDesc);

        let filtered = docs;
        if (cursorDoc) {
          filtered = docs.filter((doc) => compareDesc(doc, cursorDoc) > 0);
        }

        const sliced = limitCount !== undefined ? filtered.slice(0, limitCount) : filtered;

        return {
          docs: sliced.map((doc) => ({
            id: doc.id,
            exists: true,
            data: () => ({ ...doc.data }),
          })),
        };
      },
    };
  }

  private createCollectionRef(collectionPath: string) {
    return {
      doc: (docId?: string) => {
        const resolvedId = docId ?? `msg_${String(++this.idCounter).padStart(4, '0')}`;
        return this.createDocRef(`${collectionPath}/${resolvedId}`);
      },
      orderBy: () => this.createQuery(collectionPath),
    };
  }

  asFirestore(): Firestore {
    const mock = {
      collection: (name: string) => this.createCollectionRef(name),
      runTransaction: async <T>(
        fn: (tx: {
          get: (ref: { path: string; id: string }) => Promise<{
            id: string;
            exists: boolean;
            data: () => DocData | undefined;
          }>;
          set: (ref: { path: string }, data: DocData) => void;
        }) => Promise<T>,
      ): Promise<T> => {
        this.maybeThrow();
        const pendingWrites: Array<{ path: string; data: DocData }> = [];

        const tx = {
          get: async (ref: { path: string; id: string }) => {
            this.maybeThrow();
            const data = this.store.get(ref.path);
            return {
              id: ref.id,
              exists: data !== undefined,
              data: () => (data ? { ...data } : undefined),
            };
          },
          set: (ref: { path: string }, data: DocData) => {
            pendingWrites.push({ path: ref.path, data });
          },
        };

        const result = await fn(tx);
        const commitTs = this.nextTimestamp();
        for (const write of pendingWrites) {
          this.store.set(write.path, resolveSentinels(write.data, commitTs));
        }

        return result;
      },
    };

    return mock as unknown as Firestore;
  }
}
