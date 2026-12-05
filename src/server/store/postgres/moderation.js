import { cookieToken, one } from '../../public-api/common.js'

export const recoveryCookie = '__Host-aj-recovery'
export async function readRecoveryGrant(client, request, caseId, now) {
  const token = cookieToken(request, recoveryCookie)
  if (!token) return null
  return one(client, 'SELECT side FROM recovery_grant WHERE token_hash=$1 AND case_id=$2 AND expires_at>$3',
    [token, caseId, new Date(now)])
}
