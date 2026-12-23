import init, { LoroDoc, VersionVector, decodeImportBlobMeta } from '#stream-loro'

// The package maps browsers to the asynchronous Wasm loader. The Node entry
// initializes itself synchronously. In either host createTree() stays sync.
if (typeof init === 'function') await init()

// A revision is one Loro register. Concurrent authors cannot splice the asset
// list of one revision into another's systems. Release switches are independent.
function encode(record) {
  if (!record || Object.getPrototypeOf(record) !== Object.prototype)
    throw Error('Expected a plain feature record')
  const { available, ...definition } = record
  if (typeof definition.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(definition.id))
    throw Error('Invalid feature id')
  if (typeof available !== 'boolean') throw Error('Expected boolean availability')
  delete definition.parent // The Loro tree alone determines placement.
  return { definition: JSON.stringify(definition), available }
}

function write(node, { definition, available }) {
  const data = node.data
  try {
    if (definition !== undefined) data.set('definition', definition)
    data.set('available', available)
  } finally {
    data.free()
    node.free()
  }
}

function checkWire(bytes, mode, subscriber) {
  if (!(bytes instanceof Uint8Array)) throw Error('Expected Loro bytes')
  try {
    const meta = decodeImportBlobMeta(bytes, true)
    meta.partialStartVersionVector.free()
    meta.partialEndVersionVector.free()
    if (meta.mode === 'shallow-snapshot' && !subscriber)
      throw Error('Shallow snapshots require a read-only subscriber')
    if (!['snapshot', 'shallow-snapshot', 'update'].includes(meta.mode) || (mode && meta.mode !== mode))
      throw Error('Expected Loro ' + (mode ?? 'snapshot or update'))
  } catch (error) {
    // Loro's decoder can throw raw strings.
    throw error instanceof Error ? error : Error(String(error))
  }
}

export function createTree({ subscriber = false } = {}) {
  const doc = new LoroDoc()
  const tree = doc.getTree('features')
  let ids = new Map()
  let pending = false
  let disposed = false

  function writable() {
    if (subscriber) throw Error('Cannot author changes on a read-only subscriber')
  }
  function checkpoint(compact) {
    // Loro omits buffered operations that still lack predecessors. Never
    // silently checkpoint just the visible prefix of such a delivery.
    if (pending) throw Error('Cannot checkpoint while Loro updates are pending')
    if (compact) {
      const frontiers = doc.frontiers()
      if (frontiers.length) return doc.export({ mode: 'shallow-snapshot', frontiers })
    }
    return doc.export({ mode: 'snapshot' })
  }

  // The order in toJSON is the ordered tree's resolved sibling order. Logical
  // feature IDs travel on the wire. Native node IDs stay local to this API.
  function rows() {
    const visible = []
    const index = new Map()
    function visit(nodes, parent) {
      for (const { id, meta, children } of nodes) {
        const row = { ...JSON.parse(meta.definition), available: meta.available, parent }
        visible.push(row)
        // Independent authors can introduce the same name. Let the projection
        // see both records and never silently edit an arbitrary winner.
        index.set(row.id, index.has(row.id) ? null : id)
        visit(children, row.id)
      }
    }
    visit(tree.toJSON(), null)
    ids = index
    return visible
  }
  function target(id) {
    if (!ids) rows()
    if (!ids.has(id)) throw Error('Unknown feature ' + id)
    const native = ids.get(id)
    if (!native) throw Error('Ambiguous feature ' + id)
    return native
  }
  function placement({ parent, index } = {}) {
    if (index !== undefined && (!Number.isSafeInteger(index) || index < 0 || index > 0xffffffff))
      throw Error('Invalid sibling index')
    return [parent == null ? undefined : target(parent), index]
  }

  return {
    insert(record, position) {
      writable()
      const revision = encode(record)
      if (!ids) rows()
      if (ids.has(record.id)) throw Error('Duplicate feature ' + record.id)
      const node = tree.createNode(...placement(position))
      ids.set(record.id, node.id)
      write(node, revision)
    },
    replace(record) {
      writable()
      const revision = encode(record)
      write(tree.getNodeByID(target(record.id)), revision)
    },
    setAvailable(id, available) {
      writable()
      if (typeof available !== 'boolean') throw Error('Expected boolean availability')
      write(tree.getNodeByID(target(id)), { available })
    },
    move(id, position) {
      writable()
      tree.move(target(id), ...placement(position))
    },
    remove(id) {
      writable()
      tree.delete(target(id))
      ids = undefined // A deletion hides descendants as well.
    },
    rows,
    snapshot: () => checkpoint(false),
    bootstrap: () => checkpoint(true),
    version() {
      const vector = doc.version()
      let ordered
      try {
        if (vector.length() < 2) return vector.encode()
        // Loro's peer map can acquire different iteration orders after a shallow
        // round trip. Rebuild in stable order before comparing cursors by bytes.
        ordered = VersionVector.parseJSON(new Map([...vector.toJSON()].sort()))
        return ordered.encode()
      } finally {
        ordered?.free()
        vector.free()
      }
    },
    delta(from) {
      const vector = VersionVector.decode(from)
      const minimum = doc.isShallow() ? doc.shallowSinceVV() : undefined
      try {
        // Loro otherwise exports the retained suffix without signalling the gap.
        if (minimum && ![0, 1].includes(vector.compare(minimum)))
          throw Error('Requested changes precede the retained subscriber history')
        return doc.export({ mode: 'update', from: vector })
      } finally {
        minimum?.free()
        vector.free()
      }
    },
    receive(bytes, mode) {
      checkWire(bytes, mode, subscriber)
      // Unlike import(), batch status includes gaps from earlier deliveries.
      const { blobs, status, rollbackError } = doc.importBatchDetailed([bytes])
      if (blobs[0].type !== 'imported') throw Error(rollbackError ?? blobs[0].error)
      pending = !!status.pending?.size
      if (status.success.size) ids = undefined
      return { pending }
    },
    dispose() {
      if (disposed) return
      disposed = true
      tree.free()
      doc.free()
    },
  }
}
