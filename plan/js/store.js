// IndexedDB: the device's copy of content and progress, so the planner works offline.
const NAME = "pebcplan";
let dbPromise;

function open() {
  if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("kv");
      const events = db.createObjectStore("events", { keyPath: "id" });
      events.createIndex("u", "u");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function run(store, mode, work) {
  return open().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const result = work(tx.objectStore(store));
    tx.oncomplete = () => resolve(result && "result" in result ? result.result : result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

export const kv = {
  get: key => run("kv", "readonly", s => s.get(key)),
  set: (key, value) => run("kv", "readwrite", s => { s.put(value, key); }),
  del: key => run("kv", "readwrite", s => { s.delete(key); }),
};

export const events = {
  // Union merge: an event id is written once and never changes, except the local pending flag.
  async putMany(list, { keepPending = true } = {}) {
    if (!list.length) return 0;
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("events", "readwrite");
      const store = tx.objectStore("events");
      let added = 0;
      for (const ev of list) {
        const get = store.get(ev.id);
        get.onsuccess = () => {
          const old = get.result;
          if (!old) { store.put(ev); added++; }
          else if (old.pending && !ev.pending && !keepPending) store.put({ ...old, pending: false });
        };
      }
      tx.oncomplete = () => resolve(added);
      tx.onerror = () => reject(tx.error);
    });
  },
  forUser: user => run("events", "readonly", s => s.index("u").getAll(user)),
  async markSynced(ids) {
    if (!ids.length) return;
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("events", "readwrite");
      const store = tx.objectStore("events");
      for (const id of ids) {
        const get = store.get(id);
        get.onsuccess = () => { if (get.result) store.put({ ...get.result, pending: false }); };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
};

export async function wipe() {
  const db = await open();
  db.close();
  dbPromise = null;
  await new Promise(resolve => { const r = indexedDB.deleteDatabase(NAME); r.onsuccess = r.onerror = r.onblocked = () => resolve(); });
}
