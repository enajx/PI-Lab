import { createContext } from "react"

/** Track whether the setup route closed through Finish setup. */
export const SetupCompletionContext = createContext<(finished: boolean) => void>(() => {})
