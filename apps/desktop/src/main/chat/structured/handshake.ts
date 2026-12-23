/** A hung CLI cannot hold up recovery of the whole server indefinitely. */
export async function handshake<T>(method: string, pending: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(Error(`${method} timed out`)), 30000)
  })
  return Promise.race([pending, deadline]).finally(() => clearTimeout(timeout))
}
