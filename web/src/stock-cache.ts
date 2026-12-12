// The original container stays in this browser's origin storage.
async function stockDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('jambopad-factory', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('recovery')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

export async function cachedStock005(file?: Blob) {
  const db = await stockDatabase()
  try {
    return await new Promise<Blob | undefined>((resolve, reject) => {
      const transaction = db.transaction('recovery', file ? 'readwrite' : 'readonly')
      const store = transaction.objectStore('recovery')
      const request = file ? store.put(file, 'SMC-PAD_005') : store.get('SMC-PAD_005')
      transaction.oncomplete = () => resolve(request.result instanceof Blob ? request.result : undefined)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}
