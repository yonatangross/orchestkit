import { discoveryResponse } from "@/lib/discovery";

export const revalidate = false;

export function GET() {
	return discoveryResponse("catalog");
}
