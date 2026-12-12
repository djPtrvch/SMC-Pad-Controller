// The original container stays in this browser's origin storage.
async function stockDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('jambopad-factory', 1)
    let blocked = false
    request.onupgradeneeded = () => request.result.createObjectStore('recovery')
    request.onerror = () => reject(request.error)
    request.onblocked = () => {
      blocked = true
      reject(new Error('The recovery cache is blocked by another tab'))
    }
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
  })
}

export async function cachedStock005(file?: ArrayBuffer) {
  const db = await stockDatabase()
  try {
    return await new Promise<Blob | ArrayBuffer | undefined>((resolve, reject) => {
      const transaction = db.transaction('recovery', file ? 'readwrite' : 'readonly')
      const store = transaction.objectStore('recovery')
      const request = file ? store.put(file, 'SMC-PAD_005') : store.get('SMC-PAD_005')
      transaction.oncomplete = () => {
        const saved: unknown = request.result
        resolve(saved instanceof ArrayBuffer || saved instanceof Blob ? saved : undefined)
      }
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}
