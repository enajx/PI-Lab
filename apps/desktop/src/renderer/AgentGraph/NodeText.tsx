import type { Description } from "./useDescriptions"

/** The name of a node and a line about it, for the tooltip and the card. */
export function NodeText({ node }: { node: Description }) {
  return (
    <>
      <p dir="auto" className="truncate font-medium">
        {node.name}
      </p>
      <p dir="auto" className="truncate text-muted-foreground">
        {node.about}
      </p>
    </>
  )
}
