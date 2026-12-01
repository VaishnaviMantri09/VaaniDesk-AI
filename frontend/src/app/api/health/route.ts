/** Liveness probe for the frontend container (Cloud Run). */
export function GET() {
  return Response.json({ status: "ok" });
}
