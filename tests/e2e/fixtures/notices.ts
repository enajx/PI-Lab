import { expect, type Locator } from "./playwright"

/** Check the actual window edge, including when a native dialog is open. */
export async function expectLowerRight(notice: Locator): Promise<void> {
  const inset = await notice.evaluate((element) => {
    const { bottom, right } = element.getBoundingClientRect()
    return Math.max(Math.abs(innerHeight - bottom), Math.abs(innerWidth - right))
  })
  expect(inset).toBeLessThan(60)
}
