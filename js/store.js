// Saving: automatically in this browser, and to files.

let opening;

function database() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('handywritysite', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('saved');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

/** Read a saved value: 'project', or 'draft' for a drawing not yet added. */
export async function load(key) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const request = db.transaction('saved').objectStore('saved').get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Save a value, or remove it when the value is null. */
export async function save(key, value) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('saved', 'readwrite');
    if (value === null) tx.objectStore('saved').delete(key);
    else tx.objectStore('saved').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

export function downloadFile(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
