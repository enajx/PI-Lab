import { createFileRoute, redirect } from "@tanstack/react-router"
import { localServerOff } from "../../../machines/localServer"
import { readShowSlidesSection } from "../../../preferences/preferences"
import { ScienceSlides } from "./components/ScienceSlides"

/** Slides renders decks on this Mac using the local project list. */
export const Route = createFileRoute("/_shell/science/slides")({
  beforeLoad: () => {
    if (localServerOff() || !readShowSlidesSection()) throw redirect({ to: "/" })
  },
  component: ScienceSlides,
})
