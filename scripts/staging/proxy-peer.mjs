import { isIP } from 'node:net'
import { constantMatch } from '../../src/server/public-api/common.js'

export function proxyPeer(secret) {
  if (secret === undefined) return undefined
  if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('Invalid proxy peer configuration')

  return request => {
    const peer = request.socket.remoteAddress ?? ''
    const token = request.headers['x-judgefight-proxy-peer-token']
    const visitor = request.headers['x-judgefight-visitor-ip']
    if (peer !== '127.0.0.1' || typeof token !== 'string' || typeof visitor !== 'string' ||
        !constantMatch(token, secret)) return peer
    const version = isIP(visitor)
    if (version === 6 && !visitor.includes('%')) {
      return new URL(`http://[${visitor}]/`).hostname.slice(1, -1)
    }
    return version === 4 ? visitor : peer
  }
}
