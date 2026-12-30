export interface ProviderNode {
  id: string;
  type: string;
  name?: string;
  prefix?: string;
  apiType?: string;
  baseUrl?: string;
  encryptionPublicKey?: string;
}

export interface ProviderNodeSettings {
  type?: string;
  name: string;
  prefix: string;
  baseUrl: string;
  encryptionPublicKey: string;
  apiType?: string;
  streamUsage?: boolean;
  startupWaitSeconds?: number;
}
