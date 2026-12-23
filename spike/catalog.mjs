import { LoroDoc, importMode } from './loro.mjs'
import { normalize, revision, sameData } from './plan.mjs'

// One string per normalized declaration. Divergent definitions of a feature
// must survive in separate registers so projection can reject the conflict.
export const rowKey = (row) => row.id + ':' + revision(row)

function withCatalog(run) {
  const doc = new LoroDoc()
  const catalog = doc.getMap('features')
  try {
    return run(doc, catalog)
  } finally {
    catalog.free()
    doc.free()
  }
}

export function snapshotRows(rows) {
  return withCatalog((doc, catalog) => {
    for (const row of rows) catalog.set(rowKey(row), JSON.stringify(row))
    return doc.export({ mode: 'snapshot' })
  })
}

// Snapshot bytes carry peer history. Only the checked rows enter project().
export function readCatalog(snapshots) {
  return withCatalog((doc, catalog) => {
    for (const bytes of snapshots) {
      if (importMode(bytes) !== 'snapshot') throw Error('Expected a Loro snapshot')
      doc.import(bytes)
    }
    if (doc.isShallow()) throw Error('Incomplete authoring history')
    const rows = catalog.entries().map(([key, value]) => {
      if (typeof value !== 'string') throw Error('Invalid declaration snapshot')
      const row = JSON.parse(value)
      if (key !== rowKey(row) || !sameData(row, normalize(row)))
        throw Error('Invalid declaration snapshot')
      return row
    })
    return { rows, snapshot: doc.export({ mode: 'snapshot' }) }
  })
}
