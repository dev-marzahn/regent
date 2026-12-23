import { getBuildInfo } from "@/lib/appVersion.js";
import { BuildInfoProvider } from "@/ui/BuildTag";
import { AppFrame } from "@/ui/frame/AppFrame";

export const dynamic = "force-dynamic";

export default function DashboardRootLayout({ children }) {
  return (
    <BuildInfoProvider value={getBuildInfo()}>
      <AppFrame>{children}</AppFrame>
    </BuildInfoProvider>
  );
}
