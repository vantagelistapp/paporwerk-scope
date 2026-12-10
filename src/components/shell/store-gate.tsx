import type { ReactNode } from "react";

/**
 * Web-only purchase UI (prices, "See plans", upgrade buttons). Inside the iOS / Android app
 * (`html.store-restricted`, set before first paint by the root layout) the children are hidden and
 * `native` (a neutral line, never a link to buy) is shown instead. The wrappers are plain
 * block (or, with `inline`, inline) elements, so spacing utilities on the parent keep working. Works in server and client components.
 * Rules: src/lib/store-policy.ts. Pages that must not even send purchase markup (the plan page)
 * gate on the server with `purchaseUiAllowedForRequest()` as well.
 */
export function WebPurchaseOnly({ children, native, inline }: { children: ReactNode; native?: ReactNode; inline?: boolean }) {
  const Tag = inline ? "span" : "div";
  return (
    <>
      <Tag className="store-web">{children}</Tag>
      {native ? <Tag className="store-native">{native}</Tag> : null}
    </>
  );
}

/**
 * Flows that can't finish inside the app's web view (third-party sign-in pages such as QuickBooks,
 * Google or Stripe onboarding open in the system browser, which doesn't carry the app's session).
 * Inside the iOS / Android app (`html.native-shell`) the children are replaced by `native`.
 */
export function WebOnly({ children, native, inline }: { children: ReactNode; native: ReactNode; inline?: boolean }) {
  const Tag = inline ? "span" : "div";
  return (
    <>
      <Tag className="web-only">{children}</Tag>
      <Tag className="native-only">{native}</Tag>
    </>
  );
}
