import { requestJson } from "@/ui/requestJson";

export interface Connection {
  id: string;
  provider: string;
  isActive?: boolean;
  providerSpecificData?: { nodeName?: string; prefix?: string; apiType?: string };
}

export async function loadConnections(): Promise<Connection[]> {
  const { connections }: { connections?: Connection[] } = await requestJson("/api/providers");
  if (!Array.isArray(connections)) throw new Error("The answer has no provider list");
  return connections;
}
