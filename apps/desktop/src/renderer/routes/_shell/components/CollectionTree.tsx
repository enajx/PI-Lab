import { cn } from "@pi-lab/ui"
import { ChevronRight } from "lucide-react"
import { useId, useMemo, useState } from "react"
import type { LibraryCollection } from "../../../../main/trpc/science/library"
import type { ProjectZotero } from "../../../../shared/projectZotero"
import { useTranslate } from "../../../i18n/language"

type Collection = ProjectZotero["collections"][number]
interface Node {
  collection: Collection
  children: Node[]
}

/** Nest the collections in list order. One whose parent is not in the list shows at the top level. */
function nest(collections: LibraryCollection[]): Node[] {
  const nodes = new Map<string, Node>()
  for (const { key, name } of collections)
    nodes.set(key, { collection: { key, name }, children: [] })
  const roots: Node[] = []
  for (const { key, parentKey } of collections) {
    const node = nodes.get(key)
    if (!node) continue
    const parent = parentKey ? nodes.get(parentKey) : undefined
    const siblings = parent ? parent.children : roots
    siblings.push(node)
  }
  return roots
}

/** True when a collection at any level under `node` passes `test`. */
function below(node: Node, test: (collection: Collection) => boolean): boolean {
  return node.children.some((child) => test(child.collection) || below(child, test))
}

/**
 * Every Zotero collection in one tree. A name opens or closes its subcollections and only the
 * checkbox selects. The name of a collection with no subcollections is its checkbox's label.
 * The parents of the `linked` collections start open. A search shows the matches at any depth
 * under their parents.
 */
export function CollectionTree({
  collections,
  linked,
  selected,
  search,
  onSelect,
}: {
  collections: LibraryCollection[]
  linked: Collection[]
  selected: Collection[]
  search: string
  onSelect: (collection: Collection, checked: boolean) => void
}) {
  const t = useTranslate()
  const baseId = useId()
  const roots = useMemo(() => nest(collections), [collections])
  const query = search.trim().toLocaleLowerCase()
  const matches = ({ name }: Collection) => name.toLocaleLowerCase().includes(query)
  const isLinked = ({ key }: Collection) => linked.some((c) => c.key === key)
  // Rows the user opened or closed, kept apart for each search text.
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set())
  const toggle = (id: string) => {
    const next = new Set(toggled)
    if (!next.delete(id)) next.add(id)
    setToggled(next)
  }

  const list = (nodes: Node[], showAll: boolean) => {
    const shown = showAll ? nodes : nodes.filter((n) => matches(n.collection) || below(n, matches))
    return shown.map((node) => {
      const { collection, children } = node
      const { key, name } = collection
      const id = `${query}/${key}`
      const open = below(node, query ? matches : isLinked) !== toggled.has(id)
      const parent = children.length > 0
      const checkbox = (
        <input
          id={`${baseId}-${key}`}
          type="checkbox"
          data-collection-key={key}
          aria-label={parent ? name : undefined}
          checked={selected.some((c) => c.key === key)}
          onChange={(event) => onSelect(collection, event.target.checked)}
        />
      )
      const text = (
        <span className="truncate" title={name}>
          {name}
        </span>
      )
      return (
        <li key={key}>
          <div className="relative flex items-center gap-2 ps-5">
            {parent ? (
              <>
                {checkbox}
                <button
                  type="button"
                  aria-expanded={open}
                  className="-ms-1 flex min-h-8 min-w-0 flex-1 items-center rounded-md ps-1 text-start"
                  onClick={() => toggle(id)}
                >
                  <ChevronRight
                    aria-hidden
                    className={cn(
                      "absolute start-0 size-4 text-muted-foreground",
                      open && "rotate-90",
                    )}
                  />
                  {text}
                </button>
              </>
            ) : (
              <label
                htmlFor={`${baseId}-${key}`}
                className="flex min-h-8 min-w-0 flex-1 items-center gap-2"
              >
                {checkbox}
                {text}
              </label>
            )}
          </div>
          {parent && open && (
            <ul className="ps-5">{list(children, showAll || matches(collection))}</ul>
          )}
        </li>
      )
    })
  }

  const rows = list(roots, !query)
  if (!rows.length) return t("No matching collections")
  return <ul aria-label={t("Zotero library")}>{rows}</ul>
}
