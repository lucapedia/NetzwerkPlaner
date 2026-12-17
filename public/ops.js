// Operationen – gemeinsam von Server und Browser genutzt.
//   {op:'create', id, obj}
//   {op:'update', id, old:{feld: alt}, new:{feld: neu}}
//   {op:'delete', id, obj}            obj = letzter Stand (für Anzeige und Historie)

export function apply(state, o) {
  if (o.op === 'create') {
    if (state.has(o.id)) throw new Error(`Objekt existiert bereits: ${o.id}`);
    state.set(o.id, structuredClone(o.obj));
    return state;
  }
  const cur = state.get(o.id);
  if (!cur) throw new Error(`${o.obj?.name ?? 'Ein Objekt'} wurde inzwischen gelöscht`);
  if (o.op === 'update') state.set(o.id, {...cur, ...structuredClone(o.new)});
  else state.delete(o.id);
  return state;
}

// Feldweiser Konflikt: Ein update erwartet alte Werte, die im aktuellen Stand nicht mehr stimmen.
export function conflict(state, o) {
  if (o.op !== 'update') return null;
  const cur = state.get(o.id);
  if (!cur) return `${o.old.name ?? 'Ein Objekt'} wurde inzwischen gelöscht`;
  const f = Object.keys(o.old).find(k => JSON.stringify(cur[k] ?? null) !== JSON.stringify(o.old[k] ?? null)); // fehlendes Feld = null
  return f ? `${cur.name ?? 'Ein Objekt'}: „${f}“ wurde inzwischen von jemand anderem geändert` : null;
}
