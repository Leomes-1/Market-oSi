export const dynamic = 'force-dynamic'

/**
 * Is the server there, and am I still logged in? A device that went offline
 * asks this until it gets an answer. The middleware does the work: 401 when
 * the login has expired, 503 when the login service can't be reached.
 */
export async function GET() {
  return new Response(null, { status: 204 })
}
