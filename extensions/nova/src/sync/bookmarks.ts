// Bookmark synchronisation: a three-way merge between what this device had after
// its last sync (base), what it has now (local) and what the account has (remote).
// Knowing the base is what tells "deleted there" from "added here".

export interface Item {
  p: string; // parent
  t: string; // title
  u?: string; // address; folders have none
  o: number; // order among siblings
}
export type Tree = Record<string, Item>;
type Node = chrome.bookmarks.BookmarkTreeNode;

const ROOTS: Record<string, string> = { 'bookmarks-bar': 'bar', other: 'other', mobile: 'mobile', 1: 'bar', 2: 'other', 3: 'mobile' };
const HOME = 'other';
const isRoot = (id: string) => id === 'bar' || id === 'other' || id === 'mobile';

/** Top folders of the browser, by their shared name. */
function roots(tree: Node[]): [string, Node][] {
  return (tree[0]?.children ?? []).flatMap((n) => {
    const name = ROOTS[(n as any).folderType ?? n.id];
    return name && !n.unmodifiable ? [[name, n] as [string, Node]] : [];
  });
}

/**
 * Reads the browser's tree. `ids` maps local ids to shared ids and is extended
 * for new nodes. A node that looks like one of `remote` takes its identity, so
 * joining two devices with the same bookmarks does not double them.
 */
export function readTree(tree: Node[], ids: Map<string, string>, base: Tree, remote: Tree, newId = () => crypto.randomUUID()): Tree {
  const out: Tree = {};
  const taken = new Set(ids.values());
  const candidates = new Map<string, string[]>();
  const looks = (p: string, t: string, u?: string) => JSON.stringify([p, t, u ?? null]);
  for (const [id, r] of Object.entries(remote)) {
    if (taken.has(id)) continue;
    const key = looks(r.p, r.t, r.u);
    candidates.set(key, [...(candidates.get(key) ?? []), id]);
  }
  const walk = (parent: string, children: Node[]) => {
    const own = children.filter((n) => !n.unmodifiable);
    for (const n of own) {
      if (ids.has(n.id)) continue;
      ids.set(n.id, candidates.get(looks(parent, n.title, n.url))?.shift() ?? newId());
    }
    let last = -Infinity;
    own.forEach((n, i) => {
      const id = ids.get(n.id)!;
      const known = (x?: Node) => {
        const k = x && ids.get(x.id)!;
        const item = k ? base[k] ?? remote[k] : undefined;
        return item?.p === parent ? item.o : undefined;
      };
      // Keep the old position while it still fits, so that few items change.
      let o = known(n);
      if (o === undefined || o <= last) {
        const next = own.slice(i + 1).map(known).find((x) => x !== undefined && x > last);
        o = last === -Infinity ? (next === undefined ? 0 : next - 1) : next === undefined ? last + 1 : (last + next) / 2;
      }
      last = o;
      out[id] = { p: parent, t: n.title, ...(n.url === undefined ? {} : { u: n.url }), o };
      if (n.children) walk(id, n.children);
    });
  };
  for (const [name, node] of roots(tree)) walk(name, node.children ?? []);
  return out;
}

const FIELDS = ['p', 't', 'u', 'o'] as const;
const same = (a: Item, b: Item) => FIELDS.every((f) => a[f] === b[f]);
export const sameTree = (a: Tree, b: Tree) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([id, x]) => b[id] && same(x, b[id]));

export function mergeTrees(base: Tree, local: Tree, remote: Tree): Tree {
  const out: Tree = Object.fromEntries(Object.entries(remote).map(([id, x]) => [id, { ...x }]));
  for (const [id, l] of Object.entries(local)) {
    const b = base[id];
    const r = out[id];
    if (!b) out[id] = r ?? { ...l };
    else if (!r) {
      if (!same(l, b)) out[id] = { ...l }; // deleted there, edited here: the edit stays
    } else for (const f of FIELDS) if (l[f] !== b[f]) (r as any)[f] = l[f];
  }
  for (const [id, b] of Object.entries(base)) {
    if (!local[id] && out[id] && same(out[id], b)) delete out[id]; // deleted here, untouched there
  }
  // Every item must hang from a folder that exists, without loops.
  for (const [id, x] of Object.entries(out)) {
    const seen = new Set([id]);
    for (let at = x.p; !isRoot(at); at = out[at].p) {
      if (!out[at] || out[at].u !== undefined || seen.has(at)) {
        x.p = HOME;
        break;
      }
      seen.add(at);
    }
  }
  // Two devices may have chosen the same position: give each its own.
  for (const children of byFolder(out).values()) {
    let last = -Infinity;
    children.forEach((id, i) => {
      if (out[id].o <= last) {
        const next = children.slice(i + 1).map((k) => out[k].o).find((o) => o > last);
        out[id].o = next === undefined ? last + 1 : (last + next) / 2;
      }
      last = out[id].o;
    });
  }
  return out;
}

/** Children of each folder, in order. */
function byFolder(tree: Tree): Map<string, string[]> {
  const folders = new Map<string, string[]>();
  for (const [id, x] of Object.entries(tree)) folders.set(x.p, [...(folders.get(x.p) ?? []), id]);
  for (const list of folders.values()) list.sort((a, b) => tree[a].o - tree[b].o || (a < b ? -1 : 1));
  return folders;
}

export type BookmarksApi = Pick<typeof chrome.bookmarks, 'getTree' | 'create' | 'move' | 'update' | 'remove' | 'removeTree'>;

/** Makes the browser's bookmarks equal to `want`. New nodes are added to `ids`. */
export async function applyTree(api: BookmarksApi, want: Tree, ids: Map<string, string>) {
  const tree = await api.getTree();
  const local = new Map<string, Node>(); // shared id -> node
  const order = new Map<string, string[]>(); // local folder id -> local child ids
  const visit = (n: Node) => {
    if (n.unmodifiable) return;
    const id = ids.get(n.id);
    if (id) local.set(id, n);
    if (n.children) order.set(n.id, n.children.map((c) => c.id));
    n.children?.forEach(visit);
  };
  const tops = roots(tree);
  tops.forEach(([, n]) => visit(n));

  const wanted = byFolder(want);

  const fill = async (shared: string, folder: string) => {
    const here = order.get(folder) ?? [];
    order.set(folder, here);
    for (const [index, id] of (wanted.get(shared) ?? []).entries()) {
      const x = want[id];
      let node = local.get(id);
      if (!node) {
        node = await api.create({ parentId: folder, index, title: x.t, url: x.u });
        ids.set(node.id, id);
        here.splice(index, 0, node.id);
      } else {
        if (here[index] !== node.id) {
          await api.move(node.id, { parentId: folder, index });
          for (const list of order.values()) if (list.includes(node.id)) list.splice(list.indexOf(node.id), 1);
          here.splice(index, 0, node.id);
        }
        if (node.title !== x.t || node.url !== x.u) await api.update(node.id, x.u === undefined ? { title: x.t } : { title: x.t, url: x.u });
      }
      if (x.u === undefined) await fill(id, node.id);
    }
  };
  for (const [name, node] of tops) await fill(name, node.id);
  // Whatever is left was deleted elsewhere. Kept items have already moved out.
  for (const [id, node] of local) {
    if (want[id]) continue;
    await (node.url === undefined ? api.removeTree(node.id) : api.remove(node.id)).catch(() => {}); // gone with its folder
    ids.delete(node.id);
  }
}
