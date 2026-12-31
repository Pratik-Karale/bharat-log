const names = ['meta', 'keys', 'checkpoints', 'history', 'alerts']
export function openStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('bharatlog-verify', 1)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('meta')
      db.createObjectStore('keys', { keyPath: 'key_id' })
      db.createObjectStore('checkpoints', { keyPath: 'tree_size' })
      for (const name of ['history', 'alerts']) db.createObjectStore(name, { autoIncrement: true })
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(makeStore(request.result))
  })
}
function makeStore(db) {
  function transaction(mode, run) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode)
      const stores = Object.fromEntries(names.map((name) => [name, tx.objectStore(name)]))
      const value = run(stores)
      tx.oncomplete = () => resolve(value)
      tx.onabort = () => reject(tx.error)
    })
  }
  return {
    read: () =>
      transaction('readonly', (stores) => {
        const state = {}
        for (const name of names)
          stores[name].getAll().onsuccess = (e) => (state[name] = e.target.result)
        stores.meta.getAllKeys().onsuccess = (e) => (state.metaKeys = e.target.result)
        return state
      }).then((state) => {
        state.meta = Object.fromEntries(state.metaKeys.map((key, i) => [key, state.meta[i]]))
        delete state.metaKeys
        return state
      }),
    save: ({ keys = [], checkpoints = [], meta = {}, alerts = [] }) =>
      transaction('readwrite', (stores) => {
        for (const key of keys) stores.keys.put(key)
        for (const row of checkpoints) stores.checkpoints.add(row)
        for (const alert of alerts) stores.alerts.add(alert)
        for (const [key, value] of Object.entries(meta)) stores.meta.put(value, key)
      }),
    history: (row) =>
      transaction('readwrite', ({ history }) => {
        history.add(row)
        history.getAllKeys().onsuccess = (e) => {
          for (const id of e.target.result.slice(0, -20)) history.delete(id)
        }
      }),
    clear: (all) =>
      transaction('readwrite', (stores) => {
        for (const name of all ? names : ['history']) stores[name].clear()
      }),
  }
}
