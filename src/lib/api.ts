/** Asks this app's own server. With a body, the request changes something. */
export async function ask<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).catch(() => {
    throw new Error('No answer from the app\'s server. Is it still running?')
  })
  const data = await res.json().catch(() => undefined)
  if (!res.ok || !data) throw new Error(data?.error ?? 'The app\'s server gave no usable answer. Restart the app.')
  return data as T
}
