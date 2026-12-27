import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { expect, it } from "vite-plus/test";
import NewProviderRedirect from "@/app/(dashboard)/dashboard/providers/new/page";

function redirectTarget(renderPage) {
  try {
    renderPage();
  } catch (error) {
    return getURLFromRedirectError(error);
  }
  return null;
}

it("sends the old add-provider address to the Providers page", () => {
  expect(redirectTarget(NewProviderRedirect)).toBe("/dashboard/providers");
});
