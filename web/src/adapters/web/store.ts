import type { LocalStore } from "../types";

// 旧版共享库 fieldops-sales 没有记录所有者。新版只打开可验证归属的账号库。
const databases = new Map<string, Promise<IDBDatabase>>();
const open = (account: string) => {
  let db = databases.get(account);
  if (!db) {
    db = new Promise((resolve, reject) => {
      const req = indexedDB.open(`fieldops-sales:${encodeURIComponent(account)}`, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("kv");
        req.result.createObjectStore("blobs");
        const jobs = req.result.createObjectStore("jobs", { keyPath: "id" });
        jobs.createIndex("roleId", "roleId");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { databases.delete(account); reject(req.error); };
    });
    databases.set(account, db);
  }
  return db;
};

async function transact<T>(account: string, names: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | undefined): Promise<T | undefined> {
  const db = await open(account);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    tx.onabort = () => reject(tx.error ?? new Error("本机存储失败"));
    try {
      const req = work(tx);
      tx.oncomplete = () => resolve(req?.result);
    } catch (e) {
      tx.abort();
      reject(e);
    }
  });
}

export function localStore(account: string, roleId: number): LocalStore {
  const key = (k: string) => `${roleId}/${k}`;
  const op = <T>(name: string, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>) =>
    transact(account, [name], mode, (tx) => work(tx.objectStore(name)));
  return {
    get: async <T>(k: string) => ((await op("kv", "readonly", (s) => s.get(key(k)))) as T | undefined) ?? null,
    set: async (k, v) => { await op("kv", "readwrite", (s) => s.put(v, key(k))); },
    getBlob: async (k) => ((await op("blobs", "readonly", (s) => s.get(key(k)))) as Blob | undefined) ?? null,
    jobs: {
      all: async <T extends { id: string }>() => {
        const rows = await op("jobs", "readonly", (s) => s.index("roleId").getAll(roleId)) as T[];
        return rows.sort((a, b) => a.id.localeCompare(b.id));
      },
      put: async (j, blob) => {
        await transact(account, blob ? ["jobs", "blobs"] : ["jobs"], "readwrite", (tx) => {
          if (blob) tx.objectStore("blobs").put(blob.data, key(blob.key));
          return tx.objectStore("jobs").put({ ...j, roleId });
        });
      },
      remove: async (id, blobKeys = []) => {
        await transact(account, blobKeys.length ? ["jobs", "blobs"] : ["jobs"], "readwrite", (tx) => {
          for (const k of blobKeys) tx.objectStore("blobs").delete(key(k));
          return tx.objectStore("jobs").delete(id);
        });
      },
    },
  };
}

export async function unsentCount(account: string, roleId?: number) {
  return (await transact(account, ["jobs"], "readonly", (tx) => {
    const jobs = tx.objectStore("jobs");
    return roleId === undefined ? jobs.count() : jobs.index("roleId").count(roleId);
  })) ?? 0;
}

export async function unsentRoles(account: string) {
  const roles: number[] = [];
  await transact(account, ["jobs"], "readonly", (tx) => {
    const cursor = tx.objectStore("jobs").index("roleId").openKeyCursor(null, "nextunique");
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return;
      roles.push(Number(row.key));
      row.continue();
    };
    return undefined;
  });
  return roles;
}

export async function discardUnsent(account: string, roleId: number) {
  await transact(account, ["jobs", "blobs"], "readwrite", (tx) => {
    const jobs = tx.objectStore("jobs");
    const cursor = jobs.index("roleId").openKeyCursor(roleId);
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return;
      jobs.delete(row.primaryKey);
      row.continue();
    };
    return tx.objectStore("blobs").delete(IDBKeyRange.bound(`${roleId}/`, `${roleId}0`, false, true));
  });
}
