import { getMcpProtectedResourceMetadata } from "../../../src/auth/mcp-protected-resource.js";

export const dynamic = "force-dynamic";
export const revalidate = 300;

export async function GET(request: Request): Promise<Response> {
  const host = request.headers.get("host");
  if (host && host.toLowerCase() !== new URL(request.url).host.toLowerCase()) {
    return Response.json({ error: "Protected-resource metadata host was not accepted." }, { status: 403 });
  }
  try {
    return Response.json(getMcpProtectedResourceMetadata(request.url), {
      headers: { "Cache-Control": "public, max-age=300" },
    });
  } catch {
    return Response.json({ error: "Protected-resource metadata is not configured." }, { status: 503 });
  }
}
