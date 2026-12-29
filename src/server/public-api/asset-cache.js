import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

// One version for the ES module graph so relative imports cannot mix releases.
// Only public assets are snapshotted. HTML, video and personalized responses stay outside.
export async function createAssetCache(root) {
  const hash = createHash('sha256')
  const assets = new Map()
  const names = (await readdir(root, { recursive: true })).map(path => path.replaceAll('\\', '/'))
    .filter(path => /^(?:design\/[a-z-]+\.css|members\/[a-z-]+\.js|(?:debate|moderation|preparation|publication|verdict)\/public-[a-z-]+\.js|intro\/media\/(?:justice|gamer|detective)\.webp|intro\/fonts\/tomorrow\.woff2)$/.test(path) ||
      /^assets\/faces\/(?:justice|gamer|detective)-(?:focus|decision)\.webp$/.test(path) ||
      /^assets\/sound\/(?:(?:lobby|arena|tension|final)\.mp3|(?:join|ready|mine-[ab]|theirs-[ab]|pivot|highlight|tick|close|gavel|stamp)\.wav)$/.test(path))
    .sort()
  for (const name of names) {
    const data = await readFile(resolve(root, name))
    hash.update(name + ':' + data.length + ':').update(data)
    assets.set(name, data)
  }
  return { prefix: '/static/' + hash.digest('hex').slice(0, 20) + '/', assets }
}
