import { NextResponse, type NextRequest } from "next/server";
import { isStoreBlockedPath, purchaseUiAllowed, shellPlatformFromUserAgent } from "@/lib/store-policy";

/**
 * Inside the iOS / Android app, the marketing pages that sell plans (prices, "Compare plans") are not
 * opened (App Store 3.1.1 / 3.1.3(f), Google Play payments policy; see src/lib/store-policy.ts). The
 * app goes to its own start screen instead (/welcome sends signed-in people to Home).
 */
export function proxy(request: NextRequest) {
  const platform = shellPlatformFromUserAgent(request.headers.get("user-agent"));
  if (!purchaseUiAllowed(platform) && isStoreBlockedPath(request.nextUrl.pathname)) {
    return NextResponse.redirect(new URL("/welcome", request.url), 307);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/pricing", "/pricing/:path*", "/about", "/about/:path*"] };
