import { join } from "node:path"

/** Python and Quarto need real files outside the application archive. */
export function bundledTemplate(): string {
  const { PI_LAB_PACKAGED, PI_LAB_RESOURCES_DIR } = process.env
  const base =
    PI_LAB_PACKAGED === "1" && PI_LAB_RESOURCES_DIR ? PI_LAB_RESOURCES_DIR : join(__dirname, "..")
  return join(base, "slides", "template")
}
