import { releasePage } from "@/lib/changelog-archive";

export function GET(request: Request) {
  return Response.json(releasePage(new URL(request.url).searchParams), {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
