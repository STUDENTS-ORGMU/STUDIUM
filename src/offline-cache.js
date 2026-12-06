const DB_NAME = 'studium-offline';
const STORE = 'snapshots';
const DB_VERSION = 1;

function openDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB недоступен'));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function withStore(mode, callback) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let result;
    try { result = callback(store); } catch (error) { reject(error); db.close(); return; }
    tx.oncomplete = () => { db.close(); resolve(result); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || new Error('IndexedDB transaction failed')); };
  });
}
export async function offlineGet(key) {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      request.onsuccess = () => resolve(request.result?.value ?? null);
      request.onerror = () => reject(request.error);
      db.close();
    });
  } catch (error) { console.warn('STUDIUM offline cache read:', error); return null; }
}
export async function offlineSet(key, value) {
  try {
    await withStore('readwrite', store => store.put({ key, value, savedAt: Date.now() }));
    return true;
  } catch (error) { console.warn('STUDIUM offline cache write:', error); return false; }
}
export async function offlineDeletePrefix(prefix) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const request = tx.objectStore(STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (String(cursor.key).startsWith(prefix)) cursor.delete();
        cursor.continue();
      };
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
    db.close();
  } catch (error) { console.warn('STUDIUM offline cache clear:', error); }
}

function fileKey(key) { return 'file:' + key; }
export async function offlineFileGet(key) {
  return offlineGet(fileKey(key));
}
export async function offlineFileSet(key, blob, name, type) {
  return offlineSet(fileKey(key), { blob, name, type: type || blob?.type || 'application/octet-stream', savedAt: Date.now() });
}
