import { getNeonAuth } from "../../../../lib/auth/server";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return getNeonAuth().handler().GET(request);
}

export async function POST(request: Request) {
  return getNeonAuth().handler().POST(request);
}

export async function PUT(request: Request) {
  return getNeonAuth().handler().PUT(request);
}

export async function DELETE(request: Request) {
  return getNeonAuth().handler().DELETE(request);
}

export async function PATCH(request: Request) {
  return getNeonAuth().handler().PATCH(request);
}
