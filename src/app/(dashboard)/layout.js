import pkg from "../../../package.json" with { type: "json" };
import { resolveBuildInfo } from "@/lib/buildVersion.js";
import { BuildKindProvider } from "@/ui/BuildTag";
import { AppFrame } from "@/ui/frame/AppFrame";

export const dynamic = "force-dynamic";

export default function DashboardRootLayout({ children }) {
  const { buildKind } = resolveBuildInfo(
    process.env.APP_VERSION,
    pkg.version,
    process.env.REGENT_CHANNEL,
  );
  return (
    <BuildKindProvider value={buildKind}>
      <AppFrame>{children}</AppFrame>
    </BuildKindProvider>
  );
}
