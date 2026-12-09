/**
 * Short-lived handoff of a picked/dropped File from the light home (/) to the full work space
 * (/app?openPendingFile=1) over same-origin IndexedDB, so clicking 내 문서 열기 or dropping a
 * document on / opens it in one step without creating a work space ahead of time.
 */

const DB_NAME = 'ttokttak-web-handoff'
const STORE_NAME = 'pending'
const KEY = 'open-file'
const MAX_AGE_MS = 2 * 60 * 1000

interface StoredPendingFile {
  file: File
  savedAt: number
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME)
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export async function savePendingWebFile(file: File): Promise<boolean> {
  const db = await openDb()
  if (!db) return false
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).put({ file, savedAt: Date.now() } satisfies StoredPendingFile, KEY)
      tx.oncomplete = () => {
        db.close()
        resolve(true)
      }
      tx.onerror = () => {
        db.close()
        resolve(false)
      }
    } catch {
      db.close()
      resolve(false)
    }
  })
}

export async function takePendingWebFile(): Promise<File | null> {
  const db = await openDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      const req = store.get(KEY)
      let result: File | null = null
      req.onsuccess = () => {
        const stored = req.result as StoredPendingFile | undefined
        if (stored && stored.file instanceof File && Date.now() - stored.savedAt <= MAX_AGE_MS) {
          result = stored.file
        }
        store.delete(KEY)
      }
      tx.oncomplete = () => {
        db.close()
        resolve(result)
      }
      tx.onerror = () => {
        db.close()
        resolve(null)
      }
    } catch {
      db.close()
      resolve(null)
    }
  })
}
